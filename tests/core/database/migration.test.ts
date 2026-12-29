import { expect, test } from "bun:test";
import { join } from "node:path";
import { endingAgents, readAgents } from "../../../src/core/agent.ts";
import { checkConfig } from "../../../src/core/config/load.ts";
import { connectDatabase, openDatabase } from "../../../src/core/database.ts";
import { recordDoneFacts } from "../../../src/core/done.ts";
import { readWorkRows } from "../../../src/core/rows.ts";
import schema from "../../../src/core/schema.sql" with { type: "text" };
import { stage } from "../../../src/core/stage.ts";
import { scratchFolder } from "../../scratch.ts";

test("a database of version 14 keeps each Issue with its source and its Project, its foreign keys hold, and each status, close, and landed status that Lander set is a done write", () => {
  const path = join(scratchFolder("lander-db-"), "lander.db");
  const first = connectDatabase(path);
  first.exec("PRAGMA foreign_keys = ON");
  first.exec(schema.slice(0, schema.indexOf("PRAGMA user_version = 14;\n") + "PRAGMA user_version = 14;\n".length));
  first.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO project (id, tracker, source_id, title, url) VALUES (1, 'github', 'p1', 'Billing', 'https://github.com/orgs/acme/projects/1');
    INSERT INTO issue (id, repo_id, project_id, tracker, source_id, key, title, body, url, state, labels) VALUES
      (1, 1, 1, 'github', 'i14', '#14', 'Export', '', 'https://github.com/acme/data/issues/14', 'open', '["bug"]'),
      (2, 1, NULL, 'linear', 'lin-7', 'DATA-7', 'Import', '', 'https://linear.app/acme/issue/DATA-7', 'closed', '[]');
    INSERT INTO blocked_by (issue_id, blocker_id) VALUES (1, 2);
    INSERT INTO agent (id, repo_id, harness) VALUES (1, 1, 'flywheel');
    INSERT INTO work (id, agent_id, issue_id) VALUES (1, 1, 1), (2, 1, 2);
    INSERT INTO signal (id, source_id, observed_at, issue_id, fact, url) VALUES
      (1, 'status:github:i14:1:m1', 5, 1, 'Lander set the status "QA" on #14', 'u'),
      (2, 'closed:linear:lin-7', 6, 2, 'Lander closed DATA-7, because it landed', 'u'),
      (3, 'landed_status:github:i14', 7, 1, 'Lander set the status "Done" on #14', 'u'),
      (4, 'deployment_status:9:success', 8, NULL, 'the deployment succeeded', 'u'),
      (5, 'issue:github:i14:2026', 9, 1, '#14 changed', 'u');
  `);
  first.close();
  const db = openDatabase(path);
  expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 32 });
  expect(db.query("SELECT id, tracker, source, key, labels, assignees, milestone, workflow_state, priority, due_date FROM issue ORDER BY id").all()).toEqual([
    { id: 1, tracker: "github", source: "acme/data", key: "#14", labels: '["bug"]', assignees: "[]", milestone: null, workflow_state: null, priority: null, due_date: null },
    { id: 2, tracker: "linear", source: "DATA", key: "DATA-7", labels: "[]", assignees: "[]", milestone: null, workflow_state: null, priority: null, due_date: null },
  ]);
  expect(db.query("SELECT issue_id, project_id, position, status_option FROM issue_project").all()).toEqual([{ issue_id: 1, project_id: 1, position: 0, status_option: null }]);
  expect(db.query("SELECT source_id, issue_id, field, kind, base, value, made_at, settled_at, outcome, reason FROM write ORDER BY id").all()).toEqual([
    { source_id: "status:github:i14:1:m1", issue_id: 1, field: "status", kind: "set", base: null, value: null, made_at: 5, settled_at: 5, outcome: "done", reason: null },
    { source_id: "closed:linear:lin-7", issue_id: 2, field: "state", kind: "set", base: null, value: null, made_at: 6, settled_at: 6, outcome: "done", reason: null },
    { source_id: "landed_status:github:i14", issue_id: 1, field: "status", kind: "set", base: null, value: null, made_at: 7, settled_at: 7, outcome: "done", reason: null },
  ]);
  expect(db.query("SELECT count(*) AS count FROM signal").get()).toEqual({ count: 5 });
  expect(db.query("SELECT issue_id, blocker_id FROM blocked_by").all()).toEqual([{ issue_id: 1, blocker_id: 2 }]);
  expect(db.query("SELECT issue_id FROM work ORDER BY id").all()).toEqual([{ issue_id: 1 }, { issue_id: 2 }]);
  expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
  expect(db.query("SELECT name FROM pragma_table_info('issue') WHERE name = 'project_id'").all()).toEqual([]);
  expect(() => db.run("INSERT INTO issue_project (issue_id, project_id, position) VALUES (99, 1, 0)")).toThrow(expect.objectContaining({ code: "SQLITE_CONSTRAINT_FOREIGNKEY" }));
  expect(() => db.run("INSERT INTO blocked_by (issue_id, blocker_id) VALUES (99, 1)")).toThrow(expect.objectContaining({ code: "SQLITE_CONSTRAINT_FOREIGNKEY" }));
  db.close();
});

test("a database of version 17 keeps each write with each of its columns and its ID, also one that migration 15 made from a signal, each Issue has no parent, and the rebuilt write table takes the delete of an Issue", () => {
  const path = join(scratchFolder("lander-db-"), "lander.db");
  const first = connectDatabase(path);
  first.exec("PRAGMA foreign_keys = ON");
  first.exec(schema.slice(0, schema.indexOf("PRAGMA user_version = 17;\n") + "PRAGMA user_version = 17;\n".length));
  first.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES (1, 1, 'github', 'acme/data', 'i14', '#14', 'Export', '', 'u', 'open');
    INSERT INTO write (id, source_id, issue_id, repo_id, tracker, source, field, kind, base, value, made_at, sent_at, settled_at, outcome, reason) VALUES
      (2, 'status:github:i14:1:m1', 1, NULL, NULL, NULL, 'status', 'set', NULL, NULL, 3, NULL, 3, 'done', NULL),
      (4, 'edit:a', 1, NULL, NULL, NULL, 'title', 'set', '"Export"', '"Export rows"', 5, 6, 7, 'failed', 'GitHub refused it.'),
      (9, 'create:b', NULL, 1, 'github', 'acme/data', 'issue', 'create', NULL, '{"title":"New"}', 8, NULL, NULL, NULL, NULL);
  `);
  const before = first.query("SELECT * FROM write ORDER BY id").all();
  first.close();
  const db = openDatabase(path);
  expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 32 });
  expect(db.query("SELECT id, source_id, issue_id, repo_id, tracker, source, field, kind, base, value, made_at, sent_at, settled_at, outcome, reason FROM write ORDER BY id").all()).toEqual(before);
  expect(db.query("SELECT DISTINCT project_id FROM write").all()).toEqual([{ project_id: null }]);
  expect(db.query("SELECT id, parent_id FROM issue").all()).toEqual([{ id: 1, parent_id: null }]);
  expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
  db.run(`INSERT INTO write (source_id, made_at, field, kind, base, value, issue_id) VALUES ('delete:c', 9, 'issue', 'delete', '{}', '{"rewire":[]}', 1)`);
  db.close();
});

