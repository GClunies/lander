import { expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../../src/core/database.ts";
import { recordSignal } from "../../src/core/signal.ts";

const brief = [
  "repo",
  "rung",
  "project",
  "issue",
  "blocked_by",
  "mission",
  "payload",
  "pull_request",
  "check_run",
  "review",
  "thread",
  "comment",
  "deployment",
  "qa_run",
  "evidence",
  "signal",
  "delivery",
];

function tables(db: ReturnType<typeof openDatabase>) {
  return db
    .query<{ name: string; strict: number }, []>("SELECT name, strict FROM pragma_table_list WHERE schema = 'main' AND name NOT LIKE 'sqlite_%'")
    .all();
}

test("the migration creates the tables of the Brief and the promotion link, each one STRICT", () => {
  const found = tables(openDatabase(":memory:"));
  expect(found.map((t) => t.name).toSorted()).toEqual([...brief, "promotion_payload"].toSorted());
  expect(found.filter((t) => t.strict !== 1)).toEqual([]);
});

test("each column that holds the ID of another row is a foreign key, and no column holds a stage or a status", () => {
  const db = openDatabase(":memory:");
  const columns = tables(db).flatMap(({ name }) => {
    const foreign = new Set(db.query<{ from: string }, [string]>("SELECT \"from\" FROM pragma_foreign_key_list(?)").all(name).map((f) => f.from));
    return db
      .query<{ name: string }, [string]>("SELECT name FROM pragma_table_info(?)")
      .all(name)
      .map((column) => ({ column: `${name}.${column.name}`, reference: column.name.endsWith("_id") && column.name !== "source_id", foreign: foreign.has(column.name) }));
  });
  expect(columns.filter((c) => c.reference !== c.foreign)).toEqual([]);
  expect(columns.filter((c) => /\.(stage|status)$/.test(c.column))).toEqual([]);
});

test("the database refuses a row that names a row that does not exist", () => {
  const db = openDatabase(":memory:");
  expect(() => db.run("INSERT INTO rung (repo_id, name) VALUES (99, 'dev')")).toThrow(expect.objectContaining({ code: "SQLITE_CONSTRAINT_FOREIGNKEY" }));
});

test("a second open of the same file keeps the rows and does not migrate again", () => {
  const path = join(tmpdir(), `lander-${crypto.randomUUID()}.db`);
  try {
    const first = openDatabase(path);
    first.run("INSERT INTO repo (name) VALUES ('lander')");
    first.close();
    const second = openDatabase(path);
    expect(second.query("SELECT name FROM repo").all()).toEqual([{ name: "lander" }]);
    expect(second.query("PRAGMA user_version").get()).toEqual({ user_version: 1 });
    second.close();
  } finally {
    rmSync(path, { force: true });
  }
});

test("a second write of the same signal changes nothing", () => {
  const db = openDatabase(":memory:");
  const signal = { source_id: "check_run:41:failed", observed_at: 1, pull_request_id: null, issue_id: null, fact: "check `test` failed on PR 12", url: "https://github.com/GClunies/lander/pull/12" };
  recordSignal(db, signal);
  const before = db.query("SELECT * FROM signal").all();
  recordSignal(db, { ...signal, observed_at: 2 });
  expect(db.query("SELECT * FROM signal").all()).toEqual(before);
  expect(before).toHaveLength(1);
});
