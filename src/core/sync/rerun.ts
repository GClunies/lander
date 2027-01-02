import type { Database } from "bun:sqlite";
import { ended } from "../agent.ts";
import { type CiState, readWorkRows } from "../rows.ts";
import { newestPullRequest } from "../stage.ts";

type RerunSettlement =
  | { outcome: null; settled_at: null; reason: null }
  | { outcome: "done"; settled_at: number; reason: null }
  | { outcome: "skipped" | "failed"; settled_at: number; reason: string };

/** A request to re-run the failed jobs of one workflow run. The attempt is the one the user saw, even after a new attempt starts. */
export type WorkflowRerun = {
  id: number;
  workflow_run_id: number;
  source_id: string;
  github_repo: string;
  workflow: string;
  branch: string;
  commit_sha: string;
  attempt: number;
  made_at: number;
  sent_at: number | null;
  accepted_at: number | null;
} & RerunSettlement;

type RerunState = { id: number; outcome: null; reason: null } | { id: number; outcome: "failed" | "skipped"; reason: string };

/** A workflow run that a merge started, with its pending re-run or the last unsuccessful request for its current attempt. */
export type MergeWorkflowRun = {
  kind: "workflow";
  id: number;
  source_id: string;
  github_repo: string;
  name: string;
  state: CiState;
  attempt: number;
  url: string;
  rerun: RerunState | null;
};

/** Queues re-runs of failed jobs after the agent ends and returns their IDs in input order. An empty, stale or duplicate selection throws and queues nothing. */
export function addReruns(db: Database, issueId: number, runs: readonly { id: number; attempt: number }[], now: number): number[] {
  return db
    .transaction(() => {
      const absent = "This Issue has no failed post-merge run to re-run.";
      const work = db
        .query<{ id: number; ended: number }, [number]>(`SELECT work.id, ${ended} AS ended FROM work JOIN agent ON agent.id = work.agent_id WHERE work.issue_id = ?`)
        .get(issueId);
      if (runs.length === 0 || work === null) throw new Error(absent);
      if (!work.ended) throw new Error("An agent runs on this Issue, so the failure belongs to it.");
      const newest = newestPullRequest(readWorkRows(db, work.id).pullRequests);
      if (newest?.state !== "merged" || newest.push_runs_read === null) throw new Error(absent);
      const failed = db.query<{ pending: number }, [number, number, number]>(
        `SELECT EXISTS (SELECT 1 FROM workflow_rerun WHERE workflow_run_id = run.id AND outcome IS NULL) AS pending
        FROM workflow_run AS run JOIN pull_request AS pr ON pr.github_repo = run.github_repo AND pr.merge_sha = run.commit_sha
        WHERE pr.id = ? AND run.id = ? AND run.attempt = ? AND run.event = 'push' AND run.state = 'failed'`,
      );
      const insert = db.query<never, [number, number, number]>("INSERT INTO workflow_rerun (workflow_run_id, attempt, made_at) VALUES (?, ?, ?)");
      return runs.map(({ id, attempt }) => {
        const run = failed.get(newest.id, id, attempt);
        if (run === null) throw new Error("The workflow run is no longer failed at that attempt.");
        if (run.pending) throw new Error("A re-run of this workflow run is already pending.");
        return Number(insert.run(id, attempt, now).lastInsertRowid);
      });
    })
    .immediate();
}

/** Reads pending re-runs or those with the given IDs, oldest first, with the workflow and commit of each run. */
export function readReruns(db: Database, filter: "pending" | { ids: readonly number[] }): WorkflowRerun[] {
  if (filter !== "pending" && filter.ids.length === 0) return [];
  const [where, parameters]: [string, string[]] =
    filter === "pending" ? ["rerun.outcome IS NULL", []] : ["rerun.id IN (SELECT value FROM json_each(?))", [JSON.stringify(filter.ids)]];
  return db
    .query<WorkflowRerun, string[]>(
      `SELECT rerun.*, run.source_id, run.github_repo, run.workflow, run.branch, run.commit_sha
      FROM workflow_rerun AS rerun JOIN workflow_run AS run ON run.id = rerun.workflow_run_id WHERE ${where} ORDER BY rerun.id`,
    )
    .all(...parameters);
}