test("a database of version 18 loses each plan agent and its plan table, and keeps each other agent with its work and each Issue", () => {
  const path = join(scratchFolder("lander-db-"), "lander.db");
  const first = connectDatabase(path);
  first.exec("PRAGMA foreign_keys = ON");
  first.exec(schema.slice(0, schema.indexOf("PRAGMA user_version = 18;\n") + "PRAGMA user_version = 18;\n".length));
  first.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES
      (1, 1, 'github', 'acme/data', 'i14', '#14', 'Export', '', 'https://github.com/acme/data/issues/14', 'open'),
      (2, 1, 'github', 'acme/data', 'i15', '#15', 'Plan me', '', 'https://github.com/acme/data/issues/15', 'open');
    INSERT INTO agent (id, repo_id, harness, session, block, folder, started_at, branch) VALUES
      (1, 1, 'flywheel', 's1', 'block:1', '/tmp/lander-14', 5, 'lander/14'),
      (2, 1, 'flywheel', 's2', 'block:2', '/tmp/plan-data-issue-2', 6, NULL);
    INSERT INTO work (id, agent_id, issue_id, request) VALUES (1, 1, 1, NULL), (2, 1, NULL, 'Fix the typo');
    INSERT INTO plan (agent_id, issue_id, project_id) VALUES (2, 2, NULL);
    INSERT INTO signal (id, source_id, observed_at, issue_id, fact, url) VALUES (1, 'issue:github:i14:7', 7, 1, '#14 changed', 'u');
    INSERT INTO delivery (signal_id, agent_id, finished) VALUES (1, 1, 1), (1, 2, 1);
  `);
  // The columns of an Issue at version 18, because a later migration adds columns.
  const issueColumns = first.query<{ name: string }, []>("SELECT name FROM pragma_table_info('issue')").all().map(({ name }) => name).join(", ");
  const kept = (on: typeof first) => ({
    agents: on.query("SELECT id, repo_id, harness, session, block, folder, started_at, branch, tab_name FROM agent WHERE id = 1").all(),
    work: on.query("SELECT * FROM work ORDER BY id").all(),
    issues: on.query(`SELECT ${issueColumns} FROM issue ORDER BY id`).all(),
    deliveries: on.query("SELECT * FROM delivery WHERE agent_id = 1").all(),
  });
  const before = kept(first);
  first.close();
  const db = openDatabase(path);
  expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 32 });
  expect(db.query("SELECT name FROM pragma_table_list WHERE name = 'plan'").all()).toEqual([]);
  expect(db.query("SELECT id FROM agent").all()).toEqual([{ id: 1 }]);
  expect(db.query("SELECT agent_id FROM delivery").all()).toEqual([{ agent_id: 1 }]);
  expect(kept(db)).toEqual(before);
  expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
  db.close();
});

test("a database of version 20 keeps each write with each of its columns and its ID, each Project gets an empty summary and body, and the new tables take the edit of the text of a Project and its draft", () => {
  const path = join(scratchFolder("lander-db-"), "lander.db");
  const first = connectDatabase(path);
  first.exec("PRAGMA foreign_keys = ON");
  first.exec(schema.slice(0, schema.indexOf("PRAGMA user_version = 20;\n") + "PRAGMA user_version = 20;\n".length));
  first.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO project (id, tracker, source_id, title, url) VALUES (1, 'github', 'p1', 'Billing', 'u');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES (1, 1, 'github', 'acme/data', 'i14', '#14', 'Export', '', 'u', 'open');
    INSERT INTO write (id, source_id, issue_id, project_id, repo_id, tracker, source, field, kind, base, value, made_at, sent_at, settled_at, outcome, reason) VALUES
      (2, 'status:github:i14:1:m1', 1, NULL, NULL, NULL, NULL, 'status', 'set', NULL, NULL, 3, NULL, 3, 'done', NULL),
      (4, 'edit:a', 1, NULL, NULL, NULL, NULL, 'title', 'set', '"Export"', '"Export rows"', 5, 6, 7, 'failed', 'GitHub refused it.'),
      (6, 'delete:c', NULL, 1, NULL, NULL, NULL, 'project', 'delete', '{"members":[]}', '{"rewire":[]}', 8, NULL, NULL, NULL, NULL),
      (9, 'create:b', NULL, NULL, 1, 'github', 'acme/data', 'issue', 'create', NULL, '{"title":"New"}', 8, NULL, NULL, NULL, NULL);
  `);
  const before = first.query("SELECT * FROM write ORDER BY id").all();
  first.close();
  const db = openDatabase(path);
  expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 32 });
  expect(db.query("SELECT * FROM write ORDER BY id").all()).toEqual(before);
  expect(db.query("SELECT id, summary, body FROM project").all()).toEqual([{ id: 1, summary: "", body: "" }]);
  expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
  db.run(`INSERT INTO write (id, source_id, made_at, field, kind, base, value, project_id) VALUES (10, 'edit:d', 9, 'summary', 'set', '""', '"Bills"', 1)`);
  db.run("INSERT INTO draft (project_id, field, base, text, write_id, changed_at) VALUES (1, 'summary', '', 'Bills', 10, 9)");
  expect(() => db.run("INSERT INTO draft (project_id, field, base, text, write_id, changed_at) VALUES (1, 'body', '', 'x', 11, 9)")).toThrow(expect.objectContaining({ code: "SQLITE_CONSTRAINT_FOREIGNKEY" }));
  db.close();
});

