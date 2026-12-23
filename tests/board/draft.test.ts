import { expect, test } from "bun:test";
import { draftsOf, draftState, draftTags, issueTexts } from "../../src/board/form/draft.ts";
import { openDatabase } from "../../src/core/database.ts";
import { readDraftWrites, saveDraft, storeDraft } from "../../src/core/sync/draft.ts";

test("a draft kept after a skipped save takes the color of a skipped write, and one kept after a failed save the color of a failed write", () => {
  const db = openDatabase(":memory:");
  db.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES (1, 1, 'github', 'acme/data', 'i14', '#14', 'Export', 'All rows.', 'u14', 'open');
  `);
  const issue = { kind: "issue", id: 1 } as const;
  const title = saveDraft(db, { target: issue, field: "title", base: "Export", text: "Export all" }, 1);
  const body = saveDraft(db, { target: issue, field: "body", base: "All rows.", text: "Each row." }, 1);
  db.run("UPDATE write SET settled_at = 2, outcome = 'skipped', reason = 'The title on GitHub changed.' WHERE id = ?", [title]);
  db.run("UPDATE write SET settled_at = 2, outcome = 'failed', reason = 'GitHub refused the body.' WHERE id = ?", [body]);
  expect(draftsOf(issueTexts(db, 1)).map((text) => draftState(text))).toEqual([
    { word: "kept", color: "warn", reason: "The title on GitHub changed.", changed: false },
    { word: "kept", color: "bad", reason: "GitHub refused the body.", changed: false },
  ]);
});

test("the list tags an Issue or a Project with a draft that waits for the user: bad when a draft is kept, warn when one is not saved, and none while every draft saves", () => {
  const db = openDatabase(":memory:");
  db.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES
      (1, 1, 'github', 'acme/data', 'i14', '#14', 'Export', 'All rows.', 'u14', 'open'),
      (2, 1, 'github', 'acme/data', 'i15', '#15', 'Import', 'All files.', 'u15', 'open');
    INSERT INTO project (id, tracker, source_id, title, url, summary, body) VALUES (1, 'github', 'p1', 'Billing', 'u1', 'Bills.', ''), (2, 'github', 'p2', 'Payments', 'u2', 'Pays.', '');
  `);
  const kept = saveDraft(db, { target: { kind: "issue", id: 1 }, field: "title", base: "Export", text: "Export all" }, 1);
  db.run("UPDATE write SET settled_at = 2, outcome = 'skipped', reason = 'The title on GitHub changed.' WHERE id = ?", [kept]);
  storeDraft(db, { target: { kind: "issue", id: 1 }, field: "body", base: "All rows.", text: "Each row." }, 1);
  storeDraft(db, { target: { kind: "issue", id: 2 }, field: "body", base: "All files.", text: "Each file." }, 1);
  storeDraft(db, { target: { kind: "project", id: 1 }, field: "summary", base: "Bills.", text: "All bills." }, 1);
  saveDraft(db, { target: { kind: "project", id: 2 }, field: "summary", base: "Pays.", text: "All pays." }, 1);
  expect(draftTags(readDraftWrites(db))).toEqual(new Map([["issue:1", "bad"], ["issue:2", "warn"], ["project:1", "warn"]]));
});
