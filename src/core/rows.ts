import type { Database } from "bun:sqlite";

export const rungNames = ["dev", "staging", "prod"] as const;
export type RungName = (typeof rungNames)[number];

export type RungRow = { id: number; name: RungName };

type IssueRow = { id: number; key: string; state: "open" | "closed" };

/**
 * The last verdict of GitHub on whether a PR can merge with its base branch: it conflicts, it is behind a base branch that the Repo requires
 * to be up to date, or neither.
 */
export type MergeVerdict = "conflict" | "behind" | "clear";

export type PullRequestRow = { id: number; number: number; opened_at: number; head_sha: string; head_committed_at: number } & (
  | { state: "open" | "closed"; merge_sha: null }
  | {
      state: "merged";
      merge_sha: string;
      /**
       * Whether telemetry read the workflow runs of the event `push` on the merge commit late enough after the merge that GitHub had started
       * each of them. Null for a PR that merged before migration 35, whose runs decide no stage.
       */
      push_runs_read: 0 | 1 | null;
    }
) &
  // A row from before migration 29 has no base branch until its next read, and a verdict comes with the base branch of its read.
  ({ base_branch: string; merge_verdict: MergeVerdict } | { base_branch: string | null; merge_verdict: null });

/** The words of each state of a check or a workflow run, for the reason of a stage and for the fact of a signal. */
export const ciPhrases = { queued: "is queued", running: "is running", passed: "passed", failed: "failed" } as const;
export type CiState = keyof typeof ciPhrases;

export type CheckRunRow = { pull_request_id: number; commit_sha: string; name: string; state: CiState };

/** A check that GitHub requires to pass before the merge of the PR. */
export type RequiredCheckRow = { pull_request_id: number; name: string };

/** A workflow run of a commit of a PR. */
type WorkflowRunRow = { pull_request_id: number; workflow: string; state: CiState };

export type ThreadRow = { id: number; pull_request_id: number; resolved: 0 | 1 };

/** A comment in a review thread. A comment that an agent posted has the ID of that agent. */
export type ThreadCommentRow = { thread_id: number; author: string; agent_id: number | null; posted_at: number };

export type ReviewRow = {
  id: number;
  pull_request_id: number;
  author: string;
  state: "approved" | "changes_requested" | "commented" | "dismissed";
  submitted_at: number;
};

export type DeploymentRow = { rung_id: number; commit_sha: string };

/** How a command of the `.lander.toml` of a Repo ended: its exit code, or why it did not finish. */
export type CommandEnd = { exit_code: number; failure: null } | { exit_code: null; failure: "timeout" | "launch" };

/** The words of the end of a QA check on the rung, for the reason of a stage and for the fact of a signal, for example "failed on dev with exit code 2". */
export function checkPhrase({ exit_code, failure }: CommandEnd, rung: RungName): string {
  if (failure === "timeout") return `timed out on ${rung}`;
  if (failure === "launch") return `could not start on ${rung}`;
  return exit_code === 0 ? `passed on ${rung}` : `failed on ${rung} with exit code ${exit_code}`;
}

/**
 * The QA report of an agent for the merge commit on the rung. `qa_check` is the QA check that the rung named when the report came, or
 * null, and `check` is how its run ended, or null before telemetry ran it.
 */
export type QaRunRow = { id: number; rung_id: number; commit_sha: string; result: "pass" | "fail"; qa_check: string | null; check: CommandEnd | null };

/** An Issue that blocks another Issue, with its own PRs. */
type Blocker = { issue: IssueRow; pullRequests: PullRequestRow[] };

