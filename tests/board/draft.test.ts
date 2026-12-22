import { expect, test } from "bun:test";
import { draftsOf, draftState, issueTexts } from "../../src/board/form/draft.ts";
import { openDatabase } from "../../src/core/database.ts";
import { saveDraft } from "../../src/core/sync/draft.ts";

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
