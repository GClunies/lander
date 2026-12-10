import type { Database } from "bun:sqlite";

export const rungNames = ["dev", "staging", "prod"] as const;
export type RungName = (typeof rungNames)[number];

export type RungRow = { id: number; name: RungName };

type IssueRow = { id: number; key: string; state: "open" | "closed" };

export type PullRequestRow = { id: number; number: number; opened_at: number; head_sha: string } & (
  | { state: "open" | "closed"; merge_sha: null }
  | { state: "merged"; merge_sha: string }
);

export type CheckRunRow = {
  pull_request_id: number;
  commit_sha: string;
  name: string;
  state: "queued" | "running" | "passed" | "failed";
};

export type ReviewRow = {
  id: number;
  pull_request_id: number;
  author: string;
  state: "approved" | "changes_requested" | "commented" | "dismissed";
  submitted_at: number;
};

export type DeploymentRow = { rung_id: number; commit_sha: string };

export type QaRunRow = { rung_id: number; commit_sha: string; result: "pass" | "fail" };

/** The rows that decide the stage of one payload. */
export type PayloadRows = {
  /** The rungs of the Repo of the payload. */
  rungs: RungRow[];
  /** The change PRs and the fix PRs of the payload. */
  pullRequests: PullRequestRow[];
  checkRuns: CheckRunRow[];
  reviews: ReviewRow[];
  /** The deployments of the merge commits of the payload. */
  deployments: DeploymentRow[];
  qaRuns: QaRunRow[];
  /** The Issues that block the Issue of the payload, each with the PRs of its own payload. */
  blockers: { issue: IssueRow; pullRequests: PullRequestRow[] }[];
};

const pullRequestColumns = "pull_request.id, pull_request.number, pull_request.opened_at, pull_request.head_sha, pull_request.state, pull_request.merge_sha";

/** Reads the rows of the payload, which must exist. */
export function readPayloadRows(db: Database, payloadId: number): PayloadRows {
  const payload = db
    .query<{ mission_id: number; issue_id: number | null }, [number]>("SELECT mission_id, issue_id FROM payload WHERE id = ?")
    .get(payloadId);
  if (payload === null) throw new Error(`No payload has the ID ${payloadId}.`);
  const pullRequestsOf = db.query<PullRequestRow, [number]>(
    `SELECT ${pullRequestColumns} FROM pull_request JOIN payload ON payload.id = pull_request.payload_id WHERE payload.issue_id = ?`,
  );
  return {
    rungs: db
      .query<RungRow, [number]>("SELECT rung.id, rung.name FROM rung JOIN mission USING (repo_id) WHERE mission.id = ?")
      .all(payload.mission_id),
    pullRequests: db
      .query<PullRequestRow, [number]>(`SELECT ${pullRequestColumns} FROM pull_request WHERE payload_id = ?`)
      .all(payloadId),
    checkRuns: db
      .query<CheckRunRow, [number]>(
        "SELECT check_run.pull_request_id, check_run.commit_sha, check_run.name, check_run.state FROM check_run JOIN pull_request ON pull_request.id = check_run.pull_request_id WHERE pull_request.payload_id = ?",
      )
      .all(payloadId),
    reviews: db
      .query<ReviewRow, [number]>(
        "SELECT review.id, review.pull_request_id, review.author, review.state, review.submitted_at FROM review JOIN pull_request ON pull_request.id = review.pull_request_id WHERE pull_request.payload_id = ?",
      )
      .all(payloadId),
    deployments: db
      .query<DeploymentRow, [number]>(
        "SELECT rung_id, commit_sha FROM deployment WHERE commit_sha IN (SELECT merge_sha FROM pull_request WHERE payload_id = ?)",
      )
      .all(payloadId),
    qaRuns: db.query<QaRunRow, [number]>("SELECT rung_id, commit_sha, result FROM qa_run WHERE payload_id = ?").all(payloadId),
    blockers: db
      .query<IssueRow, [number | null]>(
        "SELECT issue.id, issue.key, issue.state FROM blocked_by JOIN issue ON issue.id = blocked_by.blocker_id WHERE blocked_by.issue_id = ?",
      )
      .all(payload.issue_id)
      .map((issue) => ({ issue, pullRequests: pullRequestsOf.all(issue.id) })),
  };
}
