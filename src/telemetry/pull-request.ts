import type { Database } from "bun:sqlite";
import type { z } from "zod";
import type { Config } from "../core/config/load.ts";
import { readyAfterMerge } from "../core/project.ts";
import { ciPhrases, type CiState, readPayloadRows } from "../core/rows.ts";
import { recordSignal } from "../core/signal.ts";
import { isFinal, stage } from "../core/stage.ts";
import { type GitHub, GitHubError, ownerAndName } from "./github.ts";
import * as shapes from "./shapes.ts";
import type { PullRequestRef } from "./tracker/tracker.ts";

/** The row of a PR that telemetry follows. */
type PullRequest = { id: number; github_repo: string; number: number; head_sha: string; merge_sha: string | null };
/** What one poll of telemetry needs: the database, the GitHub client, the way to warn, and the clock. */
export type Poll = { db: Database; github: GitHub; warn: (message: string) => void; now: () => number };
/** One change that telemetry saw: the ID of the change, the sentence that the mission gets, and a link. */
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
function signal(poll: Poll, pr: PullRequest, changes: number, change: Change): void {
  if (changes > 0) recordSignal(poll.db, { ...change, observed_at: poll.now(), pull_request_id: pr.id, issue_id: null });
}

/**
 * Runs the write of one step of a poll in one transaction, if telemetry still follows the PR: the PR has its row. The step reads GitHub
 * after it reads the PR, and the cleanup of a failed start can remove the PR with its payload in that time. Then the facts of the step
 * name no row, so the step writes nothing.
 */
export function writeIfFollowed(db: Database, id: number, write: () => void): void {
  db.transaction(() => {
    if (db.query<{ id: number }, [number]>("SELECT id FROM pull_request WHERE id = ?").get(id) !== null) write();
  }).immediate();
}

/**
 * Writes one signal for the Issue of each payload that the merge of the PR makes ready, so that its mission gets the fact.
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

/** The commits of a PR whose workflow runs and deployments telemetry reads: the head commit, and the merge commit. */
function commitsOf(pr: PullRequest): string[] {
  return [...new Set([pr.head_sha, ...(pr.merge_sha === null ? [] : [pr.merge_sha])])];
}

function pullState(number: number, pull: z.output<typeof shapes.pull>): { state: "open" | "closed" | "merged"; merge_sha: string | null; fact: string } {
  if (pull.merged) return { state: "merged", merge_sha: pull.merge_commit_sha, fact: `PR ${number} merged as ${short(pull.merge_commit_sha)}` };
  if (pull.state === "closed") return { state: "closed", merge_sha: null, fact: `PR ${number} closed with no merge` };
  return { state: "open", merge_sha: null, fact: `PR ${number} is open, with the head commit ${short(pull.head.sha)}` };
}

/** The source ID of the signal of a state of a PR: with the merge commit for a merged PR, and with the head commit for another PR. */
export function pullSourceId(githubRepo: string, number: number, state: "open" | "closed" | "merged", commit: string): string {
  return `pull_request:${githubRepo}#${number}:${state}:${commit}`;
}

/** The state of a PR in GitHub, with the commit time of its head, and the change that this state is. */
export async function readPull(github: GitHub, githubRepo: string, number: number) {
  const pull = await github.get(`/repos/${githubRepo}/pulls/${number}`, shapes.pull);
  const commit = await github.get(`/repos/${githubRepo}/git/commits/${pull.head.sha}`, shapes.gitCommit);
  const { state, merge_sha, fact } = pullState(number, pull);
  return {
    opened_at: Date.parse(pull.created_at),
    row: { state, head_sha: pull.head.sha, head_committed_at: Date.parse(commit.committer.date), merge_sha },
    change: { source_id: pullSourceId(githubRepo, number, state, merge_sha ?? pull.head.sha), fact, url: pull.html_url },
  };
}

