import type { Database } from "bun:sqlite";

export const rungNames = ["dev", "staging", "prod"] as const;
export type RungName = (typeof rungNames)[number];

export type RungRow = { id: number; name: RungName };

type IssueRow = { id: number; key: string; state: "open" | "closed" };

export type PullRequestRow = { id: number; number: number; opened_at: number; head_sha: string; head_committed_at: number } & (
  | { state: "open" | "closed"; merge_sha: null }
  | { state: "merged"; merge_sha: string }
);

/** The words of each state of a check or a workflow run, for the reason of a stage and for the fact of a signal. */
export const ciPhrases = { queued: "is queued", running: "is running", passed: "passed", failed: "failed" } as const;
export type CiState = keyof typeof ciPhrases;

export type CheckRunRow = { pull_request_id: number; commit_sha: string; name: string; state: CiState };

/** A check that GitHub requires to pass before the merge of the PR. */
export type RequiredCheckRow = { pull_request_id: number; name: string };

/** A workflow run of the head commit of a PR. */
type WorkflowRunRow = { pull_request_id: number; workflow: string; state: CiState };

export type ThreadRow = { id: number; pull_request_id: number; resolved: 0 | 1 };

/** A comment in a review thread. A comment that a mission posted has the ID of that mission. */
export type ThreadCommentRow = { thread_id: number; author: string; mission_id: number | null; posted_at: number };

export type ReviewRow = {
  id: number;
  pull_request_id: number;
  author: string;
  state: "approved" | "changes_requested" | "commented" | "dismissed";
  submitted_at: number;
};

export type DeploymentRow = { rung_id: number; commit_sha: string };

export type QaRunRow = { rung_id: number; commit_sha: string; result: "pass" | "fail" };

/** An Issue that blocks another Issue, with the PRs of its own payload. */
type Blocker = { issue: IssueRow; pullRequests: PullRequestRow[] };

/** The rows that decide the stage of one payload. */
export type PayloadRows = {
  /** The rungs of the Repo of the payload. */
  rungs: RungRow[];
  /** The change PRs and the fix PRs of the payload. */
  pullRequests: PullRequestRow[];
  checkRuns: CheckRunRow[];
  requiredChecks: RequiredCheckRow[];
  workflowRuns: WorkflowRunRow[];
  reviews: ReviewRow[];
  threads: ThreadRow[];
  threadComments: ThreadCommentRow[];
  /** The deployments of the merge commits of the payload. */
  deployments: DeploymentRow[];
  qaRuns: QaRunRow[];
  /** The Issues that block the Issue of the payload. */
  blockers: Blocker[];
};

/** The rows that decide the stage of an Issue that no mission has. The Issue has no payload, so only its blockers count. */
export type UnstartedRows = Pick<PayloadRows, "blockers">;

/** The rows that decide whether an open PR is ready to merge: its checks, its workflow runs, its reviews, and its review threads. */
export type ReviewRows = Pick<PayloadRows, "checkRuns" | "requiredChecks" | "workflowRuns" | "reviews" | "threads" | "threadComments">;

type PayloadRow = { id: number; mission_id: number; issue_id: number | null };

const pullRequestColumns =
  "pull_request.id, pull_request.number, pull_request.opened_at, pull_request.head_sha, pull_request.head_committed_at, pull_request.state, pull_request.merge_sha";

/** Reads the rows of the payload, which must exist. */
export function readPayloadRows(db: Database, payloadId: number): PayloadRows {
  const payload = db.query<PayloadRow, [number]>("SELECT id, mission_id, issue_id FROM payload WHERE id = ?").get(payloadId);
  if (payload === null) throw new Error(`No payload has the ID ${payloadId}.`);
  return rowsOf(db, payload);
}

/** The rows that decide the stage of an Issue: the rows of its payload, or only its blockers while no mission has the Issue. */
export function readIssueRows(db: Database, issueId: number): PayloadRows | UnstartedRows {
  const payload = db.query<PayloadRow, [number]>("SELECT id, mission_id, issue_id FROM payload WHERE issue_id = ?").get(issueId);
  return payload === null ? { blockers: blockersOf(db, issueId) } : rowsOf(db, payload);
}

/** The promotion PR with the ID, and the rows that decide whether it is ready to merge. The PR must exist. */
export function readPromotionRows(db: Database, pullRequestId: number): ReviewRows & { pullRequest: PullRequestRow } {
  const pullRequest = db.query<PullRequestRow, [number]>(`SELECT ${pullRequestColumns} FROM pull_request WHERE id = ?`).get(pullRequestId);
  if (pullRequest === null) throw new Error(`No PR has the ID ${pullRequestId}.`);
  return { pullRequest, ...reviewRowsOf(db, "pull_request.id = ?", pullRequestId) };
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
      .query<ThreadCommentRow, [number]>(`SELECT comment.thread_id, comment.author, comment.mission_id, comment.posted_at FROM comment JOIN thread ON thread.id = comment.thread_id ${of("thread")}`)
      .all(id),
  };
}

function rowsOf(db: Database, payload: PayloadRow): PayloadRows {
  return {
    rungs: db
      .query<RungRow, [number]>("SELECT rung.id, rung.name FROM rung JOIN mission USING (repo_id) WHERE mission.id = ?")
      .all(payload.mission_id),
    pullRequests: db
      .query<PullRequestRow, [number]>(`SELECT ${pullRequestColumns} FROM pull_request WHERE payload_id = ?`)
      .all(payload.id),
    ...reviewRowsOf(db, "pull_request.payload_id = ?", payload.id),
    deployments: db
      .query<DeploymentRow, [number]>(
        "SELECT rung_id, commit_sha FROM deployment WHERE commit_sha IN (SELECT merge_sha FROM pull_request WHERE payload_id = ?)",
      )
      .all(payload.id),
    qaRuns: db.query<QaRunRow, [number]>("SELECT rung_id, commit_sha, result FROM qa_run WHERE payload_id = ?").all(payload.id),
    blockers: blockersOf(db, payload.issue_id),
  };
}

function blockersOf(db: Database, issueId: number | null): Blocker[] {
  const pullRequestsOf = db.query<PullRequestRow, [number]>(
    `SELECT ${pullRequestColumns} FROM pull_request JOIN payload ON payload.id = pull_request.payload_id WHERE payload.issue_id = ?`,
  );
  return db
    .query<IssueRow, [number | null]>(
      "SELECT issue.id, issue.key, issue.state FROM blocked_by JOIN issue ON issue.id = blocked_by.blocker_id WHERE blocked_by.issue_id = ?",
    )
    .all(issueId)
    .map((issue) => ({ issue, pullRequests: pullRequestsOf.all(issue.id) }));
}