/** The rows that decide the stage of one Issue or request of an agent. */
export type WorkRows = {
  /** The rungs of the Repo of the Issue or request. */
  rungs: RungRow[];
  /** The change PRs and the fix PRs of the Issue or request. */
  pullRequests: PullRequestRow[];
  checkRuns: CheckRunRow[];
  requiredChecks: RequiredCheckRow[];
  /** The workflow runs of the head commit of each PR. */
  workflowRuns: WorkflowRunRow[];
  /** The workflow runs of the event `push` on the merge commit of each change PR and fix PR: the runs that its merge started. */
  mergeRuns: WorkflowRunRow[];
  reviews: ReviewRow[];
  threads: ThreadRow[];
  threadComments: ThreadCommentRow[];
  /** The deployments of the merge commits of the Issue or request. */
  deployments: DeploymentRow[];
  qaRuns: QaRunRow[];
  /** The Issues that block the Issue. */
  blockers: Blocker[];
};

/** The rows that decide the stage of an Issue that no agent has. The Issue has no row of `work`, so only its blockers count. */
export type UnstartedRows = Pick<WorkRows, "blockers">;

/** The rows that decide whether an open PR is mergeable: its checks, its workflow runs, its reviews, and its review threads. */
export type ReviewRows = Pick<WorkRows, "checkRuns" | "requiredChecks" | "workflowRuns" | "reviews" | "threads" | "threadComments">;

type WorkRow = { id: number; agent_id: number; issue_id: number | null };

const pullRequestColumns =
  "pull_request.id, pull_request.number, pull_request.opened_at, pull_request.head_sha, pull_request.head_committed_at, pull_request.state, pull_request.merge_sha, pull_request.push_runs_read, pull_request.base_branch, pull_request.merge_verdict";

/** Reads the rows of the Issue or request of the row of `work` with the ID, which must exist. */
export function readWorkRows(db: Database, workId: number): WorkRows {
  const work = db.query<WorkRow, [number]>("SELECT id, agent_id, issue_id FROM work WHERE id = ?").get(workId);
  if (work === null) throw new Error(`No Issue or request of an agent has the ID ${workId}.`);
  return rowsOf(db, work);
}

/** The rows that decide the stage of an Issue: the rows of its row of `work`, or only its blockers while no agent has the Issue. */
export function readIssueRows(db: Database, issueId: number): WorkRows | UnstartedRows {
  const work = db.query<WorkRow, [number]>("SELECT id, agent_id, issue_id FROM work WHERE issue_id = ?").get(issueId);
  return work === null ? { blockers: blockersOf(db, issueId) } : rowsOf(db, work);
}

/** The promotion PR with the ID, and the rows that decide whether it is mergeable. The PR must exist. */
export function readPromotionRows(db: Database, pullRequestId: number): ReviewRows & { pullRequest: PullRequestRow } {
  const pullRequest = db.query<PullRequestRow, [number]>(`SELECT ${pullRequestColumns} FROM pull_request WHERE id = ?`).get(pullRequestId);
  if (pullRequest === null) throw new Error(`No PR has the ID ${pullRequestId}.`);
  return { pullRequest, ...reviewRowsOf(db, "pull_request.id = ?", pullRequestId) };
}

/** The ID of the row of the PR, if Lander follows it. GitHub ignores the case of the name of a repository, so the match does too. */
export function followedId(db: Database, githubRepo: string, number: number): number | undefined {
  return db.query<{ id: number }, [string, number]>("SELECT id FROM pull_request WHERE github_repo = ? COLLATE NOCASE AND number = ?").get(githubRepo, number)?.id;
}