test("a database of version 21 loses each answer of the user on the board with its table, keeps each PR, and migration 27 gives an empty table of the answers in the tab", () => {
  const path = join(scratchFolder("lander-db-"), "lander.db");
  const first = connectDatabase(path);
  first.exec("PRAGMA foreign_keys = ON");
  first.exec(schema.slice(0, schema.indexOf("PRAGMA user_version = 21;\n") + "PRAGMA user_version = 21;\n".length));
  first.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO agent (id, repo_id, harness) VALUES (1, 1, 'flywheel');
    INSERT INTO work (id, agent_id, request) VALUES (1, 1, 'acme/data#7 Fix the race');
    INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state) VALUES
      (1, 'acme/data', 7, 'change', 1, 1, 'h1', 1, 'open'),
      (2, 'acme/data', 8, 'change', 1, 2, 'h2', 2, 'open');
    INSERT INTO merge_answer (pull_request_id, answer, said_at) VALUES (1, 'yes', 5), (2, 'no', 6);
  `);
  first.close();
  const db = openDatabase(path);
  expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 32 });
  expect(db.query("SELECT name FROM pragma_table_list WHERE name = 'merge_yes'").all()).toEqual([]);
  expect(db.query("SELECT count(*) AS n FROM merge_answer").get()).toEqual({ n: 0 });
  expect(db.query("SELECT id, number FROM pull_request ORDER BY id").all()).toEqual([{ id: 1, number: 7 }, { id: 2, number: 8 }]);
  expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
  db.close();
});

test("a database of version 22 loses the start column of its agents, keeps each agent with its work and the labels of each Issue, and an auto agent with a tab and no session stays an agent that the board lists", async () => {
  const path = join(scratchFolder("lander-db-"), "lander.db");
  const first = connectDatabase(path);
  first.exec("PRAGMA foreign_keys = ON");
  first.exec(schema.slice(0, schema.indexOf("PRAGMA user_version = 22;\n") + "PRAGMA user_version = 22;\n".length));
  first.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state, labels) VALUES
      (1, 1, 'github', 'acme/data', 'i14', '#14', 'Export', '', 'https://github.com/acme/data/issues/14', 'open', '["bug"]'),
      (2, 1, 'github', 'acme/data', 'i15', '#15', 'Import', '', 'https://github.com/acme/data/issues/15', 'open', '["lander","config"]'),
      (3, 1, 'github', 'acme/data', 'i16', '#16', 'Sync', '', 'https://github.com/acme/data/issues/16', 'open', '["lander"]');
    INSERT INTO agent (id, repo_id, harness, start, session, block, folder, started_at, branch, tab_name) VALUES
      (1, 1, 'flywheel', 'manual', 's1', 'block:1', '/tmp/data-14', 5, 'lander/14', '#14 Export'),
      (2, 1, 'flywheel', 'auto', 's2', 'block:2', '/tmp/data-15', 6, 'lander/15', '#15 Import'),
      (3, 1, 'flywheel', 'auto', NULL, 'block:3', '/tmp/data-16', 7, 'lander/16', '#16 Sync');
    INSERT INTO work (id, agent_id, issue_id, request) VALUES (1, 1, 1, NULL), (2, 2, 2, NULL), (3, 3, 3, NULL);
  `);
  const columns = "id, repo_id, harness, session, block, folder, started_at, branch, tab_name";
  const kept = (on: typeof first) => ({
    agents: on.query(`SELECT ${columns} FROM agent ORDER BY id`).all(),
    work: on.query("SELECT * FROM work ORDER BY id").all(),
    labels: on.query("SELECT id, labels FROM issue ORDER BY id").all(),
  });
  const before = kept(first);
  first.close();
  const db = openDatabase(path);
  expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 32 });
  expect(db.query("SELECT name FROM pragma_table_info('agent') WHERE name = 'start'").all()).toEqual([]);
  expect(kept(db)).toEqual(before);
  expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
  const repo = join(scratchFolder("lander-config-"), "data");
  await Bun.write(join(repo, ".lander.toml"), "rungs = []\n");
  const config = await checkConfig(join(repo, "..", "config.toml"), `[[repos]]\npath = "${repo}"\n`);
  expect(readAgents(db, config).map(({ id, session, block }) => ({ id, session, block }))).toEqual([
    { id: 1, session: "s1", block: "block:1" },
    { id: 2, session: "s2", block: "block:2" },
    { id: 3, session: null, block: "block:3" },
  ]);
  db.close();
});

