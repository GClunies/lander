import type { Database } from "bun:sqlite";
import { readIssueValues, readProjectValues, type Target } from "./values.ts";
import { insertWrite, type NewRow, readWrites, userEditRow, type Write } from "./write.ts";

/**
 * A text that the user edits, with its base, which is the text that the edit started from: the title or the body of an Issue, or the
 * summary or the body of a Project.
 */
export type DraftText =
  | { target: Extract<Target, { kind: "issue" }>; field: "title" | "body"; base: string; text: string }
  | { target: Extract<Target, { kind: "project" }>; field: "summary" | "body"; base: string; text: string };

/**
 * A draft: the text of an edit of the user that Lander did not save in the Tracker yet, with the write that saves it. The write is null
 * when the user changed the text after the last save, or did not save it yet.
 */
export type Draft = DraftText & { write: Write | null; changed_at: number };

type DraftRow = { issue_id: number | null; project_id: number | null; field: DraftText["field"]; base: string; text: string; write_id: number | null; changed_at: number };

const columnOf = { issue: "issue_id", project: "project_id" } as const;

/** Inserts the draft, or replaces the draft of its field, with the write that saves it. Call it in a transaction. */
function putDraft(db: Database, { target, field, base, text }: DraftText, writeId: number | null, now: number): void {
  db.run(
    `INSERT INTO draft (${columnOf[target.kind]}, field, base, text, write_id, changed_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT DO UPDATE SET base = excluded.base, text = excluded.text, write_id = excluded.write_id, changed_at = excluded.changed_at`,
    [target.id, field, base, text, writeId, now],
  );
}

/** Deletes the draft of the field of the target, if it has one. */
export function discardDraft(db: Database, target: Target, field: DraftText["field"]): void {
  db.transaction(() => db.run(`DELETE FROM draft WHERE ${columnOf[target.kind]} = ? AND field = ?`, [target.id, field])).immediate();
}

/**
 * Stores the text of the user as the draft of its field, with no write, so a later save of the draft adds a new write and the settle of
 * an earlier write no longer deletes the draft. A text that is its base has nothing to save, so it deletes the draft. It makes no network call.
 */
export function storeDraft(db: Database, draft: DraftText, now: number): void {
  if (draft.text === draft.base) return discardDraft(db, draft.target, draft.field);
  db.transaction(() => putDraft(db, draft, null, now)).immediate();
}

/** The columns of the write of the draft: the target as Lander last read it, with the base of the draft as the value of its field. */
function rowOf(db: Database, { target, field, base, text }: DraftText): NewRow {
  const change = { field, kind: "set" as const, value: text };
  if (target.kind === "issue") {
    const issue = readIssueValues(db, target.id);
    return userEditRow(db, { ...issue, values: { ...issue.values, [field]: base } }, change);
  }
  const project = readProjectValues(db, target.id);
  return userEditRow(db, { ...project, values: { ...project.values, [field]: base } }, change);
}

/**
 * Adds the write of the text of the draft, with the base of the draft as the base of the write, and stores the draft with that write, in
 * one transaction, and gives the ID of the write. Telemetry sends it, and the settle of the write as done deletes the draft. A text that
 * `addEdit` refuses, for example an empty title or a text that is its base, throws the reason, and adds no write and changes no draft.
 */
export function saveDraft(db: Database, draft: DraftText, now: number): number {
  return db
    .transaction(() => {
      const id = insertWrite(db, rowOf(db, draft), now);
      putDraft(db, draft, id, now);
      return id;
    })
    .immediate();
}

/** The target of a draft with the outcome of the write that saves it, or null with no write. */
export type DraftWrite = { target: Target; write: Pick<Write, "outcome"> | null };

/** The target of each draft, with the outcome of the write that saves it, in one query, with no text, for the list of the board. */
export function readDraftWrites(db: Database): DraftWrite[] {
  return db
    .query<Target & { write_id: number | null; outcome: Write["outcome"] }, []>(
      `SELECT CASE WHEN draft.issue_id IS NULL THEN 'project' ELSE 'issue' END AS kind, coalesce(draft.issue_id, draft.project_id) AS id, draft.write_id, write.outcome
        FROM draft LEFT JOIN write ON write.id = draft.write_id`,
    )
    .all()
    .map(({ kind, id, write_id, outcome }) => ({ target: { kind, id }, write: write_id === null ? null : { outcome } }));
}

/** The drafts of the target, each with the write that saves it, in the order of their fields: title, summary, then body. */
export function readDrafts(db: Database, target: Target): Draft[] {
  const rows = db
    .query<DraftRow, [number]>(
      `SELECT issue_id, project_id, field, base, text, write_id, changed_at FROM draft WHERE ${columnOf[target.kind]} = ? ORDER BY CASE field WHEN 'title' THEN 0 WHEN 'summary' THEN 1 ELSE 2 END`,
    )
    .all(target.id);
  const writes = readWrites(db, { ids: rows.flatMap(({ write_id }) => (write_id === null ? [] : [write_id])) });
  return rows.map(({ field, base, text, write_id, changed_at }) => {
    const write = writes.find(({ id }) => id === write_id) ?? null;
    return { target, field, base, text, write, changed_at } as Draft;
  });
}
