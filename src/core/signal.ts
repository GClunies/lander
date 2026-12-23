import type { Database } from "bun:sqlite";

export type Signal = {
  source_id: string;
  observed_at: number;
  pull_request_id: number | null;
  issue_id: number | null;
  fact: string;
  url: string;
};

/**
 * Writes the signal. `waitRungId` is the rung that a merge commit waits for when the signal is a fact of that wait, and null when the
 * signal is a change. A second write of a signal with the same source ID changes nothing, so each poll is idempotent.
 */
export function recordSignal(db: Database, signal: Signal, waitRungId: number | null = null): void {
  db.query<never, Signal & { wait_rung_id: number | null }>(
    "INSERT INTO signal (source_id, observed_at, pull_request_id, issue_id, fact, url, wait_rung_id) VALUES ($source_id, $observed_at, $pull_request_id, $issue_id, $fact, $url, $wait_rung_id) ON CONFLICT (source_id) DO NOTHING",
  ).run({ ...signal, wait_rung_id: waitRungId });
}

/** The source ID of the signal that an Issue was deleted in its Tracker. A deleted Issue never comes back, so it has one such signal at most. */
export function deletedIssueSignal(tracker: string, sourceId: string): string {
  return `issue:${tracker}:${sourceId}:deleted`;
}

/** Whether telemetry wrote the signal with the source ID. */
export function hasSignal(db: Database, sourceId: string): boolean {
  return db.query<{ id: number }, [string]>("SELECT id FROM signal WHERE source_id = ?").get(sourceId) !== null;
}
