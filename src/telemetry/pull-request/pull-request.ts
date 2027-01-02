import type { Database } from "bun:sqlite";
import type { z } from "zod";
import type { Config } from "../../core/config/load.ts";
import { recordMergeVerdict } from "../../core/merge.ts";
import { readyAfterMerge } from "../../core/project.ts";
import { followedId, type MergeVerdict, type PullRequestRow, readWorkRows } from "../../core/rows.ts";
import { pullSourceId, recordSignal, type SignalStep } from "../../core/signal.ts";
import { isFinal, stage } from "../../core/stage.ts";
import { type GitHub, GitHubError, ownerAndName } from "../github.ts";
import type { FailedRead } from "../process/background.ts";
import * as shapes from "../shapes.ts";
import type { PullRequestRef } from "../tracker/tracker.ts";
import { type Change, factReads, type FactsWrite, type PullFacts, short, signal } from "./facts.ts";

/** The row of a PR that telemetry follows. */
type PullRequest = Omit<PullFacts, "base"> & { id: number };
/** What one poll of telemetry needs: the database, the GitHub client, the way to warn, and the clock. */
export type Poll = { db: Database; github: GitHub; warn: (message: string) => void; now: () => number };

/**
 * Runs the write of one step of a poll in one transaction, if telemetry still follows the PR: the PR has its row. The step reads GitHub
 * after it reads the PR, and the cleanup of a failed start can remove the PR with its row of `work` in that time. Then the facts of the step
 * name no row, so the step writes nothing.
 */
export function writeIfFollowed(db: Database, id: number, write: () => void): void {
  db.transaction(() => {
    if (db.query<{ id: number }, [number]>("SELECT id FROM pull_request WHERE id = ?").get(id) !== null) write();
  }).immediate();
}

/**
 * Writes one signal for each Issue of an agent that the merge of the PR makes ready, so that its agent gets the fact.
 * Call it in the transaction of the write of the merge. A PR merges one time, so the signal is written one time.
 */
function readySignals(db: Database, now: () => number, pullRequestId: number): void {
  for (const issue of readyAfterMerge(db, pullRequestId)) {
    recordSignal(db, {
      source_id: `ready:${issue.id}:${pullRequestId}`,
      observed_at: now(),
      pull_request_id: null,
      issue_id: issue.id,
      fact: `${issue.key} is ready, because no Issue blocks it now`,
      url: issue.url,
      step: "ready",
    });
  }
}

function pullState(number: number, pull: z.output<typeof shapes.pull>): { state: "open" | "closed" | "merged"; merge_sha: string | null; merged_at: number | null; fact: string; step: SignalStep } {
  if (pull.merged) return { state: "merged", merge_sha: pull.merge_commit_sha, merged_at: Date.parse(pull.merged_at), fact: `PR ${number} merged as ${short(pull.merge_commit_sha)}`, step: "merged" };
  if (pull.state === "closed") return { state: "closed", merge_sha: null, merged_at: null, fact: `PR ${number} closed with no merge`, step: "pr" };
  return { state: "open", merge_sha: null, merged_at: null, fact: `PR ${number} is open, with the head commit ${short(pull.head.sha)}`, step: "pr" };
}

/**
 * The verdict of GitHub on the merge of the PR with its base branch, or null while GitHub computes it. `dirty` is a conflict, and `behind`
 * is a base branch that the PR is behind while the Repo requires an up-to-date branch. Each other known state, for example `clean`, `blocked`,
 * `unstable`, or `has_hooks`, leaves the merge to CI, the reviews, and GitHub.
 */
function verdictOf({ mergeable, mergeable_state }: z.output<typeof shapes.pull>): MergeVerdict | null {
  if (mergeable === null || mergeable_state === "unknown") return null;
  if (mergeable_state === "dirty") return "conflict";
  return mergeable_state === "behind" ? "behind" : "clear";
}

