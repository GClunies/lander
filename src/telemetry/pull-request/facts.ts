import type { Database } from "bun:sqlite";
import type { z } from "zod";
import { ciPhrases, type CiState } from "../../core/rows.ts";
import { recordSignal, type Signal, type SignalStep } from "../../core/signal.ts";
import { type GitHub, ownerAndName } from "../github.ts";
import * as shapes from "../shapes.ts";

/** A PR whose facts telemetry reads: its GitHub repository, its number, and its head and merge commits. */
type PullCommits = { github_repo: string; number: number; head_sha: string; merge_sha: string | null };
/**
 * A PR whose facts telemetry reads, with the base branch of an open PR, whose rules give its required checks. The base is null for a PR
 * that is closed or merged, and for a PR whose state the poll could not read.
 */
export type PullFacts = PullCommits & { readonly base: string | null };
/** Where the facts of a PR go: the database, the clock of their signals, and the ID of the row of the PR. */
export type PullRow = { readonly db: Database; readonly now: () => number; readonly id: number };
/** The write of the facts that one read of GitHub gave for a PR. Call it in a transaction. */
export type FactsWrite = (row: PullRow) => void;

/** A signal before the write supplies its PR and observation time. */
export type Change = Omit<Signal, "observed_at" | "issue_id" | "pull_request_id">;

const ciBeforeMergeAction = "Find out why it failed, and get it to pass";
const ciAfterMergeAction = "Find out why it failed, and run it again, open a fix PR, or ask the user";
const reviewAction = "Read it, and answer with a change, a reply, or both, unless you wrote it";

/** A new push replaces failures of the head commit, but not failures of the merge commit. */
function ciDelivery(pr: Pick<PullCommits, "merge_sha">, sha: string, failed: boolean) {
  const afterMerge = sha === pr.merge_sha;
  return { head_sha: afterMerge ? null : sha, action: failed ? (afterMerge ? ciAfterMergeAction : ciBeforeMergeAction) : null };
}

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

export const short = (sha: string) => sha.slice(0, 7);

/** The state that decides the stage for a check or workflow run. */
export function ciState({ status, conclusion }: shapes.CiProgress): CiState {
  if (status === "in_progress") return "running";
  if (status !== "completed") return "queued";
  return conclusion === "success" || conclusion === "neutral" || conclusion === "skipped" ? "passed" : "failed";
}

/** The words of the progress of a run. A skipped run counts as passed, and its fact says that it was skipped, because it checked nothing. */
function ciPhrase(run: shapes.CiProgress): string {
  return run.status === "completed" && run.conclusion === "skipped" ? "was skipped" : ciPhrases[ciState(run)];
}