async function pullRequestState(poll: Poll, pr: PullRequest): Promise<PullRequest> {
  const { row, change } = await readPull(poll.github, pr.github_repo, pr.number);
  poll.db.transaction(() => {
    const { changes } = poll.db
      .query<never, typeof row & { id: number }>(
        "UPDATE pull_request SET state = $state, head_sha = $head_sha, head_committed_at = $head_committed_at, merge_sha = $merge_sha WHERE id = $id AND (state, head_sha, head_committed_at, merge_sha) IS NOT ($state, $head_sha, $head_committed_at, $merge_sha)",
      )
      .run({ ...row, id: pr.id });
    signal(poll, pr, changes, change);
    if (changes > 0 && row.state === "merged") readySignals(poll.db, poll.now, pr.id);
  }).immediate();
  return { ...pr, head_sha: row.head_sha, merge_sha: row.merge_sha };
}

/**
 * Writes a PR that a Tracker or the branch of a mission links to a payload as a PR of the payload, with its state from GitHub, so that
 * each poll follows the PR. It is a fix PR when the payload has a merged PR already, for example after a QA failure, and a change PR
 * before that. A PR that has a row keeps its row. The cleanup of a failed start can remove the payload while telemetry reads GitHub, so
 * `payloadOf` reads the payload in the transaction of the write, and a payload that is gone gets no PR.
 */
export async function linkPullRequest(db: Database, github: GitHub, now: () => number, payloadOf: () => number | undefined, ref: PullRequestRef): Promise<void> {
  const { opened_at, row, change } = await readPull(github, ref.github_repo, ref.number);
  db.transaction(() => {
    const payload_id = payloadOf();
    if (payload_id === undefined) return;
    const values = { ...row, ...ref, opened_at, payload_id };
    const inserted = db
      .query<{ id: number }, typeof values>(
        `INSERT INTO pull_request (github_repo, number, role, payload_id, opened_at, head_sha, head_committed_at, state, merge_sha) VALUES ($github_repo, $number,
          CASE WHEN EXISTS (SELECT 1 FROM pull_request WHERE payload_id = $payload_id AND state = 'merged') THEN 'fix' ELSE 'change' END,
          $payload_id, $opened_at, $head_sha, $head_committed_at, $state, $merge_sha) ON CONFLICT (github_repo, number) DO NOTHING RETURNING id`,
      )
      .get(values);
    if (inserted === null) return;
    recordSignal(db, { ...change, observed_at: now(), pull_request_id: inserted.id, issue_id: null });
    if (row.state === "merged") readySignals(db, now, inserted.id);
  }).immediate();
}

/**
 * Writes each new PR whose head branch is the branch of the mission of a payload with no Issue, as a PR of that payload, while the payload
 * is not in a final stage. Lander made the branch, and GitHub gives the head branch of each PR, so the link is typed data on both sides.
 * Telemetry reads the PRs of the branch in each GitHub repository of the Repo of the mission.
 */
export async function linkBranchPullRequests(
  db: Database,
  github: GitHub,
  repos: readonly Pick<Config["repos"][number], "name" | "github">[],
  warn: (message: string) => void,
  now: () => number,
): Promise<void> {
  const poll: Poll = { db, github, warn, now };
  const payloads = db
    .query<{ id: number; branch: string; repo: string }, []>(
      "SELECT payload.id, mission.branch, repo.name AS repo FROM payload JOIN mission ON mission.id = payload.mission_id JOIN repo ON repo.id = mission.repo_id WHERE payload.issue_id IS NULL AND mission.branch IS NOT NULL ORDER BY payload.id",
    )
    .all()
    .filter(({ id }) => !isFinal(stage(readPayloadRows(db, id))));
  const known = db.query<{ id: number }, [string, number]>("SELECT id FROM pull_request WHERE github_repo = ? AND number = ?");
  const payloadOf = db.query<{ id: number }, [string]>(
    "SELECT payload.id FROM payload JOIN mission ON mission.id = payload.mission_id WHERE payload.issue_id IS NULL AND mission.branch = ?",
  );
  for (const { branch, repo } of payloads) {
    for (const githubRepo of repos.find(({ name }) => name === repo)?.github ?? []) {
      const query = new URLSearchParams({ state: "all", head: `${ownerAndName(githubRepo).owner}:${branch}`, per_page: "100" });
      const pulls = (await attempt(poll, () => github.get(`/repos/${githubRepo}/pulls?${query}`, shapes.pullNumbers))) ?? [];
      for (const { number } of pulls) {
        if (known.get(githubRepo, number) === null) await attempt(poll, () => linkPullRequest(db, github, now, () => payloadOf.get(branch)?.id, { github_repo: githubRepo, number }));
      }
    }
  }
}

