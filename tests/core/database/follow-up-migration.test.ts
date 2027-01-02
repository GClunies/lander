import { expect, test } from "bun:test";
import { join } from "node:path";
import { connectDatabase, openDatabase } from "../../../src/core/database.ts";
import schema from "../../../src/core/schema.sql" with { type: "text" };
import { scratchFolder } from "../../scratch.ts";

test("a database of version 38 keeps each follow-up as a proposal to create only and rejects unknown actions and start choices", () => {
  const path = join(scratchFolder("lander-db-"), "lander.db");
  const first = connectDatabase(path);
  const last = "PRAGMA user_version = 38;\n";
  first.exec(schema.slice(0, schema.indexOf(last) + last.length));
  first.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES (1, 1, 'github', 'acme/data', 'i14', '#14', 'Export', '', 'u', 'open');
    INSERT INTO agent (id, repo_id, harness) VALUES (1, 1, 'flywheel');
    INSERT INTO follow_up (issue_id, agent_id, title, body) VALUES (1, 1, 'Docs', 'The guide is old.');
  `);
  first.close();
  const db = openDatabase(path);
  expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 41 });
  expect(db.query("SELECT title, body, action, start_agent FROM follow_up").all()).toEqual([{ title: "Docs", body: "The guide is old.", action: "create", start_agent: 0 }]);
  expect(() => db.exec("UPDATE follow_up SET action = 'other'")).toThrow("CHECK constraint failed");
  expect(() => db.exec("UPDATE follow_up SET start_agent = 2")).toThrow("CHECK constraint failed");
  db.close();
});
