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

type Link = { issue_id: number; prefix: string; active: number; blocker: string; key: string; url: string; tracker: "github" | "linear"; ready_candidate: number };

/** The blocked-by pairs and their eligibility, shared by the write and delivery of signals. */
const links = `SELECT issue.id AS issue_id, issue.key, issue.url, issue.tracker, blocker.key AS blocker,
  'blocked_by:' || issue.tracker || ':' || issue.source_id || ':' || blocker.source_id || ':' AS prefix,
  blocker.state = 'open' AND NOT EXISTS (SELECT 1 FROM work JOIN pull_request ON pull_request.work_id = work.id
    WHERE work.issue_id = blocker.id AND pull_request.state = 'merged') AS active,
  issue.state = 'open' AND NOT EXISTS (SELECT 1 FROM pull_request WHERE work_id = work.id) AS ready_candidate
  FROM blocked_by JOIN issue ON issue.id = blocked_by.issue_id JOIN issue AS blocker ON blocker.id = blocked_by.blocker_id
  JOIN work ON work.issue_id = issue.id WHERE NOT EXISTS (SELECT 1 FROM agent_end WHERE agent_id = work.agent_id)`;

/** A pending start or wait applies only to the latest transition of the Issue or blocker pair. */
export const currentBlockerAction = `(signal.source_id NOT GLOB 'ready:*' OR (
    issue.state = 'open' AND NOT EXISTS (SELECT 1 FROM pull_request WHERE work_id = work.id)
    AND NOT EXISTS (SELECT 1 FROM (${links}) AS link WHERE link.issue_id = issue.id AND link.active)
    AND signal.id = (SELECT max(id) FROM signal WHERE issue_id = issue.id AND source_id GLOB 'ready:*')))
  AND (signal.source_id NOT GLOB 'blocked_by:*' OR EXISTS (
    SELECT 1 FROM (${links}) AS link WHERE link.issue_id = issue.id AND link.active
      AND signal.id = (SELECT max(id) FROM signal WHERE source_id GLOB link.prefix || '*')))`;

export const blockerAction = "Do not start it before its blocker is done, and ask the user if you started it already";

/** A transition can repeat after a reopen. Old ready IDs ended with PR IDs rather than a count. */
function nextSignal(db: Database, prefix: string): string {
  const count = db.query<{ n: number }, [string]>("SELECT count(*) AS n FROM signal WHERE source_id GLOB ?").get(`${prefix}*`)?.n ?? 0;
  let next = count + 1;
  while (hasSignal(db, `${prefix}${next}`)) next++;
  return `${prefix}${next}`;
}

/**
 * Compares blocker pairs around one write. A new link gets its signal from the Tracker writer. An existing link can
 * start blocking again when its blocker reopens. Only losing the last active link makes an unstarted Issue ready.
 */
export function recordUnblocked<T>(db: Database, now: () => number, run: () => T): T {
  const pairs = db.query<Link, []>(`${links} ORDER BY issue.id, blocker.id`);
  return db.transaction(() => {
    const before = new Map(pairs.all().map((link) => [link.prefix, link]));
    const result = run();
    if (before.size === 0) return result;
    const lost = new Set([...before.values()].filter((link) => link.active && link.ready_candidate).map((link) => link.issue_id));
    for (const { issue_id, prefix, active, blocker, key, url, tracker } of pairs.all()) {
      if (!active) continue;
      lost.delete(issue_id);
      if (before.get(prefix)?.active !== 0) continue;
      recordSignal(db, {
        source_id: nextSignal(db, `${prefix}reopened:`),
        observed_at: now(),
        pull_request_id: null,
        issue_id,
        origin: tracker === "github" ? "GitHub" : "Linear",
        fact: `${blocker} blocks ${key}`,
        action: blockerAction,
        url,
        step: "ready",
      });
    }
    for (const id of lost) {
      const issue = db.query<{ key: string; url: string }, [number]>(
        `SELECT issue.key, issue.url FROM issue JOIN work ON work.issue_id = issue.id WHERE issue.id = ? AND issue.state = 'open'
        AND NOT EXISTS (SELECT 1 FROM pull_request WHERE work_id = work.id)`,
      ).get(id);
      if (issue === null) continue;
      const { key, url } = issue;
      recordSignal(db, {
        source_id: nextSignal(db, `ready:${id}:`),
        observed_at: now(),
        pull_request_id: null,
        issue_id: id,
        origin: "Lander",
        fact: `${key} is ready, because no Issue blocks it now`,
        action: "Start it",
        url,
        step: "ready",
      });
    }
    return result;
  }).immediate();
}
