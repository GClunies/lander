import { expect, test } from "bun:test";
import { join } from "node:path";
import { connectDatabase, openDatabase } from "../../../src/core/database.ts";
import schema from "../../../src/core/schema.sql" with { type: "text" };
import { writeTrackers } from "../../../src/telemetry/tracker/write.ts";
import { scratchFolder } from "../../scratch.ts";
import { scene } from "../../telemetry/scene.ts";
import { inStatus, syncWorld } from "../../telemetry/tracker/model.ts";

// Migration 36, which keeps the status of each Issue at the start of its agent, together with the first writes after it.

test("a database of version 35 keeps its agents, their work, and its options, and an agent that runs at the upgrade sets no status on its Issue", async () => {
  const path = join(scratchFolder("lander-db-"), "lander.db");
  const first = connectDatabase(path);
  first.exec("PRAGMA foreign_keys = ON");
  first.exec(schema.slice(0, schema.indexOf("PRAGMA user_version = 35;\n") + "PRAGMA user_version = 35;\n".length));
  first.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state, status, status_position, phase) VALUES
      (1, 1, 'github', 'acme/data', 'i14', '#14', 'Export', '', 'https://github.com/acme/data/issues/14', 'open', '{"id":"IS_kgAD","name":"Todo"}', 2, 'planned');
    INSERT INTO agent (id, repo_id, harness, session, block, folder, started_at, branch, tab_name) VALUES (3, 1, 'fake', 's3', 'block:3', '/tmp/data-14', 5, 'lander/14', '#14 Export');
    INSERT INTO work (id, agent_id, issue_id, request) VALUES (1, 3, 1, NULL), (2, 3, NULL, 'Fix the typo');
    INSERT INTO option (id, tracker, source, kind, parent, source_id, name) VALUES (7, 'github', 'acme/web', 'status', NULL, 'IS_kgAE', 'In progress');
  `);
  first.close();
  const db = openDatabase(path);
  expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 41 });
  expect(db.query("SELECT id, session, branch, project_id FROM agent").all()).toEqual([{ id: 3, session: "s3", branch: "lander/14", project_id: null }]);
  expect(db.query("SELECT id, issue_id, request, start_status FROM work ORDER BY id").all()).toEqual([
    { id: 1, issue_id: 1, request: null, start_status: null },
    { id: 2, issue_id: null, request: "Fix the typo", start_status: null },
  ]);
  expect(db.query("SELECT id, name, start FROM option").all()).toEqual([{ id: 7, name: "In progress", start: 0 }]);

  const world = syncWorld(db);
  Object.assign(world.github.world.get("i14") ?? {}, inStatus("github", "Todo"));
  world.read("github", "i14");
  db.run("UPDATE option SET start = 1 WHERE source = 'acme/data' AND name = 'In progress' AND parent IS NULL");
  await writeTrackers(world.poll, world.writers, (await scene()).control.config);
  expect({ sent: world.sent, writes: world.writes() }).toEqual({ sent: [], writes: [] });

  // Only a status of an Issue itself is the status of a start, and a status at the start has an ID and a name, or is the JSON null.
  const refused = expect.objectContaining({ code: "SQLITE_CONSTRAINT_CHECK" });
  expect(() => db.run("UPDATE option SET start = 1 WHERE kind = 'label'")).toThrow(refused);
  expect(() => db.run("UPDATE option SET start = 1 WHERE kind = 'status' AND parent IS NOT NULL")).toThrow(refused);
  expect(() => db.run("UPDATE work SET start_status = '{\"name\":\"Todo\"}' WHERE id = 1")).toThrow(refused);
  db.run("UPDATE work SET start_status = 'null' WHERE id = 1");
  db.close();
});