test("a database of version 23 keeps each agent with its work, and gets an empty agent_end table", () => {
  const path = join(scratchFolder("lander-db-"), "lander.db");
  const first = connectDatabase(path);
  first.exec("PRAGMA foreign_keys = ON");
  first.exec(schema.slice(0, schema.indexOf("PRAGMA user_version = 23;\n") + "PRAGMA user_version = 23;\n".length));
  first.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES
      (1, 1, 'github', 'acme/data', 'i14', '#14', 'Export', '', 'https://github.com/acme/data/issues/14', 'closed');
    INSERT INTO agent (id, repo_id, harness, session, block, folder, started_at, branch, tab_name) VALUES (1, 1, 'flywheel', 's1', 'block:1', '/tmp/data-14', 5, 'lander/14', '#14 Export');
    INSERT INTO work (id, agent_id, issue_id, request) VALUES (1, 1, 1, NULL);
  `);
  const kept = (on: typeof first) => ({ agents: on.query("SELECT * FROM agent ORDER BY id").all(), work: on.query("SELECT * FROM work ORDER BY id").all() });
  const before = kept(first);
  first.close();
  const db = openDatabase(path);
  expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 32 });
  expect(kept(db)).toEqual(before);
  expect(db.query("SELECT * FROM agent_end").all()).toEqual([]);
  expect(db.query<{ table: string }, []>("SELECT \"table\" FROM pragma_foreign_key_list('agent_end') ORDER BY \"table\"").all().map(({ table }) => table)).toEqual(["agent", "issue"]);
  expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
  db.close();
});

test("a database of version 24 keeps each agent with its work, and gets empty issue_claim and takeover_claim tables, so no start holds a claim", () => {
  const path = join(scratchFolder("lander-db-"), "lander.db");
  const first = connectDatabase(path);
  first.exec("PRAGMA foreign_keys = ON");
  first.exec(schema.slice(0, schema.indexOf("PRAGMA user_version = 24;\n") + "PRAGMA user_version = 24;\n".length));
  first.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES
      (1, 1, 'github', 'acme/data', 'i14', '#14', 'Export', '', 'https://github.com/acme/data/issues/14', 'open');
    INSERT INTO agent (id, repo_id, harness, session, block, folder, started_at, branch, tab_name) VALUES (1, 1, 'flywheel', 's1', 'block:1', '/tmp/data-14', 5, 'lander/14', '#14 Export');
    INSERT INTO work (id, agent_id, issue_id, request) VALUES (1, 1, 1, NULL);
  `);
  const kept = (on: typeof first) => ({ agents: on.query("SELECT * FROM agent ORDER BY id").all(), work: on.query("SELECT * FROM work ORDER BY id").all() });
  const before = kept(first);
  first.close();
  const db = openDatabase(path);
  expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 32 });
  expect(kept(db)).toEqual(before);
  expect([db.query("SELECT * FROM issue_claim").all(), db.query("SELECT * FROM takeover_claim").all()]).toEqual([[], []]);
  expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
  db.close();
});