/** Writes the signal of a change, when the write of its row changed the row. Call it in the transaction of that write. */
export function signal(row: PullRow, changes: number, change: Change): void {
  if (changes > 0) recordSignal(row.db, { ...change, observed_at: row.now(), pull_request_id: row.id, issue_id: null });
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

/** The step of a fact of one of the commits of `commitsOf`: CI for the head commit, and QA for a merge commit that is not the head commit. */
function stepOf(pr: Pick<PullCommits, "head_sha">, sha: string): SignalStep {
  return sha === pr.head_sha ? "ci" : "qa";
}

/**
 * The reads of the checks that the rules of base branches require, by GitHub repository and base branch, so that one poll reads the
 * rules of a base branch one time for all of its PRs.
 */
type RuleReads = Map<string, Promise<ReadonlySet<string>>>;

/** What the reads of one poll share: the reads of the rules, and the clock. */
type PollReads = { readonly rules: RuleReads; readonly now: () => number };

/** A source of facts of a PR: it reads GitHub, and gives the write of what it read. */
type Source = (github: GitHub, pr: PullFacts, reads: PollReads) => Promise<FactsWrite>;

/**
 * Writes the check runs of the head commit and of the merge commit, each with the commit that it ran on. Only the runs of the head commit
 * decide CI before the merge. Each fact names its commit. The merge commit of one PR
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
      const place = sha === pr.merge_sha ? `the merge commit ${short(sha)} of PR ${pr.number}` : `PR ${pr.number} at ${short(sha)}`;
      for (const run of newest.values()) {
        const state = ciState(run);
        const { changes } = upsert.run({ pull_request_id: row.id, commit_sha: sha, name: run.name, state });
        signal(row, changes, {
          source_id: `check_run:${pr.github_repo}#${pr.number}:${run.id}:${state}`,
          origin: "GitHub",
          fact: `check \`${run.name}\` ${ciPhrase(run)} on ${place}`,
          ...ciDelivery(pr, sha, state === "failed"),
          url: run.html_url,
          step: stepOf(pr, sha),
        });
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
const requiredChecks: Source = async (github, pr, { rules }) => {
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
      const source_id = `review:${review.node_id}:${state}`;
      const action = state === "changes_requested" || (state !== "dismissed" && (review.body ?? "").trim().length > 0) ? reviewAction : null;
      // The old review row kept only the verdict. The first read with text can supply the missing action without replacing its deliveries.
      if (changes === 0 && action !== null) {
        row.db.run("UPDATE signal SET action = ? WHERE source_id = ? AND action IS NULL", [action, source_id]);
      }
      signal(row, changes, {
        source_id,
        origin: "GitHub",
        fact: reviewFacts[state](review.user.login, pr.number),
        action,
        url: review.html_url,
        step: "review",
      });
    }
  };
};

type PullText = z.output<typeof shapes.conversation>["repository"]["pullRequest"];
type Comment = PullText["comments"]["nodes"][number];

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
function upsertText(row: PullRow, text: PullText | Comment, thread: string | null): number {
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

function writeComment(row: PullRow, number: number, comment: Comment, thread: string | null): void {
  const changes = upsertText(row, comment, thread);
  signal(row, changes, {
    source_id: `comment:${comment.id}:${comment.updatedAt}`,
    origin: "GitHub",
    fact: `${shapes.authorOf(comment.author).name} commented${thread === null ? "" : " in a review thread"} on PR ${number}`,
    action: reviewAction,
    url: comment.url,
    step: "review",
  });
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
    for (const comment of pullRequest.comments.nodes) writeComment(row, pr.number, comment, null);
    for (const thread of pullRequest.reviewThreads.nodes) {
      const comments = thread.comments.nodes;
      const state = thread.isResolved ? "resolved" : "open";
      const reopened = !thread.isResolved && row.db.query<{ resolved: number }, [string]>("SELECT resolved FROM thread WHERE source_id = ?").get(thread.id)?.resolved === 1;
      const changes = upsertThread.run({ source_id: thread.id, pull_request_id: row.id, resolved: Number(thread.isResolved) }).changes;
      if (reopened) {
        // A thread can reopen more than once without another comment.
        const prefix = `thread:${thread.id}:reopened:`;
        const reopens = row.db.query<{ n: number }, [string]>("SELECT count(*) AS n FROM signal WHERE source_id GLOB ?").get(`${prefix}*`)?.n ?? 0;
        signal(row, changes, {
          source_id: `${prefix}${reopens + 1}`,
          origin: "GitHub",
          fact: `a review thread on PR ${pr.number} opened again`,
          action: reviewAction,
          url: comments[0].url,
          step: "review",
        });
      } else {
        signal(row, changes, {
          source_id: `thread:${thread.id}:${state}:${comments.length}`,
          origin: "GitHub",
          fact: `a review thread on PR ${pr.number} is ${state}`,
          action: null,
          url: comments[0].url,
          step: "review",
        });
      }
      for (const comment of comments) writeComment(row, pr.number, comment, thread.id);
    }
  };
};

/**
 * Writes the workflow runs of the commits of the PR. The event of a run never changes, so only the insert writes it, and a row from before Lander read the event keeps
 * none. A new attempt keeps the ID of its run and can end before a poll sees it run, so each attempt and state gives its signal, also when
 * the state of the row stays.
 */
function writeRuns(row: PullRow, pr: Pick<PullCommits, "github_repo" | "head_sha" | "merge_sha">, runs: z.output<typeof shapes.workflowRun>[]): void {
  const upsert = row.db.query<never, { source_id: string; github_repo: string; workflow: string; event: string; branch: string; commit_sha: string; state: CiState; attempt: number; url: string }>(
    `INSERT INTO workflow_run (source_id, github_repo, workflow, event, branch, commit_sha, state, attempt, url)
     VALUES ($source_id, $github_repo, $workflow, $event, $branch, $commit_sha, $state, $attempt, $url)
     ON CONFLICT (source_id) DO UPDATE SET state = excluded.state, attempt = excluded.attempt, url = excluded.url
     WHERE excluded.attempt > workflow_run.attempt
        OR (excluded.attempt = workflow_run.attempt
          AND (state IN ('queued', 'running') OR excluded.state IN ('passed', 'failed'))
          AND (state IS NOT excluded.state OR url IS NOT excluded.url))`,
  );
  for (const run of runs) {
    const state = ciState(run);
    upsert.run({ source_id: String(run.id), github_repo: pr.github_repo, workflow: run.path, event: run.event, branch: run.head_branch, commit_sha: run.head_sha, state, attempt: run.run_attempt, url: run.html_url });
    signal(row, 1, {
      source_id: `workflow_run:${run.id}:${run.run_attempt}:${state}:${row.id}`,
      origin: "GitHub",
      ...ciDelivery(pr, run.head_sha, state === "failed"),
      fact: `workflow \`${run.path}\` ${ciPhrase(run)} on \`${run.head_branch}\` at ${short(run.head_sha)}`,
      url: run.html_url,
      step: stepOf(pr, run.head_sha),
    });
  }
}

/** Records the run for each PR that still follows its commit, in the transaction that settles a re-run. */
export function recordWorkflowRun(db: Database, now: () => number, githubRepo: string, run: z.output<typeof shapes.workflowRun>): void {
  const pulls = db.query<{ id: number; head_sha: string; merge_sha: string | null }, [string, string]>("SELECT id, head_sha, merge_sha FROM pull_request WHERE github_repo = ? AND ? IN (head_sha, merge_sha)").all(githubRepo, run.head_sha);
  for (const { id, head_sha, merge_sha } of pulls) writeRuns({ db, now, id }, { github_repo: githubRepo, head_sha, merge_sha }, [run]);
}

const workflowRuns: Source = async (github, pr) => {
  const pages = await inTurn(commitsOf(pr), (sha) => github.get(`/repos/${pr.github_repo}/actions/runs?head_sha=${sha}&per_page=100`, shapes.workflowRuns));
  return (row) => writeRuns(row, pr, pages.flatMap((page) => page.workflow_runs));
};

/** The time after a merge in which GitHub starts each workflow run of its event `push`. In a measure of real merges, each one started in 7 seconds or less. */
const pushRunsStart = 60_000;

/**
 * Writes the workflow runs of the event `push` on the merge commit, which are the runs that the merge started, and that telemetry read them
 * when GitHub had started each one. They have a read of their own, because one merge commit can have more runs of other events than a page holds.
 */
const mergeRuns: Source = async (github, pr, { now }) => {
  if (pr.merge_sha === null) return () => {};
  const startedAt = now();
  const { workflow_runs } = await github.get(`/repos/${pr.github_repo}/actions/runs?head_sha=${pr.merge_sha}&event=push&per_page=100`, shapes.workflowRuns);
  return (row) => {
    writeRuns(row, pr, workflow_runs);
    row.db.query<never, [number, number]>("UPDATE pull_request SET push_runs_read = 1 WHERE id = ? AND push_runs_read = 0 AND merged_at <= ?").run(row.id, startedAt - pushRunsStart);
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
      upsert.run(values);
      signal(row, 1, {
        source_id: `deployment_status:${status.node_id}:${row.id}`,
        origin: "GitHub",
        ...ciDelivery(pr, deployment.sha, status.state === "failure" || status.state === "error"),
        fact: `the deployment of ${short(deployment.sha)} to \`${deployment.environment}\` ${deploymentPhrases[status.state]}`,
        url: `https://github.com/${pr.github_repo}/pull/${pr.number}`,
        step: "qa",
      });
    }
  };
};

/** The sources of the facts of a PR after its state, in the order of a poll. */
const sources = [checkRuns, requiredChecks, reviews, conversation, workflowRuns, mergeRuns, deployments];

/**
 * The reads of the facts of a PR after its state, in the order of a poll, one for each source. The reads of all PRs of one call share the
 * read of the rules of each base branch, so give one call to one poll. `now` gives the time at which a read starts.
 */
export function factReads(github: GitHub, now: () => number): (pr: PullFacts) => (() => Promise<FactsWrite>)[] {
  const reads: PollReads = { rules: new Map(), now };
  return (pr) => sources.map((source) => () => source(github, pr, reads));
}

/**
 * Reads each fact of the PR that a poll reads after its state, and gives one write of all of them, so a start can write them with the
 * row of the PR. A GitHubError of a read throws.
 */
export async function readFacts(github: GitHub, now: () => number, pr: PullFacts): Promise<FactsWrite> {
  const writes = await inTurn(factReads(github, now)(pr), (read) => read());
  return (row) => {
    for (const write of writes) write(row);
  };
}