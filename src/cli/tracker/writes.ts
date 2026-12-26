import type { Database } from "bun:sqlite";
import { findIssues } from "../../core/agent.ts";
import type { ConfigRepos } from "../../core/config/load.ts";
import { readIssueValues, type StoredIssue } from "../../core/sync/values.ts";
import { readWrites, type Write, writeText } from "../../core/sync/write.ts";
import type { TelemetryState, TelemetryWatch } from "../../telemetry/process/background.ts";

/** What the write changes: its text after the key of its Issue, or before the title of its Project for an edit of the text of a Project, as the board names it. */
function subjectOf(write: Write, issue: StoredIssue | undefined): string {
  if ("project" in write) return write.kind === "delete" ? writeText(write) : `${writeText(write)} on the Project "${write.project.title}"`;
  return write.kind === "create" || issue === undefined ? writeText(write) : `${issue.key} ${writeText(write)}`;
}

/** The line of a write: what it changes, and its outcome with the reason, or `pending`. A done create names its new Issue. */
function writeLine(db: Database, repos: ConfigRepos, write: Write): string {
  const issue = write.issue_id === null ? undefined : readIssueValues(db, write.issue_id);
  const subject = subjectOf(write, issue);
  if (write.outcome === null) return `${subject}: pending`;
  if (write.outcome !== "done") return `${subject}: ${write.outcome}: ${write.reason}`;
  if (write.kind !== "create" || issue === undefined) return `${subject}: done`;
  const url = findIssues(db, issue.key, repos).find(({ id }) => id === issue.id)?.url;
  return `${subject}: done as ${issue.key}${url === undefined ? "" : ` ${url}`}`;
}

/** Why telemetry cannot send a write now, or undefined while it can. */
function stopReason(state: TelemetryState): string | undefined {
  if (state.kind === "failed") return `Telemetry does not run (${state.reason}). Its log is ${state.log}.`;
  if (state.kind === "other-build") return "Telemetry of another build runs, and not telemetry of this build. Stop it with lander telemetry stop.";
  return undefined;
}

/** Whether telemetry cannot run: the reason, or undefined while it can. */
export type Stopped = () => string | undefined;

/**
 * Makes sure that telemetry runs, as the board does, runs `work` with the reason that telemetry cannot run and with whether telemetry of
 * this build runs now, and ends the watch after it.
 */
export async function withTelemetry(telemetry: TelemetryWatch, work: (stopped: Stopped, runs: () => boolean) => Promise<number>): Promise<number> {
  let state: TelemetryState = { kind: "waiting" };
  const end = telemetry((next) => {
    state = next;
  });
  try {
    return await work(
      () => stopReason(state),
      () => state.kind === "runs",
    );
  } finally {
    end();
  }
}

/** Runs the command, and gives 1 with the reason printed when it throws. */
export async function refusing(command: () => Promise<number>): Promise<number> {
  try {
    return await command();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

/** Waits until `ready` gives a value, and gives it, or gives undefined as soon as telemetry cannot run. */
export async function until<T>(stopped: Stopped, ready: () => T | undefined): Promise<T | undefined> {
  for (;;) {
    const value = ready();
    if (value !== undefined || stopped() !== undefined) return value;
    await Bun.sleep(100);
  }
}

/**
 * Waits until each write settles. Prints one line for each write, and gives 0 when each one is done. Telemetry that cannot run ends the
 * wait with the reason, and the writes stay pending, so telemetry sends them when it runs.
 */
export async function settle(db: Database, repos: ConfigRepos, stopped: Stopped, ids: readonly number[]): Promise<number> {
  const settled = await until(stopped, () => {
    const writes = readWrites(db, { ids });
    return writes.every((write) => write.outcome !== null) ? writes : undefined;
  });
  for (const write of settled ?? readWrites(db, { ids })) console.log(writeLine(db, repos, write));
  if (settled === undefined) console.error(`${stopped()} So the writes stay pending until telemetry of this build runs.`);
  return settled !== undefined && settled.every((write) => write.outcome === "done") ? 0 : 1;
}
