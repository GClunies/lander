import type { Database } from "bun:sqlite";
import type { Config } from "./config/load.ts";
import { gatesOf } from "./config/gates.ts";
import { readWorkRows } from "./rows.ts";
import { recordSignal } from "./signal.ts";
import { stage, type Stage } from "./stage.ts";

/** The answer of the user to the question whether a PR auto-merges. */
export type MergeAnswer = "yes" | "no";

/** What decides the merge of a PR: its GitHub repository, the Repo of its agent, and the answer of the user, if any. */
type MergeRow = { id: number; github_repo: string; number: number; head_sha: string; repo: string; answer: MergeAnswer | null };

/** The question of the board for a mergeable PR: its row, its number, and its GitHub repository. */
export type MergeQuestion = { pull_request_id: number; number: number; github_repo: string };

/** A Repo that is not in the config any more sets no gate. */
const noAsks = { merge: undefined, promote_prod: undefined, start_project: undefined, post_review: undefined };

/** The merge row of a change PR or a fix PR, which has an Issue or request and an agent. */
function mergeRow(db: Database, pullRequestId: number): MergeRow {
  const row = db
    .query<MergeRow, [number]>(
      `SELECT pull_request.id, pull_request.github_repo, pull_request.number, pull_request.head_sha, repo.name AS repo, merge_answer.answer
      FROM pull_request JOIN work ON work.id = pull_request.work_id JOIN agent ON agent.id = work.agent_id JOIN repo ON repo.id = agent.repo_id
        LEFT JOIN merge_answer ON merge_answer.pull_request_id = pull_request.id
      WHERE pull_request.id = ?`,
    )
    .get(pullRequestId);
  if (row === null) throw new Error(`The PR ${pullRequestId} has no Issue or request.`);
  return row;
}

/**
 * The merge of a PR: "left" after a no of the user, which holds whatever the gate is later, "permitted" with the merge gate "auto" or
 * after a yes, and else "waits" for the answer of the user.
 */
function mergeOf(config: Config, row: MergeRow): "waits" | "left" | "permitted" {
  if (row.answer !== null) return row.answer === "yes" ? "permitted" : "left";
  const asks = config.repos.find((repo) => repo.name === row.repo) ?? noAsks;
  return gatesOf(config.gates, row.github_repo, asks).merge === "ask" ? "waits" : "permitted";
}

/** The stage with the merge gate of the Repo: a mergeable PR that waits for the answer of the user says so, and a PR after a no says that the user merges it. */
export function withMergeGate(db: Database, config: Config, result: Stage): Stage {
  if (result.kind !== "mergeable") return result;
  const row = mergeRow(db, result.pull_request_id);
  const merge = mergeOf(config, row);
  if (merge === "waits") return { ...result, asks: true, reason: "press m: auto-merge?" };
  return merge === "left" ? { ...result, reason: `you merge PR ${row.number} on GitHub` } : result;
}

/** The question of the mergeable PR of the stage, or undefined when the stage waits for no answer. */
export function mergeQuestion(db: Database, config: Config, result: Stage): MergeQuestion | undefined {
  if (result.kind !== "mergeable") return undefined;
  const row = mergeRow(db, result.pull_request_id);
  if (mergeOf(config, row) !== "waits") return undefined;
  return { pull_request_id: row.id, number: row.number, github_repo: row.github_repo };
}

/**
 * Writes the answer of the user to the question of the PR, and gives true when it wrote it. It writes nothing when the row of the PR is
 * not the PR that the question names any more, because SQLite gives the ID of a removed row to the next PR, or when the PR has an answer
 * already, for example from another board, so an answer never replaces an earlier one.
 */
export function answerMerge(db: Database, question: MergeQuestion, answer: MergeAnswer, now: number): boolean {
  const { pull_request_id, github_repo, number } = question;
  return (
    db
      .query<never, [MergeAnswer, number, number, string, number]>(
        `INSERT INTO merge_answer (pull_request_id, answer, said_at) SELECT id, ?, ? FROM pull_request WHERE id = ? AND github_repo = ? AND number = ?
        ON CONFLICT DO NOTHING`,
      )
      .run(answer, now, pull_request_id, github_repo, number).changes === 1
  );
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
 * The signals with no mergeable fact of a change PR or a fix PR whose merge is not permitted now. Such a fact waits from a time when the
 * merge gate was "auto", and it stays undelivered: a later yes gives it to the agent, and a no never does. A promotion PR has no merge gate.
 */
export function withoutHeldFacts<S extends { id: number }>(db: Database, config: Config, signals: readonly S[]): S[] {
  const held = new Set(
    db
      .query<{ id: number; pull_request_id: number }, [string]>(
        `SELECT signal.id, signal.pull_request_id FROM signal JOIN pull_request ON pull_request.id = signal.pull_request_id
        WHERE signal.id IN (SELECT value FROM json_each(?)) AND signal.source_id GLOB 'mergeable:*' AND pull_request.work_id IS NOT NULL`,
      )
      .all(JSON.stringify(signals.map(({ id }) => id)))
      .filter(({ pull_request_id }) => mergeOf(config, mergeRow(db, pull_request_id)) !== "permitted")
      .map(({ id }) => id),
  );
  return signals.filter(({ id }) => !held.has(id));
}

/**
 * Writes the fact that a PR is mergeable, for each Issue or request whose stage is mergeable, when the merge is permitted: the merge
 * gate of its Repo is "auto", or the user said yes. A PR that the user said no to never gets the fact.
 */
export function recordMergeableFacts(db: Database, config: Config, now: () => number): void {
  for (const { id } of db.query<{ id: number }, []>("SELECT id FROM work ORDER BY id").all()) {
    const result = stage(readWorkRows(db, id));
    if (result.kind !== "mergeable") continue;
    const row = mergeRow(db, result.pull_request_id);
    if (mergeOf(config, row) === "permitted") recordMergeableFact(db, row, now);
  }
}
