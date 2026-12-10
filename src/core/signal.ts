import type { Database } from "bun:sqlite";

export type Signal = {
  source_id: string;
  observed_at: number;
  pull_request_id: number | null;
  issue_id: number | null;
  fact: string;
  url: string;
};

/** A second write of a signal with the same source ID changes nothing, so each poll is idempotent. */
export function recordSignal(db: Database, signal: Signal): void {
  db.query<never, Signal>(
    "INSERT INTO signal (source_id, observed_at, pull_request_id, issue_id, fact, url) VALUES ($source_id, $observed_at, $pull_request_id, $issue_id, $fact, $url) ON CONFLICT (source_id) DO NOTHING",
  ).run(signal);
}