/**
 * A PR as GitHub gives it now: its GitHub repository, its number, the time it opened, its row with the commit time of its head and the
 * time of its merge, the change that its state is, its title and body, its base branch with the verdict of GitHub on the merge with it,
 * and its head branch with the GitHub repository of that branch.
 */
export type PullRead = {
  readonly github_repo: string;
  readonly number: number;
  readonly opened_at: number;
  readonly row: { readonly state: "open" | "closed" | "merged"; readonly head_sha: string; readonly head_committed_at: number; readonly merge_sha: string | null; readonly merged_at: number | null };
  readonly change: Change;
  readonly title: string;
  readonly body: string;
  readonly base: string;
  readonly verdict: MergeVerdict | null;
  readonly head: { readonly branch: string; readonly repo: string | null };
};

/** Reads the PR from GitHub. */
export async function readPull(github: GitHub, githubRepo: string, number: number): Promise<PullRead> {
  const pull = await github.get(`/repos/${githubRepo}/pulls/${number}`, shapes.pull);
  const commit = await github.get(`/repos/${githubRepo}/git/commits/${pull.head.sha}`, shapes.gitCommit);
  const { state, merge_sha, merged_at, fact, step } = pullState(number, pull);
  return {
    github_repo: githubRepo,
    number,
    opened_at: Date.parse(pull.created_at),
    row: { state, head_sha: pull.head.sha, head_committed_at: Date.parse(commit.committer.date), merge_sha, merged_at },
    change: { source_id: pullSourceId(githubRepo, number, state, merge_sha ?? pull.head.sha), fact, url: pull.html_url, step },
    title: pull.title,
    body: pull.body ?? "",
    base: pull.base.ref,
    verdict: verdictOf(pull),
    head: { branch: pull.head.ref, repo: pull.head.repo?.full_name ?? null },
  };
}

/**
 * Writes the state of the PR as GitHub gives it now, with the signal of a change of the state. The time of the merge has its own write,
 * which gives no signal, so a merged PR from before Lander kept the time gets it in the first poll whose read of the PR succeeds.
 */
async function pullRequestState(poll: Omit<Poll, "warn">, pr: PullRequest): Promise<PullRequest & PullFacts> {
  const pull = await readPull(poll.github, pr.github_repo, pr.number);
  const { row, change, base } = pull;
  poll.db.transaction(() => {
    const { changes } = poll.db
      .query<never, typeof row & { id: number }>(
        "UPDATE pull_request SET state = $state, head_sha = $head_sha, head_committed_at = $head_committed_at, merge_sha = $merge_sha WHERE id = $id AND (state, head_sha, head_committed_at, merge_sha) IS NOT ($state, $head_sha, $head_committed_at, $merge_sha)",
      )
      .run({ ...row, id: pr.id });
    // After the write of the state, because only a merged PR has a merge time.
    poll.db.query<never, [number | null, number]>("UPDATE pull_request SET merged_at = ?1 WHERE id = ?2 AND merged_at IS NOT ?1").run(row.merged_at, pr.id);
    signal({ db: poll.db, now: poll.now, id: pr.id }, changes, change);
    if (changes > 0 && row.state === "merged") readySignals(poll.db, poll.now, pr.id);
    recordMergeVerdict(poll.db, pr.id, pull, poll.now);
  }).immediate();
  return { ...pr, head_sha: row.head_sha, merge_sha: row.merge_sha, base: row.state === "open" ? base : null };
}

/**
 * Writes the PR as a PR of the Issue or request, so that each poll follows it, and the signal of its state, and gives the ID of its row. It is a
 * fix PR when the Issue or request has a merged PR already, for example after a QA failure, and a change PR before that. A PR that Lander follows
 * keeps its row, and gives undefined. Call it in a transaction.
 */
