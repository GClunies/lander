import type { Database } from "bun:sqlite";
import type { z } from "zod";
import type { Config } from "../core/config/load.ts";
import { recordMergeVerdict } from "../core/merge.ts";
import { readyAfterMerge } from "../core/project.ts";
import { ciPhrases, type CiState, followedId, type MergeVerdict, readWorkRows } from "../core/rows.ts";
import { pullSourceId, recordSignal } from "../core/signal.ts";
import { isFinal, stage } from "../core/stage.ts";
import { type GitHub, GitHubError, ownerAndName } from "./github.ts";
import type { FailedRead } from "./process/background.ts";
import * as shapes from "./shapes.ts";
import type { PullRequestRef } from "./tracker/tracker.ts";

/** The row of a PR that telemetry follows. */
type PullRequest = { id: number; github_repo: string; number: number; head_sha: string; merge_sha: string | null };
/** A PR whose facts telemetry reads: its GitHub repository, its number, and its head and merge commits. */
type PullCommits = Omit<PullRequest, "id">;
/**
 * A PR whose facts telemetry reads, with the base branch of an open PR, whose rules give its required checks. The base is null for a PR
 * that is closed or merged, and for a PR whose state the poll could not read.
 */
type PullFacts = PullCommits & { readonly base: string | null };
/** Where the facts of a PR go: the database, the clock of their signals, and the ID of the row of the PR. */
type PullRow = { readonly db: Database; readonly now: () => number; readonly id: number };
/** The write of the facts that one read of GitHub gave for a PR. Call it in a transaction. */
export type FactsWrite = (row: PullRow) => void;
/** What one poll of telemetry needs: the database, the GitHub client, the way to warn, and the clock. */
export type Poll = { db: Database; github: GitHub; warn: (message: string) => void; now: () => number };
/** One change that telemetry saw: the ID of the change, the sentence that the agent gets, and a link. */
type Change = { source_id: string; fact: string; url: string };

/** The account type that GitHub gives tells a person from a bot. */
const authorKinds = { User: "person", Bot: "bot" } as const;

const reviewStates = { APPROVED: "approved", CHANGES_REQUESTED: "changes_requested", COMMENTED: "commented", DISMISSED: "dismissed" } as const;
type ReviewState = (typeof reviewStates)[keyof typeof reviewStates];
const reviewFacts: Record<ReviewState, (author: string, number: number) => string> = {
  approved: (author, number) => `${author} approved PR ${number}`,
  changes_requested: (author, number) => `${author} requested changes on PR ${number}`,
  commented: (author, number) => `${author} commented on PR ${number} in a review`,
  dismissed: (author, number) => `the review of ${author} on PR ${number} is dismissed`,
};

const deploymentPhrases = {
  queued: "is queued",
  pending: "is pending",
  in_progress: "is in progress",
  success: "succeeded",
  failure: "failed",
  error: "failed with an error",
  inactive: "is inactive",
} as const;

const short = (sha: string) => sha.slice(0, 7);

function ciState({ status, conclusion }: shapes.CiProgress): CiState {
  if (status === "in_progress") return "running";
  if (status !== "completed") return "queued";
  return conclusion === "success" || conclusion === "neutral" || conclusion === "skipped" ? "passed" : "failed";
}

/** Writes the signal of a change, when the write of its row changed the row. Call it in the transaction of that write. */
function signal(row: PullRow, changes: number, change: Change): void {
  if (changes > 0) recordSignal(row.db, { ...change, observed_at: row.now(), pull_request_id: row.id, issue_id: null });
}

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
    });
  }
}

/** Calls `read` for each item, one at a time, because GitHub asks for no parallel requests. */
async function inTurn<T, R>(items: T[], read: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  for (const item of items) results.push(await read(item));
  return results;
}

