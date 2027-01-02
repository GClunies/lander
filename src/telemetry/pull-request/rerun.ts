import type { z } from "zod";
import { readReruns, type WorkflowRerun } from "../../core/sync/rerun.ts";
import { GitHubError, RateLimited } from "../github.ts";
import { workflowRun } from "../shapes.ts";
import { ciState, recordWorkflowRun } from "./facts.ts";
import type { Poll } from "./pull-request.ts";

type Result = { outcome: "done" } | { outcome: "failed" | "skipped"; reason: string };

function settle({ db, now }: Poll, request: WorkflowRerun, result: Result, run?: z.output<typeof workflowRun>): void {
  db.transaction(() => {
    if (run !== undefined) recordWorkflowRun(db, now, request.github_repo, run);
    db.run("UPDATE workflow_rerun SET settled_at = ?, outcome = ?, reason = ? WHERE id = ?", [now(), result.outcome, result.outcome === "done" ? null : result.reason, request.id]);
  }).immediate();
}

async function send(poll: Poll, request: WorkflowRerun): Promise<boolean> {
  const { db, github, now, warn } = poll;
  const { id, attempt, workflow_run_id } = request;
  const newer = db.query<{ attempt: number }, [number, number]>("SELECT attempt FROM workflow_run WHERE id = ? AND attempt > ?");
  if (newer.get(workflow_run_id, attempt) !== null) {
    settle(poll, request, { outcome: "done" });
    return false;
  }
  const path = `/repos/${request.github_repo}/actions/runs/${request.source_id}`;
  const current = await github.get(path, workflowRun);
  if (current.run_attempt > attempt) {
    settle(poll, request, { outcome: "done" }, current);
    return false;
  }
  if (current.run_attempt < attempt) return false;
  const state = ciState(current);
  if (state !== "failed") {
    settle(poll, request, request.accepted_at === null ? { outcome: "skipped", reason: `The workflow run is ${state}, not failed.` } : { outcome: "done" }, current);
    return false;
  }
  if (request.accepted_at !== null) return false;
  if (request.sent_at !== null) {
    const reason = `Telemetry stopped during the re-run request, and GitHub still shows attempt ${attempt} as failed.`;
    settle(poll, request, { outcome: "failed", reason });
    warn(reason);
    return false;
  }
  // The poll can see a new attempt while the GET waits. Commit the send before the POST so a restart never sends twice.
  const claimed = db.transaction(() => {
    if (newer.get(workflow_run_id, attempt) !== null) return false;
    db.run("UPDATE workflow_rerun SET sent_at = ? WHERE id = ?", [now(), id]);
    return true;
  }).immediate();
  if (!claimed) {
    settle(poll, request, { outcome: "done" });
    return false;
  }
  try {
    await github.post(`${path}/rerun-failed-jobs`);
  } catch (error) {
    if (error instanceof RateLimited) db.run("UPDATE workflow_rerun SET sent_at = NULL WHERE id = ?", [id]);
    throw error;
  }
  db.run("UPDATE workflow_rerun SET accepted_at = ? WHERE id = ?", [now(), id]);
  try {
    const after = await github.get(path, workflowRun);
    if (after.run_attempt <= attempt) return true;
    settle(poll, request, { outcome: "done" }, after);
  } catch (error) {
    // A refusal of this read does not undo the acceptance. The next poll looks again.
    if (!(error instanceof GitHubError)) throw error;
    warn(error.message);
  }
  return false;
}

/** Sends pending requests in order. Wake the poll once for a newly accepted request whose next attempt is not visible yet. */
export async function sendReruns(poll: Poll): Promise<boolean> {
  let wake = false;
  for (const request of readReruns(poll.db, "pending")) {
    try {
      if (await send(poll, request)) wake = true;
    } catch (error) {
      if (error instanceof RateLimited) {
        poll.warn(error.message);
        break;
      }
      if (!(error instanceof GitHubError)) throw error;
      if (request.accepted_at === null && error.kind !== "unavailable") settle(poll, request, { outcome: "failed", reason: `GitHub refused the re-run: ${error.problem}` });
      poll.warn(error.message);
    }
  }
  return wake;
}
