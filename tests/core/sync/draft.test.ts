import { expect, test } from "bun:test";
import { openDatabase } from "../../../src/core/database.ts";
import { type DraftText, discardDraft, readDrafts, saveDraft, storeDraft } from "../../../src/core/sync/draft.ts";
import { readProjectValues } from "../../../src/core/sync/values.ts";
import { addEdit, type ProjectChange, readWrites } from "../../../src/core/sync/write.ts";

/** The GitHub Project Billing and the Linear Project Import with their text, and the GitHub Issue #14, as telemetry read them. */
function seeded() {
  const db = openDatabase(":memory:");
  db.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO project (id, tracker, source_id, title, url, summary, body) VALUES
      (1, 'github', 'p1', 'Billing', 'u1', 'Bills.', 'One\nTwo\n'),
      (2, 'linear', 'lp1', 'Import', 'u2', 'Files.', '* one\n* two');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES (1, 1, 'github', 'acme/data', 'i14', '#14', 'Export', 'All rows.', 'u14', 'open');
  `);
  return db;
}

test("the summary and the body of a Project of each Tracker take a write of the user, pending, with the stored text as its base", () => {
  const db = seeded();
  const changes: [number, ProjectChange][] = [
    [1, { field: "summary", kind: "set", value: "All bills." }],
    [1, { field: "body", kind: "set", value: "One\nThree\n" }],
    [2, { field: "summary", kind: "set", value: "" }],
    [2, { field: "body", kind: "set", value: "* one\n* three" }],
  ];
  const ids = changes.map(([project, change]) => addEdit(db, readProjectValues(db, project), change, 10));
  expect(readWrites(db, { project: 1 }).map(({ id }) => id)).toEqual(ids.slice(0, 2));
  expect(readWrites(db, { ids }).map(({ tracker, field, base, value, outcome, issue_id }) => ({ tracker, field, base, value, outcome, issue_id }))).toEqual([
    { tracker: "github", field: "summary", base: "Bills.", value: "All bills.", outcome: null, issue_id: null },
    { tracker: "github", field: "body", base: "One\nTwo\n", value: "One\nThree\n", outcome: null, issue_id: null },
    // Linear clears the summary of a Project with an empty text.
    { tracker: "linear", field: "summary", base: "Files.", value: "", outcome: null, issue_id: null },
    { tracker: "linear", field: "body", base: "* one\n* two", value: "* one\n* three", outcome: null, issue_id: null },
  ]);
  expect(readWrites(db, { ids }).map((write) => ("project" in write ? write.project : undefined))).toEqual([
    { id: 1, source_id: "p1", title: "Billing" },
    { id: 1, source_id: "p1", title: "Billing" },
    { id: 2, source_id: "lp1", title: "Import" },
    { id: 2, source_id: "lp1", title: "Import" },
  ]);
});

test("an empty text that the Tracker of the Project cannot clear, and a text that changes nothing, each throw the reason and add no write", () => {
  const db = seeded();
  const refused: [number, ProjectChange, string][] = [
    [1, { field: "summary", kind: "set", value: "" }, "GitHub cannot clear the summary of a Project, so give it a text."],
    [1, { field: "body", kind: "set", value: " \n" }, "GitHub cannot clear the body of a Project, so give it a text."],
    [2, { field: "body", kind: "set", value: "" }, "Linear cannot clear the body of a Project, so give it a text."],
    [1, { field: "summary", kind: "set", value: "Bills." }, 'The Project "Billing" has this summary already.'],
    [2, { field: "body", kind: "set", value: "* one\n* two" }, 'The Project "Import" has this body already.'],
  ];
  for (const [project, change, reason] of refused) expect(() => addEdit(db, readProjectValues(db, project), change, 10), `${project} ${change.field}`).toThrow(reason);
  expect(db.query("SELECT count(*) AS count FROM write").get()).toEqual({ count: 0 });
});

test("a draft keeps the text of the user with its base, a save adds its write with that base and links it in one step, and a further change unlinks the write", () => {
  const db = seeded();
  const body: DraftText = { target: { kind: "project", id: 1 }, field: "body", base: "One\nTwo\n", text: "One\nTwo and a half\n" };
  storeDraft(db, body, 5);
  storeDraft(db, { ...body, text: "One\nThree\n" }, 6);
  expect(readDrafts(db, { kind: "project", id: 1 })).toEqual([{ ...body, text: "One\nThree\n", write: null, changed_at: 6 }]);
  // The base of the draft is the base of the write, also when a poll stored a newer text since the edit started.
  db.run("UPDATE project SET body = 'One\nTwo, by a person\n' WHERE id = 1");
  const id = saveDraft(db, { ...body, text: "One\nThree\n" }, 7);
  const [draft] = readDrafts(db, { kind: "project", id: 1 });
  expect(draft?.write).toMatchObject({ id, field: "body", base: "One\nTwo\n", value: "One\nThree\n", outcome: null });
  storeDraft(db, { ...body, text: "One\nFour\n" }, 8);
  expect(readDrafts(db, { kind: "project", id: 1 })).toEqual([{ ...body, text: "One\nFour\n", write: null, changed_at: 8 }]);
  expect(readWrites(db, { ids: [id] })[0]?.outcome).toBeNull();
});

test("a save that Lander refuses keeps the draft as it was and adds no write, a text that is its base has no draft, and a discard deletes the draft", () => {
  const db = seeded();
  const issue = { kind: "issue", id: 1 } as const;
  const title: DraftText = { target: issue, field: "title", base: "Export", text: "" };
  storeDraft(db, title, 5);
  expect(() => saveDraft(db, title, 6)).toThrow("The title of an Issue cannot be empty.");
  expect(readDrafts(db, issue)).toEqual([{ ...title, write: null, changed_at: 5 }]);
  expect(db.query("SELECT count(*) AS count FROM write").get()).toEqual({ count: 0 });
  storeDraft(db, { ...title, text: "Export" }, 7);
  expect(readDrafts(db, issue)).toEqual([]);
  const body: DraftText = { target: issue, field: "body", base: "All rows.", text: "Each row." };
  storeDraft(db, body, 8);
  storeDraft(db, { ...title, text: "Export all" }, 9);
  expect(readDrafts(db, issue).map(({ field }) => field)).toEqual(["title", "body"]);
  discardDraft(db, issue, "body");
  expect(readDrafts(db, issue).map(({ field }) => field)).toEqual(["title"]);
});

test("a draft row belongs to one Issue or one Project, a title only to an Issue and a summary only to a Project, and each field has one draft", () => {
  const db = seeded();
  const insert = (columns: Record<string, string | number | null>) =>
    db.run(`INSERT INTO draft (base, text, changed_at, ${Object.keys(columns).join(", ")}) VALUES ('a', 'b', 1, ${Object.keys(columns).map(() => "?").join(", ")})`, Object.values(columns));
  const refused = expect.objectContaining({ code: "SQLITE_CONSTRAINT_CHECK" });
  insert({ issue_id: 1, field: "title" });
  insert({ project_id: 1, field: "summary" });
  insert({ project_id: 1, field: "body" });
  expect(() => insert({ issue_id: 1, project_id: 1, field: "body" })).toThrow(refused);
  expect(() => insert({ field: "body" })).toThrow(refused);
  expect(() => insert({ project_id: 2, field: "title" })).toThrow(refused);
  expect(() => insert({ issue_id: 1, field: "summary" })).toThrow(refused);
  expect(() => insert({ issue_id: 1, field: "state" })).toThrow(refused);
  expect(() => insert({ issue_id: 1, field: "title" })).toThrow(expect.objectContaining({ code: "SQLITE_CONSTRAINT_UNIQUE" }));
  expect(() => insert({ project_id: 1, field: "body" })).toThrow(expect.objectContaining({ code: "SQLITE_CONSTRAINT_UNIQUE" }));
});