test("a database of version 25 ends each agent whose work was in a final stage already, keeps its rows, and gives it no done fact and no resume, and each other agent runs on", async () => {
  const path = join(scratchFolder("lander-db-"), "lander.db");
  const first = connectDatabase(path);
  first.exec("PRAGMA foreign_keys = ON");
  first.exec(schema.slice(0, schema.indexOf("PRAGMA user_version = 25;\n") + "PRAGMA user_version = 25;\n".length));
  // The Repo data has no rungs, and the Repo web has the rung dev.
  first.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data'), (2, 'web');
    INSERT INTO rung (id, repo_id, name) VALUES (1, 2, 'dev');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES
      (1, 1, 'github', 'acme/data', 'i1', '#1', 'Merged', '', 'https://github.com/acme/data/issues/1', 'closed'),
      (2, 1, 'github', 'acme/data', 'i2', '#2', 'In review', '', 'https://github.com/acme/data/issues/2', 'open'),
      (3, 2, 'github', 'acme/web', 'i3', '#3', 'Landed', '', 'https://github.com/acme/web/issues/3', 'closed'),
      (4, 2, 'github', 'acme/web', 'i4', '#4', 'QA failed', '', 'https://github.com/acme/web/issues/4', 'open'),
      (5, 1, 'github', 'acme/data', 'i5', '#5', 'Fix PR', '', 'https://github.com/acme/data/issues/5', 'open');
    INSERT INTO agent (id, repo_id, harness, session, block, folder, started_at, branch, tab_name) VALUES
      (1, 1, 'flywheel', 's1', 'block:1', '/tmp/data-1', 5, 'lander/1', '#1 Merged'),
      (2, 1, 'flywheel', 's2', 'block:2', '/tmp/data-2', 5, 'lander/2', '#2 In review'),
      (3, 1, 'flywheel', 's3', 'block:3', '/tmp/data-r', 5, 'lander/r', NULL),
      (4, 2, 'flywheel', 's4', 'block:4', '/tmp/web-3', 5, 'lander/3', '#3 Landed'),
      (5, 2, 'flywheel', 's5', 'block:5', '/tmp/web-4', 5, 'lander/4', '#4 QA failed'),
      (6, 1, 'flywheel', 's6', 'block:6', '/tmp/data-5', 5, 'lander/5', '#5 Fix PR');
    INSERT INTO work (id, agent_id, issue_id, request) VALUES (1, 1, 1, NULL), (2, 2, 2, NULL), (3, 3, NULL, 'Fix the typo'), (4, 4, 3, NULL), (5, 5, 4, NULL), (6, 6, 5, NULL);
    INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state, merge_sha) VALUES
      (1, 'acme/data', 11, 'change', 1, 10, 'h1', 10, 'merged', 'm1'),
      (2, 'acme/data', 12, 'change', 2, 10, 'h2', 10, 'open', NULL),
      (3, 'acme/data', 13, 'change', 3, 10, 'h3', 10, 'merged', 'm3'),
      (4, 'acme/web', 14, 'change', 4, 10, 'h4', 10, 'merged', 'm4'),
      (5, 'acme/web', 15, 'change', 5, 10, 'h5', 10, 'merged', 'm5'),
      (6, 'acme/data', 16, 'change', 6, 10, 'h6', 10, 'merged', 'm6'),
      (7, 'acme/data', 17, 'fix', 6, 20, 'h7', 20, 'open', NULL);
    INSERT INTO deployment (rung_id, commit_sha) VALUES (1, 'm4'), (1, 'm5');
    INSERT INTO qa_run (work_id, rung_id, commit_sha, result, reported_at) VALUES (4, 1, 'm4', 'pass', 30), (5, 1, 'm5', 'fail', 30);
  `);
  const kept = (on: typeof first) => ({ agents: on.query("SELECT * FROM agent ORDER BY id").all(), work: on.query("SELECT * FROM work ORDER BY id").all(), pullRequests: on.query("SELECT id, github_repo, number, role, work_id, rung_id, opened_at, head_sha, head_committed_at, state, merge_sha FROM pull_request ORDER BY id").all() });
  const before = kept(first);
  first.close();
  const db = openDatabase(path);
  expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 32 });
  expect(kept(db)).toEqual(before);
  expect(db.query("SELECT agent_id, issue_id, reason, report, cleaned_at FROM agent_end ORDER BY agent_id").all()).toEqual([
    { agent_id: 1, issue_id: null, reason: "upgrade", report: null, cleaned_at: null },
    { agent_id: 3, issue_id: null, reason: "upgrade", report: null, cleaned_at: null },
    { agent_id: 4, issue_id: null, reason: "upgrade", report: null, cleaned_at: null },
  ]);
  expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
  const folder = scratchFolder("lander-config-");
  for (const name of ["data", "web"]) await Bun.write(join(folder, name, ".lander.toml"), "rungs = []\n");
  const config = await checkConfig(join(folder, "config.toml"), `[[repos]]\npath = "${join(folder, "data")}"\n[[repos]]\npath = "${join(folder, "web")}"\n`);
  // Telemetry delivers to and resumes only the agents that run, and cleans up each agent that ended.
  expect(readAgents(db, config).map(({ id }) => id)).toEqual([2, 5, 6]);
  expect(endingAgents(db).map(({ id }) => id)).toEqual([1, 3, 4]);
  recordDoneFacts(db, () => 40);
  expect(db.query("SELECT count(*) AS facts FROM signal").get()).toEqual({ facts: 0 });
  db.close();
});

test("a database of version 27 keeps its QA reports, each with no QA check, so a passing report passes its rung as before", () => {
  const path = join(scratchFolder("lander-db-"), "lander.db");
  const first = connectDatabase(path);
  first.exec(schema.slice(0, schema.indexOf("PRAGMA user_version = 27;\n") + "PRAGMA user_version = 27;\n".length));
  first.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'lander');
    INSERT INTO agent (id, repo_id, harness) VALUES (1, 1, 'fake');
    INSERT INTO work (id, agent_id, request) VALUES (1, 1, 'Fix the typo in the README');
    INSERT INTO rung (id, repo_id, name) VALUES (1, 1, 'dev');
    INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state, merge_sha) VALUES (1, 'GClunies/lander', 12, 'change', 1, 1, 'h1', 1, 'merged', 'm1');
    INSERT INTO deployment (rung_id, commit_sha) VALUES (1, 'm1');
    INSERT INTO qa_run (id, work_id, rung_id, commit_sha, result, reported_at) VALUES (1, 1, 1, 'm1', 'pass', 30);
  `);
  first.close();
  const db = openDatabase(path);
  expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 32 });
  expect(db.query("SELECT id, result, qa_check FROM qa_run").all()).toEqual([{ id: 1, result: "pass", qa_check: null }]);
  expect(db.query("SELECT count(*) AS runs FROM qa_check_run").get()).toEqual({ runs: 0 });
  expect(stage(readWorkRows(db, 1))).toEqual({ kind: "landed", reason: "QA passed on dev" });
  db.close();
});