async function checkRuns(poll: Poll, pr: PullRequest): Promise<void> {
  const { check_runs } = await poll.github.get(`/repos/${pr.github_repo}/commits/${pr.head_sha}/check-runs?per_page=100`, shapes.checkRuns);
  const upsert = poll.db.query<never, { pull_request_id: number; commit_sha: string; name: string; state: CiState }>(
    "INSERT INTO check_run (pull_request_id, commit_sha, name, state) VALUES ($pull_request_id, $commit_sha, $name, $state) ON CONFLICT (pull_request_id, commit_sha, name) DO UPDATE SET state = excluded.state WHERE state IS NOT excluded.state",
  );
  // GitHub can give two runs with one name, for example from two workflows. The newest run gives the state of the name.
  const newest = new Map(check_runs.toSorted((a, b) => a.id - b.id).map((run) => [run.name, run]));
  writeIfFollowed(poll.db, pr.id, () => {
    for (const run of newest.values()) {
      const state = ciState(run);
      const { changes } = upsert.run({ pull_request_id: pr.id, commit_sha: pr.head_sha, name: run.name, state });
      signal(poll, pr, changes, { source_id: `check_run:${run.id}:${state}`, fact: `check \`${run.name}\` ${ciPhrases[state]} on PR ${pr.number}`, url: run.html_url });
    }
  });
}

async function reviews(poll: Poll, pr: PullRequest): Promise<void> {
  const list = await poll.github.get(`/repos/${pr.github_repo}/pulls/${pr.number}/reviews?per_page=100`, shapes.reviews);
  const upsert = poll.db.query<never, { source_id: string; pull_request_id: number; author: string; author_kind: string; state: ReviewState; submitted_at: number }>(
    "INSERT INTO review (source_id, pull_request_id, author, author_kind, state, submitted_at) VALUES ($source_id, $pull_request_id, $author, $author_kind, $state, $submitted_at) ON CONFLICT (source_id) DO UPDATE SET state = excluded.state WHERE state IS NOT excluded.state",
  );
  writeIfFollowed(poll.db, pr.id, () => {
    for (const review of list) {
      if (review.state === "PENDING") continue;
      const state = reviewStates[review.state];
      const { changes } = upsert.run({
        source_id: review.node_id,
        pull_request_id: pr.id,
        author: review.user.login,
        author_kind: authorKinds[review.user.type],
        state,
        submitted_at: Date.parse(review.submitted_at),
      });
      signal(poll, pr, changes, { source_id: `review:${review.node_id}:${state}`, fact: reviewFacts[state](review.user.login, pr.number), url: review.html_url });
    }
  });
}

type Text = z.output<typeof shapes.conversation>["repository"]["pullRequest"]["comments"]["nodes"][number] | z.output<typeof shapes.conversation>["repository"]["pullRequest"];

/** The login of the author of a text. The GraphQL API gives the login of a bot with no "[bot]" at its end. */
function authorOf({ author }: Text): string {
  return author.__typename === "Bot" ? `${author.login}[bot]` : author.login;
}

/**
 * Writes a text of the PR: its body, a comment on it, or a comment in the review thread `thread`, which is the GitHub ID of the
 * thread. A text that the account of the gh CLI wrote after the start of the mission of the payload of the PR is a text of that
 * mission, because the mission uses the same sign-in. On a promotion PR, it is a text of the newest such mission of a payload that the PR carries.
 */