/** The commits of a PR whose check runs, workflow runs, and deployments telemetry reads: the head commit, and the merge commit. */
function commitsOf(pr: PullCommits): string[] {
  return [...new Set([pr.head_sha, ...(pr.merge_sha === null ? [] : [pr.merge_sha])])];
}

function pullState(number: number, pull: z.output<typeof shapes.pull>): { state: "open" | "closed" | "merged"; merge_sha: string | null; merged_at: number | null; fact: string } {
  if (pull.merged) return { state: "merged", merge_sha: pull.merge_commit_sha, merged_at: Date.parse(pull.merged_at), fact: `PR ${number} merged as ${short(pull.merge_commit_sha)}` };
  if (pull.state === "closed") return { state: "closed", merge_sha: null, merged_at: null, fact: `PR ${number} closed with no merge` };
  return { state: "open", merge_sha: null, merged_at: null, fact: `PR ${number} is open, with the head commit ${short(pull.head.sha)}` };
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
  const { state, merge_sha, merged_at, fact } = pullState(number, pull);
  return {
    github_repo: githubRepo,
    number,
    opened_at: Date.parse(pull.created_at),
    row: { state, head_sha: pull.head.sha, head_committed_at: Date.parse(commit.committer.date), merge_sha, merged_at },
    change: { source_id: pullSourceId(githubRepo, number, state, merge_sha ?? pull.head.sha), fact, url: pull.html_url },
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

/**
 * The reads of the checks that the rules of base branches require, by GitHub repository and base branch, so that one poll reads the
 * rules of a base branch one time for all of its PRs.
 */
type RuleReads = Map<string, Promise<ReadonlySet<string>>>;

/** A source of facts of a PR: it reads GitHub, and gives the write of what it read. */
type Source = (github: GitHub, pr: PullFacts, rules: RuleReads) => Promise<FactsWrite>;

/**
 * Writes the check runs of the head commit and of the merge commit, each with the commit that it ran on. Only the runs of the head commit
 * decide CI before the merge. A run of a merge commit that is not the head commit names that commit in its fact. The merge commit of one PR
 * can be the head commit of another, for example of a promotion PR, so the source ID of a signal names its PR, and each PR gets its signals.
 */
const checkRuns: Source = async (github, pr) => {
  const commits = await inTurn(commitsOf(pr), async (sha) => {
    const { check_runs } = await github.get(`/repos/${pr.github_repo}/commits/${sha}/check-runs?per_page=100`, shapes.checkRuns);
    // GitHub can give two runs with one name, for example from two workflows. The newest run gives the state of the name.
    return { sha, newest: new Map(check_runs.toSorted((a, b) => a.id - b.id).map((run) => [run.name, run])) };
  });
  return (row) => {
    const upsert = row.db.query<never, { pull_request_id: number; commit_sha: string; name: string; state: CiState }>(
      "INSERT INTO check_run (pull_request_id, commit_sha, name, state) VALUES ($pull_request_id, $commit_sha, $name, $state) ON CONFLICT (pull_request_id, commit_sha, name) DO UPDATE SET state = excluded.state WHERE state IS NOT excluded.state",
    );
    for (const { sha, newest } of commits) {
      const place = sha === pr.head_sha ? `PR ${pr.number}` : `the merge commit ${short(sha)} of PR ${pr.number}`;
      for (const run of newest.values()) {
        const state = ciState(run);
        const { changes } = upsert.run({ pull_request_id: row.id, commit_sha: sha, name: run.name, state });
        signal(row, changes, { source_id: `check_run:${pr.github_repo}#${pr.number}:${run.id}:${state}`, fact: `check \`${run.name}\` ${ciPhrases[state]} on ${place}`, url: run.html_url });
      }
    }
  };
};

/**
 * The names of the checks that the rules of the base branch require before a merge: each check of an active rule of the type
 * `required_status_checks`, and each check of the classic branch protection.
 */
async function requiredChecksOf(github: GitHub, githubRepo: string, base: string): Promise<ReadonlySet<string>> {
  const rules = await github.get(`/repos/${githubRepo}/rules/branches/${encodeURIComponent(base)}?per_page=100`, shapes.branchRules);
  const variables = { ...ownerAndName(githubRepo), ref: `refs/heads/${base}` };
  const { ref } = (await github.graphql(shapes.protectionQuery, variables, shapes.protection)).repository;
  const ofRules = rules.flatMap((rule) => ("parameters" in rule ? rule.parameters.required_status_checks.map(({ context }) => context) : []));
  return new Set([...ofRules, ...(ref?.refUpdateRule?.requiredStatusCheckContexts ?? [])]);
}

/**
 * Makes the `required_check` rows of an open PR the checks that the rules of its base branch require now, so a check is required
 * before any run of it starts, and a new head commit waits for each one. A PR that is not open keeps its rows.
 */
const requiredChecks: Source = async (github, pr, rules) => {
  if (pr.base === null) return () => {};
  const key = JSON.stringify([pr.github_repo, pr.base]);
  const read = rules.get(key) ?? requiredChecksOf(github, pr.github_repo, pr.base);
  rules.set(key, read);
  const names = JSON.stringify([...(await read)]);
  return (row) => {
    row.db.query<never, [number, string]>("DELETE FROM required_check WHERE pull_request_id = ? AND name NOT IN (SELECT value FROM json_each(?))").run(row.id, names);
    row.db.query<never, [number, string]>("INSERT INTO required_check (pull_request_id, name) SELECT ?, value FROM json_each(?) WHERE true ON CONFLICT DO NOTHING").run(row.id, names);
  };
};

const reviews: Source = async (github, pr) => {
  const list = await github.get(`/repos/${pr.github_repo}/pulls/${pr.number}/reviews?per_page=100`, shapes.reviews);
  return (row) => {
    const upsert = row.db.query<never, { source_id: string; pull_request_id: number; author: string; author_kind: string; state: ReviewState; submitted_at: number }>(
      "INSERT INTO review (source_id, pull_request_id, author, author_kind, state, submitted_at) VALUES ($source_id, $pull_request_id, $author, $author_kind, $state, $submitted_at) ON CONFLICT (source_id) DO UPDATE SET state = excluded.state WHERE state IS NOT excluded.state",
    );
    for (const review of list) {
      if (review.state === "PENDING") continue;
      const state = reviewStates[review.state];
      const { changes } = upsert.run({
        source_id: review.node_id,
        pull_request_id: row.id,
        author: review.user.login,
        author_kind: authorKinds[review.user.type],
        state,
        submitted_at: Date.parse(review.submitted_at),
      });
      signal(row, changes, { source_id: `review:${review.node_id}:${state}`, fact: reviewFacts[state](review.user.login, pr.number), url: review.html_url });
    }
  };
};

type Text = z.output<typeof shapes.conversation>["repository"]["pullRequest"]["comments"]["nodes"][number] | z.output<typeof shapes.conversation>["repository"]["pullRequest"];

/**
 * The SQL of the agent of a text on a PR (`ARCH-MERGE-002`) or on an Issue (`ARCH-MERGE-007`): when `$by_user` tells that the signed-in user wrote the text, the newest agent of the
 * `work` rows whose IDs the SQL `works` selects that started at or before `$posted_at`, because the agent uses the same sign-in, and else
 * null. A write of a text reads the `work` rows in its own transaction, so a row that the cleanup of a failed start removed names no agent.
 */
export function agentOfText(works: string): string {
  return `(SELECT agent.id FROM work JOIN agent ON agent.id = work.agent_id
    WHERE $by_user AND agent.started_at <= $posted_at AND work.id IN (${works})
    ORDER BY agent.started_at DESC, agent.id DESC LIMIT 1)`;
}

/**
 * Writes a text of the PR: its body, a comment on it, or a comment in the review thread `thread`, which is the GitHub ID of the
 * thread. It is a text of the agent of the PR, or on a promotion PR of the newest agent of an Issue or request that the PR carries.
 */
function upsertText(row: PullRow, text: Text, thread: string | null): number {
  const author = shapes.authorOf(text.author);
  return row.db
    .query<never, { source_id: string; pr: number; on_pull_request: number | null; thread: string | null; by_user: number; author: string; author_kind: string; body: string; posted_at: number }>(
      `INSERT INTO comment (source_id, pull_request_id, thread_id, agent_id, author, author_kind, body, posted_at) VALUES ($source_id, $on_pull_request, (SELECT id FROM thread WHERE source_id = $thread),
        ${agentOfText("SELECT work_id FROM pull_request WHERE id = $pr UNION SELECT work_id FROM promotion_work WHERE pull_request_id = $pr")},
        $author, $author_kind, $body, $posted_at)
      ON CONFLICT (source_id) DO UPDATE SET body = excluded.body WHERE body IS NOT excluded.body`,
    )
    .run({
      source_id: text.id,
      pr: row.id,
      on_pull_request: thread === null ? row.id : null,
      thread,
      by_user: Number(text.viewerDidAuthor),
      author: author.name,
      author_kind: author.kind,
      body: text.body,
      posted_at: Date.parse(text.createdAt),
    }).changes;
}

/** Writes the texts of the PR and its review threads. */
const conversation: Source = async (github, pr) => {
  const variables = { ...ownerAndName(pr.github_repo), number: pr.number };
  const { pullRequest } = (await github.graphql(shapes.conversationQuery, variables, shapes.conversation)).repository;
  return (row) => {
    const upsertThread = row.db.query<never, { source_id: string; pull_request_id: number; resolved: number }>(
      "INSERT INTO thread (source_id, pull_request_id, resolved) VALUES ($source_id, $pull_request_id, $resolved) ON CONFLICT (source_id) DO UPDATE SET resolved = excluded.resolved WHERE resolved IS NOT excluded.resolved",
    );
    // The state of the PR gives its signals, so a change of its body gives none.
    upsertText(row, pullRequest, null);
    for (const comment of pullRequest.comments.nodes) {
      const changes = upsertText(row, comment, null);
      signal(row, changes, { source_id: `comment:${comment.id}:${comment.updatedAt}`, fact: `${shapes.authorOf(comment.author).name} commented on PR ${pr.number}`, url: comment.url });
    }
    for (const thread of pullRequest.reviewThreads.nodes) {
      const comments = thread.comments.nodes;
      const state = thread.isResolved ? "resolved" : "open";
      const changes = upsertThread.run({ source_id: thread.id, pull_request_id: row.id, resolved: Number(thread.isResolved) }).changes;
      // A thread can be resolved, opened again, and resolved again. The count of its comments is part of the ID, so the
      // second resolve gets its own signal when the thread has a new comment.
      signal(row, changes, { source_id: `thread:${thread.id}:${state}:${comments.length}`, fact: `a review thread on PR ${pr.number} is ${state}`, url: comments[0].url });
      for (const comment of comments) {
        const changes = upsertText(row, comment, thread.id);
        signal(row, changes, { source_id: `comment:${comment.id}:${comment.updatedAt}`, fact: `${shapes.authorOf(comment.author).name} commented in a review thread on PR ${pr.number}`, url: comment.url });
      }
    }
  };
};

const workflowRuns: Source = async (github, pr) => {
  const runs = (await inTurn(commitsOf(pr), (sha) => github.get(`/repos/${pr.github_repo}/actions/runs?head_sha=${sha}&per_page=100`, shapes.workflowRuns))).flatMap(
    (page) => page.workflow_runs,
  );
  return (row) => {
    const upsert = row.db.query<never, { source_id: string; github_repo: string; workflow: string; branch: string; commit_sha: string; state: CiState }>(
      "INSERT INTO workflow_run (source_id, github_repo, workflow, branch, commit_sha, state) VALUES ($source_id, $github_repo, $workflow, $branch, $commit_sha, $state) ON CONFLICT (source_id) DO UPDATE SET state = excluded.state WHERE state IS NOT excluded.state",
    );
    for (const run of runs) {
      const state = ciState(run);
      const { changes } = upsert.run({ source_id: String(run.id), github_repo: pr.github_repo, workflow: run.path, branch: run.head_branch, commit_sha: run.head_sha, state });
      signal(row, changes, {
        source_id: `workflow_run:${run.id}:${run.run_attempt}:${state}`,
        fact: `workflow \`${run.path}\` ${ciPhrases[state]} on \`${run.head_branch}\` at ${short(run.head_sha)}`,
        url: run.html_url,
      });
    }
  };
};

const deployments: Source = async (github, pr) => {
  const list = (await inTurn(commitsOf(pr), (sha) => github.get(`/repos/${pr.github_repo}/deployments?sha=${sha}&per_page=100`, shapes.deployments))).flat();
  const found = await inTurn(list, async (deployment) => {
    const [status] = await github.get(`/repos/${pr.github_repo}/deployments/${deployment.id}/statuses?per_page=1`, shapes.deploymentStatuses);
    return { deployment, status };
  });
  return (row) => {
    const upsert = row.db.query<never, { source_id: string; github_repo: string; environment: string; commit_sha: string; state: string }>(
      "INSERT INTO github_deployment (source_id, github_repo, environment, commit_sha, state) VALUES ($source_id, $github_repo, $environment, $commit_sha, $state) ON CONFLICT (source_id) DO UPDATE SET state = excluded.state WHERE state IS NOT excluded.state",
    );
    for (const { deployment, status } of found) {
      // A new deployment has no status yet, so it has no state to write.
      if (status === undefined) continue;
      const values = { source_id: String(deployment.id), github_repo: pr.github_repo, environment: deployment.environment, commit_sha: deployment.sha, state: status.state };
      signal(row, upsert.run(values).changes, {
        source_id: `deployment_status:${status.node_id}`,
        fact: `the deployment of ${short(deployment.sha)} to \`${deployment.environment}\` ${deploymentPhrases[status.state]}`,
        url: `https://github.com/${pr.github_repo}/pull/${pr.number}`,
      });
    }
  };
};

/** The sources of the facts of a PR after its state, in the order of a poll. */
const sources = [checkRuns, requiredChecks, reviews, conversation, workflowRuns, deployments];

/**
 * Reads each fact of the PR that a poll reads after its state, and gives one write of all of them, so a start can write them with the
 * row of the PR. A GitHubError of a read throws.
 */
export async function readFacts(github: GitHub, pr: PullFacts): Promise<FactsWrite> {
  const rules: RuleReads = new Map();
  const writes = await inTurn(sources, (source) => source(github, pr, rules));
  return (row) => {
    for (const write of writes) write(row);
  };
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
 * Reads each fact of each PR from GitHub, and writes it as a typed row. Each row that changed gets one signal, so a
 * poll that sees no change writes nothing. RateLimited stops the poll.
 */
export async function pollPullRequests(db: Database, github: GitHub, failed: (failure: FailedRead) => void, now: () => number): Promise<void> {
  const poll = { db, github, now };
  const rules: RuleReads = new Map();
  for (const followed of db.query<PullRequest, []>("SELECT id, github_repo, number, head_sha, merge_sha FROM pull_request ORDER BY id").all()) {
    const pr = (await attempt(failed, followed.github_repo, () => pullRequestState(poll, followed))) ?? { ...followed, base: null };
    for (const source of sources) {
      const write = await attempt(failed, pr.github_repo, () => source(github, pr, rules));
      if (write !== undefined) writeIfFollowed(db, pr.id, () => write({ db, now, id: pr.id }));
    }
  }
}