test("a database of version 28 keeps each PR, with no base branch and no verdict of GitHub until its next read, so its stage stays", () => {
  const path = join(scratchFolder("lander-db-"), "lander.db");
  const first = connectDatabase(path);
  first.exec(schema.slice(0, schema.indexOf("PRAGMA user_version = 28;\n") + "PRAGMA user_version = 28;\n".length));
  first.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO agent (id, repo_id, harness) VALUES (1, 1, 'flywheel');
    INSERT INTO work (id, agent_id, request) VALUES (1, 1, 'Fix the race');
    INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state) VALUES (1, 'acme/data', 7, 'change', 1, 1, 'h1', 1, 'open');
  `);
  first.close();
  const db = openDatabase(path);
  expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 32 });
  expect(db.query("SELECT id, number, base_branch, merge_verdict, merge_verdict_sha FROM pull_request").all()).toEqual([{ id: 1, number: 7, base_branch: null, merge_verdict: null, merge_verdict_sha: null }]);
  expect(stage(readWorkRows(db, 1))).toEqual({ kind: "mergeable", pull_request_id: 1, reason: "waiting for a review" });
  expect(() => db.run("UPDATE pull_request SET merge_verdict = 'conflict', merge_verdict_sha = 'h1'")).toThrow(expect.objectContaining({ code: "SQLITE_CONSTRAINT_CHECK" }));
  db.close();
});

test("a database of version 29 gives each end record with no agent an agent with no tab, one for each end of an agent, and keeps each agent and each end", async () => {
  const path = join(scratchFolder("lander-db-"), "lander.db");
  const first = connectDatabase(path);
  first.exec("PRAGMA foreign_keys = ON");
  first.exec(schema.slice(0, schema.indexOf("PRAGMA user_version = 29;\n") + "PRAGMA user_version = 29;\n".length));
  first.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data'), (2, 'web');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES
      (1, 1, 'github', 'acme/data', 'i1', '#1', 'Export', '', 'https://github.com/acme/data/issues/1', 'open'),
      (2, 1, 'github', 'acme/data', 'i2', '#2', 'Import', '', 'https://github.com/acme/data/issues/2', 'open'),
      (3, 2, 'github', 'acme/web', 'i3', '#3', 'Login', '', 'https://github.com/acme/web/issues/3', 'closed'),
      (4, 1, 'github', 'acme/data', 'i4', '#4', 'Sync', '', 'https://github.com/acme/data/issues/4', 'open');
    INSERT INTO agent (id, repo_id, harness, session, block, folder, started_at, branch, tab_name) VALUES
      (1, 1, 'flywheel', 's1', 'block:1', '/tmp/data-4', 400, 'lander/4', '#4 Sync'),
      (2, 1, 'claude', 's2', 'block:2', '/tmp/data-r', 400, 'lander/r', NULL);
    INSERT INTO work (id, agent_id, issue_id, request) VALUES (1, 1, 4, NULL), (2, 2, NULL, 'Fix the typo');
    INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state, merge_sha) VALUES
      (1, 'acme/data', 12, 'change', 2, 410, 'h1', 410, 'merged', 'm1');
    -- An agent of a Project with #1 and #2, ended by hand; an agent of #2 with the same start and a later end; an agent of #3 of
    -- another harness that telemetry ended; an agent from before migration 4 with no start; and the done end of agent 2.
    INSERT INTO agent_end (id, agent_id, issue_id, repo_id, harness, started_at, ended_at, reason, report, cleaned_at) VALUES
      (1, NULL, 1, 1, 'flywheel', 100, 200, 'by_hand', NULL, NULL),
      (2, NULL, 2, 1, 'flywheel', 100, 200, 'by_hand', NULL, NULL),
      (3, NULL, 3, 2, 'claude', 150, 180, 'closed', NULL, NULL),
      (4, NULL, 3, 2, 'flywheel', NULL, 50, 'deleted', NULL, NULL),
      (5, NULL, 2, 1, 'flywheel', 100, 300, 'by_hand', NULL, NULL),
      (6, 2, NULL, NULL, NULL, NULL, 450, 'done', 'Done', 460);
  `);
  const running = (on: typeof first) => ({ agents: on.query("SELECT * FROM agent WHERE id <= 2 ORDER BY id").all(), work: on.query("SELECT * FROM work ORDER BY id").all() });
  const before = running(first);
  first.close();
  const db = openDatabase(path);
  expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 32 });
  expect(running(db)).toEqual(before);
  // The new agents get the IDs after the newest agent, in the order of their ends.
  expect(db.query("SELECT * FROM agent WHERE id > 2 ORDER BY id").all()).toEqual([
    { id: 3, repo_id: 2, harness: "flywheel", session: null, block: null, folder: null, started_at: null, branch: null, tab_name: null },
    { id: 4, repo_id: 2, harness: "claude", session: null, block: null, folder: null, started_at: 150, branch: null, tab_name: null },
    { id: 5, repo_id: 1, harness: "flywheel", session: null, block: null, folder: null, started_at: 100, branch: null, tab_name: null },
    { id: 6, repo_id: 1, harness: "flywheel", session: null, block: null, folder: null, started_at: 100, branch: null, tab_name: null },
  ]);
  expect(db.query("SELECT * FROM agent_end ORDER BY id").all()).toEqual([
    { id: 1, agent_id: 5, issue_id: 1, ended_at: 200, reason: "by_hand", report: null, cleaned_at: null, done_at: null },
    { id: 2, agent_id: 5, issue_id: 2, ended_at: 200, reason: "by_hand", report: null, cleaned_at: null, done_at: null },
    { id: 3, agent_id: 4, issue_id: 3, ended_at: 180, reason: "closed", report: null, cleaned_at: null, done_at: null },
    { id: 4, agent_id: 3, issue_id: 3, ended_at: 50, reason: "deleted", report: null, cleaned_at: null, done_at: null },
    { id: 5, agent_id: 6, issue_id: 2, ended_at: 300, reason: "by_hand", report: null, cleaned_at: null, done_at: null },
    { id: 6, agent_id: 2, issue_id: null, ended_at: 450, reason: "done", report: "Done", cleaned_at: 460, done_at: null },
  ]);
  expect(db.query("SELECT id, merged_at FROM pull_request").all()).toEqual([{ id: 1, merged_at: null }]);
  expect([db.query("SELECT * FROM agent_state").all(), db.query("SELECT * FROM agent_resume").all(), db.query("PRAGMA foreign_key_check").all()]).toEqual([[], [], []]);
  expect(() => db.run("INSERT INTO agent_end (agent_id, ended_at, reason) VALUES (2, 470, 'upgrade')")).toThrow(expect.objectContaining({ code: "SQLITE_CONSTRAINT_UNIQUE" }));
  const repo = join(scratchFolder("lander-config-"), "data");
  await Bun.write(join(repo, ".lander.toml"), "rungs = []\n");
  const config = await checkConfig(join(repo, "..", "config.toml"), `[[repos]]\npath = "${repo}"\n`);
  // Only agent 1 runs, and no agent that ended waits for its cleanup.
  expect([readAgents(db, config).map(({ id }) => id), endingAgents(db)]).toEqual([[1], []]);
  db.close();
});

