import { expect, test } from "bun:test";
import { join } from "node:path";
import { connectDatabase, openDatabase } from "../../../src/core/database.ts";
import schema from "../../../src/core/schema.sql" with { type: "text" };
import { pollIssues, sourceMarks } from "../../../src/telemetry/tracker/issues.ts";
import { scratchFolder } from "../../scratch.ts";
import { fakeGitHub, githubComments, planningStatus, recording } from "../../telemetry/fake-github.ts";
import { linearBefore } from "../../telemetry/tracker/before.ts";
import { fakeLinear } from "../../telemetry/tracker/fake-linear.ts";
import { withProjects } from "../../telemetry/tracker/fake-projects.ts";
import { githubNode, openRead } from "../../telemetry/tracker/issues/given.ts";

// Migration 34, which gives each Issue its status and its phase, together with the first poll after it, which fills them.

test("a database of version 33 keeps each Issue row with its links and its history, the name of each Linear state as its status with no phase until the next poll, and each option, and a GitHub status write with no Project goes to each Project, and the next poll fills the status and the phase of each Issue", async () => {
  const path = join(scratchFolder("lander-db-"), "lander.db");
  const first = connectDatabase(path);
  first.exec("PRAGMA foreign_keys = ON");
  first.exec(schema.slice(0, schema.indexOf("PRAGMA user_version = 33;\n") + "PRAGMA user_version = 33;\n".length));
  first.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO project (id, tracker, source_id, title, url) VALUES (1, 'github', 'p1', 'Billing', 'u1');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state, labels, assignees, milestone, workflow_state, priority, due_date, parent_id, estimate) VALUES
      (2, 1, 'github', 'acme/data', 'g1', '#1', 'Import', 'Each row.', 'https://github.com/acme/data/issues/1', 'open', '["bug"]', '[{"id":"u1","name":"mona"}]', '{"id":"m1","name":"v1"}', NULL, NULL, NULL, NULL, NULL),
      (5, 1, 'github', 'acme/data', 'g2', '#2', 'Parse', '', 'https://github.com/acme/data/issues/2', 'closed', '[]', '[]', NULL, NULL, NULL, NULL, 2, NULL),
      (9, 1, 'linear', 'PD', 'l1', 'PD-1', 'Export', '', 'https://linear.app/acme/issue/PD-1', 'open', '[]', '[]', NULL, '{"id":"ws1","name":"Ready"}', 2, '2026-12-31', NULL, 3);
    INSERT INTO issue_project (issue_id, project_id, position, status_option) VALUES (2, 1, 0, '{"id":"st1","name":"Todo"}');
    INSERT INTO blocked_by (issue_id, blocker_id) VALUES (2, 5);
    INSERT INTO agent (id, repo_id, harness) VALUES (1, 1, 'fake');
    INSERT INTO work (id, agent_id, issue_id) VALUES (1, 1, 2);
    INSERT INTO signal (source_id, observed_at, issue_id, fact, url) VALUES ('issue:github:g1:7', 7, 2, '#1 changed', 'u');
    INSERT INTO option (id, tracker, source, kind, parent, source_id, name) VALUES
      (3, 'github', 'acme/data', 'status', 'p1', 'st1', 'Todo'), (4, 'linear', 'PD', 'status', NULL, 'ws1', 'Ready'), (8, 'linear', 'PD', 'milestone', 'lp1', 'lm1', 'Beta');
    INSERT INTO write (id, source_id, issue_id, field, kind, base, value, made_at) VALUES
      (1, 'status:github:g1:1:m1', 2, 'status', 'set', '[]', '{"project":null,"name":"QA"}', 10),
      (2, 'edit:a', 2, 'status', 'set', '[]', '{"project":{"id":"p1","name":"Billing"},"name":"QA"}', 11),
      (3, 'edit:b', 9, 'status', 'set', '[]', '{"project":null,"name":"Doing"}', 12),
      (4, 'edit:c', 2, 'milestone', 'set', 'null', 'null', 13);
  `);
  const kept = (on: typeof first) => [
    on.query("SELECT id, repo_id, tracker, source, source_id, key, title, body, url, state, labels, assignees, milestone, priority, due_date, parent_id, estimate FROM issue ORDER BY id").all(),
    on.query("SELECT id, agent_id, issue_id, request FROM work ORDER BY id").all(),
    on.query("SELECT id, tracker, source, kind, parent, source_id, name FROM option ORDER BY id").all(),
    on.query("SELECT id, source_id, observed_at, pull_request_id, issue_id, fact, url, wait_rung_id FROM signal ORDER BY id").all(),
    ...["issue_project", "blocked_by"].map((table) => on.query(`SELECT * FROM ${table} ORDER BY rowid`).all()),
  ];
  const before = kept(first);
  first.close();
  const db = openDatabase(path);
  expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 40 });
  expect(kept(db)).toEqual(before);
  expect(db.query("SELECT id, status, status_position, phase FROM issue ORDER BY id").all()).toEqual([
    { id: 2, status: null, status_position: null, phase: null },
    { id: 5, status: null, status_position: null, phase: null },
    { id: 9, status: '{"id":"ws1","name":"Ready"}', status_position: null, phase: null },
  ]);
  // Before this version only the status of a rung and the landed status had no Project on GitHub, and they go to each Project.
  expect(db.query("SELECT id, value FROM write ORDER BY id").all()).toEqual([
    { id: 1, value: '{"project":"each","name":"QA"}' },
    { id: 2, value: '{"project":{"id":"p1","name":"Billing"},"name":"QA"}' },
    { id: 3, value: '{"project":null,"name":"Doing"}' },
    { id: 4, value: "null" },
  ]);
  expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
  db.run("INSERT INTO option (tracker, source, kind, parent, source_id, name) VALUES ('github', 'acme/data', 'status', NULL, 'is1', 'Todo')");

  const [open, closed] = [githubNode("acme/data", 1, { id: "g1", status: planningStatus("Todo") }), githubNode("acme/data", 2, { id: "g2", state: "CLOSED", status: planningStatus("Done") })];
  const { github, failed, failures } = fakeGitHub(
    withProjects((request) => (request.startsWith('POST /graphql {"owner":') ? openRead([open]) : request.startsWith('POST /graphql {"ids":') ? { data: { nodes: [closed] } } : githubComments(request))),
  );
  const recorded = linearBefore(await recording("linear-DATA-issues")).data.issues;
  const ready = { ...recorded.nodes[0], id: "l1", identifier: "PD-1", team: { key: "PD" }, state: { id: "ws1", name: "Ready", type: "unstarted", position: 1.5 } };
  const linear = fakeLinear(withProjects((request) => (request.startsWith('POST /graphql {"team":') ? { data: { issues: { ...recorded, nodes: [ready] } } } : undefined)));
  await pollIssues(db, { github, linear: linear.linear }, [{ name: "data", github: ["acme/data"], linear: ["PD"] }], sourceMarks(), failed, () => 1);
  linear.stop();
  expect(failures).toEqual([]);
  expect(db.query("SELECT id, state, json_extract(status, '$.name') AS status, status_position, phase FROM issue ORDER BY id").all()).toEqual([
    { id: 2, state: "open", status: "Todo", status_position: 2, phase: "planned" },
    { id: 5, state: "closed", status: "Done", status_position: 5, phase: "completed" },
    { id: 9, state: "open", status: "Ready", status_position: 1.5, phase: "planned" },
  ]);
  db.close();
});