/** The review rows of the PRs that the SQL condition `where` on `pull_request` selects, with `?` in `where` for the ID. */
function reviewRowsOf(db: Database, where: string, id: number): ReviewRows {
  /** The SQL that joins each row of a table that has a `pull_request_id` to the selected PRs. */
  const of = (table: string) => `JOIN pull_request ON pull_request.id = ${table}.pull_request_id WHERE ${where}`;
  return {
    checkRuns: db
      .query<CheckRunRow, [number]>(`SELECT check_run.pull_request_id, check_run.commit_sha, check_run.name, check_run.state FROM check_run ${of("check_run")}`)
      .all(id),
    requiredChecks: db.query<RequiredCheckRow, [number]>(`SELECT required_check.pull_request_id, required_check.name FROM required_check ${of("required_check")}`).all(id),
    workflowRuns: db
      .query<WorkflowRunRow, [number]>(
        `SELECT pull_request.id AS pull_request_id, workflow_run.workflow, workflow_run.state FROM workflow_run JOIN pull_request ON pull_request.github_repo = workflow_run.github_repo AND pull_request.head_sha = workflow_run.commit_sha WHERE ${where}`,
      )
      .all(id),
    reviews: db.query<ReviewRow, [number]>(`SELECT review.id, review.pull_request_id, review.author, review.state, review.submitted_at FROM review ${of("review")}`).all(id),
    threads: db.query<ThreadRow, [number]>(`SELECT thread.id, thread.pull_request_id, thread.resolved FROM thread ${of("thread")}`).all(id),
    threadComments: db
      .query<ThreadCommentRow, [number]>(`SELECT comment.thread_id, comment.author, comment.agent_id, comment.posted_at FROM comment JOIN thread ON thread.id = comment.thread_id ${of("thread")}`)
      .all(id),
  };
}

function rowsOf(db: Database, work: WorkRow): WorkRows {
  return {
    rungs: db
      .query<RungRow, [number]>("SELECT rung.id, rung.name FROM rung JOIN agent USING (repo_id) WHERE agent.id = ?")
      .all(work.agent_id),
    pullRequests: db
      .query<PullRequestRow, [number]>(`SELECT ${pullRequestColumns} FROM pull_request WHERE work_id = ?`)
      .all(work.id),
    ...reviewRowsOf(db, "pull_request.work_id = ?", work.id),
    mergeRuns: db
      .query<WorkflowRunRow, [number]>(
        "SELECT pull_request.id AS pull_request_id, workflow_run.workflow, workflow_run.state FROM workflow_run JOIN pull_request ON pull_request.github_repo = workflow_run.github_repo AND pull_request.merge_sha = workflow_run.commit_sha WHERE workflow_run.event = 'push' AND pull_request.push_runs_read IS NOT NULL AND pull_request.work_id = ?",
      )
      .all(work.id),
    deployments: db
      .query<DeploymentRow, [number]>(
        "SELECT rung_id, commit_sha FROM deployment WHERE commit_sha IN (SELECT merge_sha FROM pull_request WHERE work_id = ?)",
      )
      .all(work.id),
    qaRuns: db
      .query<Omit<QaRunRow, "check"> & { exit_code: number | null; failure: CommandEnd["failure"] }, [number]>(
        "SELECT qa_run.id, qa_run.rung_id, qa_run.commit_sha, qa_run.result, qa_run.qa_check, qa_check_run.exit_code, qa_check_run.failure FROM qa_run LEFT JOIN qa_check_run ON qa_check_run.qa_run_id = qa_run.id WHERE qa_run.work_id = ?",
      )
      .all(work.id)
      // A `qa_check_run` row has an exit code or a failure, never both, so neither means that the check of the report has not run.
      .map(({ exit_code, failure, ...qa }) => ({
        ...qa,
        check: exit_code !== null ? { exit_code, failure: null } : failure !== null ? { exit_code: null, failure } : null,
      })),
    blockers: blockersOf(db, work.issue_id),
  };
}

function blockersOf(db: Database, issueId: number | null): Blocker[] {
  const pullRequestsOf = db.query<PullRequestRow, [number]>(
    `SELECT ${pullRequestColumns} FROM pull_request JOIN work ON work.id = pull_request.work_id WHERE work.issue_id = ?`,
  );
  return db
    .query<IssueRow, [number | null]>(
      "SELECT issue.id, issue.key, issue.state FROM blocked_by JOIN issue ON issue.id = blocked_by.blocker_id WHERE blocked_by.issue_id = ?",
    )
    .all(issueId)
    .map((issue) => ({ issue, pullRequests: pullRequestsOf.all(issue.id) }));
}