test("a database of version 30 keeps each write with its ID, the draft of a write, and each option with its ID, and then takes a move of a Linear Issue and the teams to pick", () => {
  const path = join(scratchFolder("lander-db-"), "lander.db");
  const first = connectDatabase(path);
  first.exec("PRAGMA foreign_keys = ON");
  first.exec(schema.slice(0, schema.indexOf("PRAGMA user_version = 30;\n") + "PRAGMA user_version = 30;\n".length));
  first.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES
      (1, 1, 'linear', 'PD', 'l1', 'PD-1', 'Export', '', 'https://linear.app/acme/issue/PD-1', 'open');
    INSERT INTO write (id, source_id, issue_id, field, kind, base, value, made_at) VALUES
      (4, 'edit:a', 1, 'title', 'set', '"Export"', '"Export all"', 10),
      (7, 'edit:b', 1, 'priority', 'set', '0', '2', 11);
    INSERT INTO draft (id, issue_id, field, base, text, write_id, changed_at) VALUES (1, 1, 'title', 'Export', 'Export all', 4, 10);
    INSERT INTO option (id, tracker, source, kind, parent, source_id, name) VALUES
      (3, 'github', 'acme/data', 'label', NULL, 'l1', 'bug'), (5, 'github', 'acme/data', 'status', 'p1', 's1', 'Todo');
  `);
  const kept = (on: typeof first) => [on.query("SELECT * FROM write ORDER BY id").all(), on.query("SELECT * FROM draft").all(), on.query("SELECT * FROM option ORDER BY id").all()];
  const before = kept(first);
  first.close();
  const db = openDatabase(path);
  expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 32 });
  expect(kept(db)).toEqual(before);
  expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
  db.run("INSERT INTO write (source_id, issue_id, field, kind, base, value, made_at) VALUES ('edit:c', 1, 'team', 'set', '\"PD\"', '\"INTD\"', 12)");
  db.run("INSERT INTO option (tracker, source, kind, parent, source_id, name) VALUES ('linear', 'INTD', 'team', NULL, 't2', 'Internal Data')");
  // A move sets one team key to another, and a team is a Linear option with no parent.
  expect(() => db.run("INSERT INTO write (source_id, issue_id, field, kind, base, value, made_at) VALUES ('edit:d', 1, 'team', 'set', '\"PD\"', '{\"id\":\"t2\"}', 13)")).toThrow(expect.objectContaining({ code: "SQLITE_CONSTRAINT_CHECK" }));
  expect(() => db.run("INSERT INTO option (tracker, source, kind, parent, source_id, name) VALUES ('github', 'acme/data', 'team', NULL, 't3', 'Data')")).toThrow(expect.objectContaining({ code: "SQLITE_CONSTRAINT_CHECK" }));
  expect(() => db.run("INSERT INTO option (tracker, source, kind, parent, source_id, name) VALUES ('linear', 'intd', 'team', NULL, 't2', 'Internal Data')")).toThrow(expect.objectContaining({ code: "SQLITE_CONSTRAINT_UNIQUE" }));
  db.close();
});

test("a database of version 31 keeps each write, each GitHub option, and each Linear team with its ID, drops the other options of each Linear team until telemetry reads its estimate scale, its Issues get no estimate, and then it takes an estimate, a write of it, and the estimate scale of a Linear team", () => {
  const path = join(scratchFolder("lander-db-"), "lander.db");
  const first = connectDatabase(path);
  first.exec("PRAGMA foreign_keys = ON");
  first.exec(schema.slice(0, schema.indexOf("PRAGMA user_version = 31;\n") + "PRAGMA user_version = 31;\n".length));
  first.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES
      (1, 1, 'linear', 'PD', 'l1', 'PD-1', 'Export', '', 'https://linear.app/acme/issue/PD-1', 'open'),
      (2, 1, 'github', 'acme/data', 'g1', '#1', 'Import', '', 'https://github.com/acme/data/issues/1', 'open');
    INSERT INTO write (id, source_id, issue_id, field, kind, base, value, made_at) VALUES
      (4, 'edit:a', 1, 'title', 'set', '"Export"', '"Export all"', 10),
      (7, 'edit:b', 1, 'team', 'set', '"PD"', '"INTD"', 11);
    INSERT INTO draft (id, issue_id, field, base, text, write_id, changed_at) VALUES (1, 1, 'title', 'Export', 'Export all', 4, 10);
    INSERT INTO option (id, tracker, source, kind, parent, source_id, name) VALUES
      (2, 'github', 'acme/data', 'label', NULL, 'l1', 'bug'), (3, 'linear', 'PD', 'label', NULL, 'll1', 'bug'), (5, 'linear', 'INTD', 'team', NULL, 't2', 'Internal Data');
  `);
  const kept = (on: typeof first) => [on.query("SELECT * FROM write ORDER BY id").all(), on.query("SELECT * FROM draft").all(), on.query("SELECT * FROM option WHERE id <> 3 ORDER BY id").all()];
  const before = kept(first);
  first.close();
  const db = openDatabase(path);
  expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 32 });
  expect(kept(db)).toEqual(before);
  // A Linear team with options and no estimate rows has estimates off, so a team whose scale telemetry has not read has no options.
  expect(db.query("SELECT id FROM option ORDER BY id").all()).toEqual([{ id: 2 }, { id: 5 }]);
  expect(db.query("SELECT id, estimate FROM issue ORDER BY id").all()).toEqual([{ id: 1, estimate: null }, { id: 2, estimate: null }]);
  expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
  const refused = expect.objectContaining({ code: "SQLITE_CONSTRAINT_CHECK" });
  db.run("UPDATE issue SET estimate = 3 WHERE id = 1");
  db.run("INSERT INTO write (source_id, issue_id, field, kind, base, value, made_at) VALUES ('edit:c', 1, 'estimate', 'set', '{\"id\":\"3\",\"name\":\"M\"}', 'null', 12)");
  db.run("INSERT INTO option (tracker, source, kind, parent, source_id, name) VALUES ('linear', 'PD', 'estimate', NULL, '3', 'M')");
  // A GitHub Issue has no estimate, an estimate write sets a value of the scale or none, and an estimate is an option of a Linear team.
  expect(() => db.run("UPDATE issue SET estimate = 3 WHERE id = 2")).toThrow(refused);
  expect(() => db.run("INSERT INTO write (source_id, issue_id, field, kind, base, value, made_at) VALUES ('edit:d', 1, 'estimate', 'set', '{\"id\":\"3\",\"name\":\"M\"}', '5', 13)")).toThrow(refused);
  expect(() => db.run("INSERT INTO write (source_id, issue_id, field, kind, base, value, made_at) VALUES ('edit:e', 1, 'estimate', 'add', 'null', '{\"id\":\"5\",\"name\":\"L\"}', 13)")).toThrow(refused);
  expect(() => db.run("INSERT INTO option (tracker, source, kind, parent, source_id, name) VALUES ('github', 'acme/data', 'estimate', NULL, '3', '3')")).toThrow(refused);
  db.close();
});
