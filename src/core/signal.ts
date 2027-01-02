import type { Database } from "bun:sqlite";

/** The step of the Lifecycle of an Issue that a signal stands under. Each signal stands under one step, and its producer names the step. */
export type SignalStep = "opened" | "ready" | "pr" | "ci" | "review" | "merged" | "qa" | "done";

export type SignalOrigin = "GitHub" | "Linear" | "Lander";

/** A null action keeps the signal on the board only. A head SHA limits delivery to that head of the PR. */
export type Signal = {
  source_id: string;
  observed_at: number;
  pull_request_id: number | null;
  issue_id: number | null;
  origin: SignalOrigin;
  fact: string;
  action: string | null;
  head_sha?: string | null;
  url: string;
  step: SignalStep;
};

/**
 * Writes the signal. A signal of a promotion PR stands under QA, whatever step its producer names, because a promotion PR is work after the
 * merge. `waitRungId` is the rung that a merge commit waits for when the signal is a fact of that wait, and null when the signal is a change.
 * A second write of a signal with the same source ID changes nothing, so each poll is idempotent.
 */
export function recordSignal(db: Database, signal: Signal, waitRungId: number | null = null): void {
  db.query<never, Signal & { wait_rung_id: number | null }>(
    `INSERT INTO signal (source_id, observed_at, pull_request_id, issue_id, origin, fact, action, head_sha, url, wait_rung_id, step)
    VALUES ($source_id, $observed_at, $pull_request_id, $issue_id, $origin, $fact, $action, $head_sha, $url, $wait_rung_id,
      CASE WHEN EXISTS (SELECT 1 FROM pull_request WHERE id = $pull_request_id AND role = 'promotion') THEN 'qa' ELSE $step END) ON CONFLICT (source_id) DO NOTHING`,
  ).run({ ...signal, head_sha: signal.head_sha ?? null, wait_rung_id: waitRungId });
}

/** One reminder per PR head when CI passed and a review thread still needs an answer. */
export const unansweredSignal = "unanswered:";

/**
 * The start of the source ID of each fact that a PR is mergeable, which ends in `:<head commit>`. A mergeable fact whose delivery did not
 * finish waits while its PR conflicts with its base branch or is behind it, because the agent updates the branch first, and never comes once
 * the PR has another head commit.
 */
export const mergeableSignal = "mergeable:";

/**
 * The start of the source ID of each fact that a PR conflicts with its base branch or is behind it, which ends in `:<verdict>:<head commit>`.
 * A base fact whose delivery did not finish never comes once the PR has another head commit or GitHub gives another verdict for it.
 */
export const baseSignal = "base:";

/** The source ID of the signal of a state of a PR: with the merge commit for a merged PR, and with the head commit for another PR. */
export function pullSourceId(githubRepo: string, number: number, state: "open" | "closed" | "merged", commit: string): string {
  return `pull_request:${githubRepo}#${number}:${state}:${commit}`;
}

/** The source ID of the signal that an Issue was deleted in its Tracker. A deleted Issue never comes back, so it has one such signal at most. */
export function deletedIssueSignal(tracker: string, sourceId: string): string {
  return `issue:${tracker}:${sourceId}:deleted`;
}

/** Whether telemetry wrote the signal with the source ID. */
export function hasSignal(db: Database, sourceId: string): boolean {
  return db.query<{ id: number }, [string]>("SELECT id FROM signal WHERE source_id = ?").get(sourceId) !== null;
}