function upsertText(poll: Poll, pr: PullRequest, text: Text, thread: string | null): number {
  return poll.db
    .query<never, { source_id: string; pr: number; on_pull_request: number | null; thread: string | null; by_user: number; author: string; author_kind: string; body: string; posted_at: number }>(
      `INSERT INTO comment (source_id, pull_request_id, thread_id, mission_id, author, author_kind, body, posted_at) VALUES ($source_id, $on_pull_request, (SELECT id FROM thread WHERE source_id = $thread),
        (SELECT mission.id FROM payload JOIN mission ON mission.id = payload.mission_id
          WHERE $by_user AND mission.started_at <= $posted_at
            AND payload.id IN (SELECT payload_id FROM pull_request WHERE id = $pr UNION SELECT payload_id FROM promotion_payload WHERE pull_request_id = $pr)
          ORDER BY mission.started_at DESC, mission.id DESC LIMIT 1),
        $author, $author_kind, $body, $posted_at)
      ON CONFLICT (source_id) DO UPDATE SET body = excluded.body WHERE body IS NOT excluded.body`,
    )
    .run({
      source_id: text.id,
      pr: pr.id,
      on_pull_request: thread === null ? pr.id : null,
      thread,
      by_user: Number(text.viewerDidAuthor),
      author: authorOf(text),
      author_kind: authorKinds[text.author.__typename],
      body: text.body,
      posted_at: Date.parse(text.createdAt),
    }).changes;
}

/** Writes the texts of the PR, its review threads, and the checks that GitHub requires before its merge. A required check stays required after a new push. */
async function conversation(poll: Poll, pr: PullRequest): Promise<void> {
  const variables = { ...ownerAndName(pr.github_repo), number: pr.number };
  const { pullRequest } = (await poll.github.graphql(shapes.conversationQuery, variables, shapes.conversation)).repository;
  const upsertThread = poll.db.query<never, { source_id: string; pull_request_id: number; resolved: number }>(
    "INSERT INTO thread (source_id, pull_request_id, resolved) VALUES ($source_id, $pull_request_id, $resolved) ON CONFLICT (source_id) DO UPDATE SET resolved = excluded.resolved WHERE resolved IS NOT excluded.resolved",
  );
  const require = poll.db.query<never, [number, string]>("INSERT INTO required_check (pull_request_id, name) VALUES (?, ?) ON CONFLICT DO NOTHING");
  writeIfFollowed(poll.db, pr.id, () => {
    // The state of the PR gives its signals, so a change of its body gives none.
    upsertText(poll, pr, pullRequest, null);
    for (const comment of pullRequest.comments.nodes) {
      const changes = upsertText(poll, pr, comment, null);
      signal(poll, pr, changes, { source_id: `comment:${comment.id}:${comment.updatedAt}`, fact: `${authorOf(comment)} commented on PR ${pr.number}`, url: comment.url });
    }
    for (const thread of pullRequest.reviewThreads.nodes) {
      const comments = thread.comments.nodes;
      const state = thread.isResolved ? "resolved" : "open";
      const changes = upsertThread.run({ source_id: thread.id, pull_request_id: pr.id, resolved: Number(thread.isResolved) }).changes;
      // A thread can be resolved, opened again, and resolved again. The count of its comments is part of the ID, so the
      // second resolve gets its own signal when the thread has a new comment.
      signal(poll, pr, changes, { source_id: `thread:${thread.id}:${state}:${comments.length}`, fact: `a review thread on PR ${pr.number} is ${state}`, url: comments[0].url });
      for (const comment of comments) {
        const changes = upsertText(poll, pr, comment, thread.id);
        signal(poll, pr, changes, { source_id: `comment:${comment.id}:${comment.updatedAt}`, fact: `${authorOf(comment)} commented in a review thread on PR ${pr.number}`, url: comment.url });
      }
    }
    for (const { commit } of pullRequest.commits.nodes) {
      for (const context of commit.statusCheckRollup?.contexts.nodes ?? []) if (context.__typename === "CheckRun" && context.isRequired) require.run(pr.id, context.name);
    }
  });
}