function recordPullRequest(db: Database, workId: number, pr: PullRead, now: () => number): number | undefined {
  if (followedId(db, pr.github_repo, pr.number) !== undefined) return undefined;
  const values = { ...pr.row, github_repo: pr.github_repo, number: pr.number, opened_at: pr.opened_at, work_id: workId };
  const { lastInsertRowid } = db
    .query<never, typeof values>(
      `INSERT INTO pull_request (github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state, merge_sha, merged_at) VALUES ($github_repo, $number,
        CASE WHEN EXISTS (SELECT 1 FROM pull_request WHERE work_id = $work_id AND state = 'merged') THEN 'fix' ELSE 'change' END,
        $work_id, $opened_at, $head_sha, $head_committed_at, $state, $merge_sha, $merged_at)`,
    )
    .run(values);
  const id = Number(lastInsertRowid);
  signal({ db, now, id }, 1, pr.change);
  recordMergeVerdict(db, id, pr, now);
  return id;
}

/**
 * Writes a PR that a Tracker or the branch of an agent links to an Issue or request as a PR of it, with its state from GitHub, so that
 * each poll follows the PR. The cleanup of a failed start can remove the row of `work` while telemetry reads GitHub, so `workOf` reads
 * the row in the transaction of the write, and a row that is gone gets no PR.
 */
export async function linkPullRequest(db: Database, github: GitHub, now: () => number, workOf: () => number | undefined, ref: PullRequestRef): Promise<void> {
  const read = await readPull(github, ref.github_repo, ref.number);
  db.transaction(() => {
    const workId = workOf();
    if (workId === undefined) return;
    const id = recordPullRequest(db, workId, read, now);
    if (id !== undefined && read.row.state === "merged") readySignals(db, now, id);
  }).immediate();
}

/**
 * Writes the open PR that a start takes over as the change PR of the request, with the signal of its state and the facts of its head that
 * the start read, each observed at the start of the agent. So the first reconcile of telemetry sees the CI and the review threads of
 * that head, and the agent gets each fact. Call it in the transaction of the request. It throws when Lander follows the PR already, for
 * example after a Tracker linked it during the start, so that the transaction writes no request without its PR.
 */
export function takeOver(db: Database, workId: number, pull: PullRead, facts: FactsWrite, startedAt: number): void {
  const now = () => startedAt;
  const id = recordPullRequest(db, workId, pull, now);
  if (id === undefined) throw new Error(`Lander follows ${pull.github_repo}#${pull.number} already.`);
  facts({ db, now, id });
}

/**
 * Writes each new PR whose head branch is the branch of the agent of a request, as a PR of that request, while the request
 * is not in a final stage. Lander made the branch, and GitHub gives the head branch of each PR, so the link is typed data on both sides.
 * Telemetry reads the PRs of the branch in each GitHub repository of the Repo of the agent.
 */
export async function linkBranchPullRequests(
  db: Database,
  github: GitHub,
  repos: readonly Pick<Config["repos"][number], "name" | "github">[],
  failed: (failure: FailedRead) => void,
  now: () => number,
): Promise<void> {
  const work = db
    .query<{ id: number; branch: string; repo: string }, []>(
      "SELECT work.id, agent.branch, repo.name AS repo FROM work JOIN agent ON agent.id = work.agent_id JOIN repo ON repo.id = agent.repo_id WHERE work.issue_id IS NULL AND agent.branch IS NOT NULL ORDER BY work.id",
    )
    .all()
    .filter(({ id }) => !isFinal(stage(readWorkRows(db, id))));
  const workOf = db.query<{ id: number }, [string]>(
    "SELECT work.id FROM work JOIN agent ON agent.id = work.agent_id WHERE work.issue_id IS NULL AND agent.branch = ?",
  );
  for (const { branch, repo } of work) {
    for (const githubRepo of repos.find(({ name }) => name === repo)?.github ?? []) {
      const query = new URLSearchParams({ state: "all", head: `${ownerAndName(githubRepo).owner}:${branch}`, per_page: "100" });
      const pulls = (await attempt(failed, githubRepo, () => github.get(`/repos/${githubRepo}/pulls?${query}`, shapes.pullNumbers))) ?? [];
      for (const { number } of pulls) {
        if (followedId(db, githubRepo, number) === undefined) await attempt(failed, githubRepo, () => linkPullRequest(db, github, now, () => workOf.get(branch)?.id, { github_repo: githubRepo, number }));
      }
    }
  }
}

