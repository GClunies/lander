import type { Database } from "bun:sqlite";
import { readWorkRows } from "./rows.ts";
import { recordSignal } from "./signal.ts";
import { stage } from "./stage.ts";

/** What the mergeable fact of a PR names: its row, its GitHub repository, its number, and its head commit. */
type MergeRow = { id: number; github_repo: string; number: number; head_sha: string };

/** Writes the fact that the PR is mergeable. The head commit is part of the source ID, so a push gives a new fact. */
export function recordMergeableFact(db: Database, row: MergeRow, now: () => number): void {
  recordSignal(db, {
    source_id: `mergeable:${row.github_repo}#${row.number}:${row.head_sha}`,
    observed_at: now(),
    pull_request_id: row.id,
    issue_id: null,
    fact: `PR ${row.number} is mergeable: CI passed, and each review thread has an answer`,
    url: `https://github.com/${row.github_repo}/pull/${row.number}`,
  });
}

/**
 * Writes the fact that a PR is mergeable, for each Issue or request whose stage is mergeable, under each merge gate. The first prompt
 * of the agent names the gate, so the agent asks the user in its tab before it turns on auto-merge when the gate is "ask".
 */
export function recordMergeableFacts(db: Database, now: () => number): void {
  const mergeable = db
    .query<{ id: number }, []>("SELECT id FROM work ORDER BY id")
    .all()
    .flatMap(({ id }) => {
      const result = stage(readWorkRows(db, id));
      return result.kind === "mergeable" ? [result.pull_request_id] : [];
    });
  const rows = db
    .query<MergeRow, [string]>("SELECT id, github_repo, number, head_sha FROM pull_request WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id")
    .all(JSON.stringify(mergeable));
  for (const row of rows) recordMergeableFact(db, row, now);
}