async function workflowRuns(poll: Poll, pr: PullRequest): Promise<void> {
  const runs = (await inTurn(commitsOf(pr), (sha) => poll.github.get(`/repos/${pr.github_repo}/actions/runs?head_sha=${sha}&per_page=100`, shapes.workflowRuns))).flatMap(
    (page) => page.workflow_runs,
  );
  const upsert = poll.db.query<never, { source_id: string; github_repo: string; workflow: string; branch: string; commit_sha: string; state: CiState }>(
    "INSERT INTO workflow_run (source_id, github_repo, workflow, branch, commit_sha, state) VALUES ($source_id, $github_repo, $workflow, $branch, $commit_sha, $state) ON CONFLICT (source_id) DO UPDATE SET state = excluded.state WHERE state IS NOT excluded.state",
  );
  writeIfFollowed(poll.db, pr.id, () => {
    for (const run of runs) {
      const state = ciState(run);
      const { changes } = upsert.run({ source_id: String(run.id), github_repo: pr.github_repo, workflow: run.path, branch: run.head_branch, commit_sha: run.head_sha, state });
      signal(poll, pr, changes, {
        source_id: `workflow_run:${run.id}:${run.run_attempt}:${state}`,
        fact: `workflow \`${run.path}\` ${ciPhrases[state]} on \`${run.head_branch}\` at ${short(run.head_sha)}`,
        url: run.html_url,
      });
    }
  });
}

async function deployments(poll: Poll, pr: PullRequest): Promise<void> {
  const list = (await inTurn(commitsOf(pr), (sha) => poll.github.get(`/repos/${pr.github_repo}/deployments?sha=${sha}&per_page=100`, shapes.deployments))).flat();
  const found = await inTurn(list, async (deployment) => {
    const [status] = await poll.github.get(`/repos/${pr.github_repo}/deployments/${deployment.id}/statuses?per_page=1`, shapes.deploymentStatuses);
    return { deployment, status };
  });
  const upsert = poll.db.query<never, { source_id: string; github_repo: string; environment: string; commit_sha: string; state: string }>(
    "INSERT INTO github_deployment (source_id, github_repo, environment, commit_sha, state) VALUES ($source_id, $github_repo, $environment, $commit_sha, $state) ON CONFLICT (source_id) DO UPDATE SET state = excluded.state WHERE state IS NOT excluded.state",
  );
  writeIfFollowed(poll.db, pr.id, () => {
    for (const { deployment, status } of found) {
      // A new deployment has no status yet, so it has no state to write.
      if (status === undefined) continue;
      const row = { source_id: String(deployment.id), github_repo: pr.github_repo, environment: deployment.environment, commit_sha: deployment.sha, state: status.state };
      signal(poll, pr, upsert.run(row).changes, {
        source_id: `deployment_status:${status.node_id}`,
        fact: `the deployment of ${short(deployment.sha)} to \`${deployment.environment}\` ${deploymentPhrases[status.state]}`,
        url: `https://github.com/${pr.github_repo}/pull/${pr.number}`,
      });
    }
  });
}

/** Runs one source of facts. A GitHubError gives a warning, and the poll goes on with the next source. */
async function attempt<T>(poll: Poll, read: () => Promise<T>): Promise<T | undefined> {
  try {
    return await read();
  } catch (error) {
    if (!(error instanceof GitHubError)) throw error;
    poll.warn(error.message);
    return undefined;
  }
}

/**
 * Reads each fact of each PR from GitHub, and writes it as a typed row. Each row that changed gets one signal, so a
 * poll that sees no change writes nothing. RateLimited stops the poll.
 */
export async function pollPullRequests(db: Database, github: GitHub, warn: (message: string) => void, now: () => number): Promise<void> {
  const poll: Poll = { db, github, warn, now };
  for (const row of db.query<PullRequest, []>("SELECT id, github_repo, number, head_sha, merge_sha FROM pull_request ORDER BY id").all()) {
    const pr = (await attempt(poll, () => pullRequestState(poll, row))) ?? row;
    for (const source of [checkRuns, reviews, conversation, workflowRuns, deployments]) await attempt(poll, () => source(poll, pr));
  }
}
