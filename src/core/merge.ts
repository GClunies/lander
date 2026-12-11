import type { Database } from "bun:sqlite";
import type { Config } from "./config/load.ts";
import { gatesOf } from "./config/gates.ts";
import { readPayloadRows } from "./rows.ts";
import { recordSignal } from "./signal.ts";
import { stage, type Stage } from "./stage.ts";

/** What decides the merge of a PR: its GitHub repository, the Repo of its mission, and whether the user said yes. */
type MergeRow = { id: number; github_repo: string; number: number; head_sha: string; repo: string; yes: 0 | 1 };

/** A Repo that is not in the config any more sets no gate. */
const noAsks = { merge: undefined, promote_prod: undefined, start_project: undefined, post_review: undefined };

/** The merge row of a change PR or a fix PR, which has a payload and a mission. */
function mergeRow(db: Database, pullRequestId: number): MergeRow {
  const row = db
    .query<MergeRow, [number]>(
      `SELECT pull_request.id, pull_request.github_repo, pull_request.number, pull_request.head_sha, repo.name AS repo, merge_yes.pull_request_id IS NOT NULL AS yes
      FROM pull_request JOIN payload ON payload.id = pull_request.payload_id JOIN mission ON mission.id = payload.mission_id JOIN repo ON repo.id = mission.repo_id
        LEFT JOIN merge_yes ON merge_yes.pull_request_id = pull_request.id
      WHERE pull_request.id = ?`,
    )
    .get(pullRequestId);
  if (row === null) throw new Error(`The PR ${pullRequestId} has no payload.`);
  return row;
}

/** Whether the merge waits for the yes of the user: the merge gate of the Repo is "ask", and the user did not say yes. */
function waitsForYes(config: Config, row: MergeRow): boolean {
  const asks = config.repos.find((repo) => repo.name === row.repo) ?? noAsks;
  return row.yes === 0 && gatesOf(config.gates, row.github_repo, asks).merge === "ask";
}

/** The stage with the merge gate of the Repo: a mergeable PR that waits for the yes of the user says so. */
export function withMergeGate(db: Database, config: Config, result: Stage): Stage {
  if (result.kind !== "mergeable" || !waitsForYes(config, mergeRow(db, result.pull_request_id))) return result;
  return { ...result, reason: "press m to allow the merge" };
}

/** Writes the yes of the user to the merge of the mergeable PR of the stage, and gives the number of the PR. It gives undefined, and writes nothing, when the stage waits for no yes. */
export function sayYes(db: Database, config: Config, result: Stage, now: number): number | undefined {
  if (result.kind !== "mergeable") return undefined;
  const row = mergeRow(db, result.pull_request_id);
  if (!waitsForYes(config, row)) return undefined;
  db.query<never, [number, number]>("INSERT INTO merge_yes (pull_request_id, said_at) VALUES (?, ?)").run(row.id, now);
  return row.number;
}

/** Writes the fact that the PR is mergeable. The head commit is part of the source ID, so a push gives a new fact. */
export function recordMergeableFact(db: Database, row: Pick<MergeRow, "id" | "github_repo" | "number" | "head_sha">, now: () => number): void {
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
 * Writes the fact that a PR is mergeable, for each payload whose stage is mergeable, when the merge gate of its Repo permits the
 * merge: "auto", or "ask" after the yes of the user.
 */
export function recordMergeableFacts(db: Database, config: Config, now: () => number): void {
  for (const { id } of db.query<{ id: number }, []>("SELECT id FROM payload ORDER BY id").all()) {
    const result = stage(readPayloadRows(db, id));
    if (result.kind !== "mergeable") continue;
    const row = mergeRow(db, result.pull_request_id);
    if (!waitsForYes(config, row)) recordMergeableFact(db, row, now);
  }
}