/** Runs one read of the PRs of the GitHub repository. A GitHubError goes to `failed`, and the poll goes on with the next read. */
async function attempt<T>(failed: (failure: FailedRead) => void, githubRepo: string, read: () => Promise<T>): Promise<T | undefined> {
  try {
    return await read();
  } catch (error) {
    if (!(error instanceof GitHubError)) throw error;
    failed({ tracker: "github", source: githubRepo, read: "PRs", error });
    return undefined;
  }
}

/**
 * The PRs that a poll reads: each PR that is not finished (`ARCH-TELEMETRY-032`). A change PR or fix PR is finished when the agent of its
 * Issue or request ended and the PR is closed, or it is merged and the stage of its Issue or request is final. Then no agent gets its
 * signals, and no stage waits for a new fact of it. A merged PR is settled only when telemetry knows its merge time, which `lander metrics`
 * counts, and no check run or workflow run of its merge commit is queued or running, so `lander landed` shows the CI of the merge commit
 * as it ended. A pending re-run keeps its PR in the poll. A promotion PR is never finished. The rows of a finished PR stay.
 */
function unfinishedPullRequests(db: Database): PullRequest[] {
  const waiting = "state IN ('queued', 'running') AND commit_sha = pull_request.merge_sha";
  return db
    .query<PullRequest & { state: PullRequestRow["state"]; work_id: number | null; ended: 0 | 1; settled: 0 | 1 }, []>(
      `SELECT pull_request.id, github_repo, number, head_sha, merge_sha, state, work_id,
        EXISTS (SELECT 1 FROM work JOIN agent_end USING (agent_id) WHERE work.id = pull_request.work_id) AS ended,
        state = 'closed' OR (state = 'merged' AND merged_at IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM check_run WHERE pull_request_id = pull_request.id AND ${waiting})
          AND NOT EXISTS (SELECT 1 FROM workflow_run WHERE workflow_run.github_repo = pull_request.github_repo AND ${waiting})
          AND NOT EXISTS (SELECT 1 FROM workflow_rerun JOIN workflow_run ON workflow_run.id = workflow_rerun.workflow_run_id
            WHERE workflow_run.github_repo = pull_request.github_repo AND workflow_run.commit_sha = pull_request.merge_sha AND workflow_rerun.outcome IS NULL)) AS settled
      FROM pull_request ORDER BY pull_request.id`,
    )
    .all()
    .filter(({ state, work_id, ended, settled }) => !(ended === 1 && settled === 1 && work_id !== null && (state === "closed" || isFinal(stage(readWorkRows(db, work_id))))))
    .map(({ id, github_repo, number, head_sha, merge_sha }) => ({ id, github_repo, number, head_sha, merge_sha }));
}

/**
 * Reads each fact of each PR that is not finished from GitHub, and writes it as a typed row. Each row that changed gets one signal, so a
 * poll that sees no change writes nothing. RateLimited stops the poll.
 */
export async function pollPullRequests(db: Database, github: GitHub, failed: (failure: FailedRead) => void, now: () => number): Promise<void> {
  const poll = { db, github, now };
  const reads = factReads(github, now);
  for (const followed of unfinishedPullRequests(db)) {
    const pr = (await attempt(failed, followed.github_repo, () => pullRequestState(poll, followed))) ?? { ...followed, base: null };
    for (const read of reads(pr)) {
      const write = await attempt(failed, pr.github_repo, read);
      if (write !== undefined) writeIfFollowed(db, pr.id, () => write({ db, now, id: pr.id }));
    }
  }
}
