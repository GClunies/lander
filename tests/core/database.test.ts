import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { connectDatabase, openDatabase, openUserDatabase, watchDatabase } from "../../src/core/database.ts";
import schema from "../../src/core/schema.sql" with { type: "text" };
import { recordSignal } from "../../src/core/signal.ts";
import { scratchFolder } from "../scratch.ts";
import { holdLock } from "../lock.ts";

const brief = [
  "repo",
  "rung",
  "project",
  "issue",
  "blocked_by",
  "agent",
  "work",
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

test("the migrations create the tables of the Brief, the promotion link, the GitHub facts of commits, the plan of a plan agent, the tables of the review queue, and the tables of the sync with the Trackers, each one STRICT", () => {
  const found = tables(openDatabase(":memory:"));
  expect(found.map((t) => t.name).toSorted()).toEqual([...brief, "promotion_work", "workflow_run", "github_deployment", "plan", "required_check", "merge_answer", "review_candidate", "review_skip", "review_agent", "promote_yes", "review_claim", "issue_project", "option", "write"].toSorted());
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
  const path = join(scratchFolder("lander-db-"), "lander.db");
  const first = openDatabase(path);
  first.run("INSERT INTO repo (name) VALUES ('lander')");
  first.close();
  const second = openDatabase(path);
  expect(second.query("SELECT name FROM repo").all()).toEqual([{ name: "lander" }]);
  expect(second.query("PRAGMA user_version").get()).toEqual({ user_version: 18 });
  second.close();
});

test("a database of version 1 gets the new tables and keeps its rows", () => {
  const path = join(scratchFolder("lander-db-"), "lander.db");
  const first = connectDatabase(path);
  first.exec(schema.slice(0, schema.indexOf("PRAGMA user_version = 1;\n") + "PRAGMA user_version = 1;\n".length));
  first.run("INSERT INTO repo (name) VALUES ('lander')");
  first.close();
  const db = openDatabase(path);
  expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 18 });
  expect(db.query("SELECT name FROM repo").all()).toEqual([{ name: "lander" }]);
  expect(tables(db).map((t) => t.name)).toContain("workflow_run");
  db.close();
});

test("a database of version 2 keeps its rows, its agents started manual, and its Issues have no labels", () => {
  const path = join(scratchFolder("lander-db-"), "lander.db");
  const first = connectDatabase(path);
  first.exec(schema.slice(0, schema.indexOf("PRAGMA user_version = 2;\n") + "PRAGMA user_version = 2;\n".length));
  first.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'lander');
    INSERT INTO issue (id, repo_id, tracker, source_id, key, title, body, url, state) VALUES (1, 1, 'github', 'i1', '#33', 'Configuration 2', '', 'https://github.com/GClunies/lander/issues/33', 'open');
    INSERT INTO mission (id, repo_id, harness) VALUES (1, 1, 'fake');
  `);
  first.close();
  const db = openDatabase(path);
  expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 18 });
  expect(db.query("SELECT id, harness, start FROM agent").all()).toEqual([{ id: 1, harness: "fake", start: "manual" }]);
  expect(db.query("SELECT key, labels FROM issue").all()).toEqual([{ key: "#33", labels: "[]" }]);
  db.close();
});

test("an agent row records manual or auto, and an issue row holds its labels as a JSON array", () => {
  const db = openDatabase(":memory:");
  db.exec("INSERT INTO repo (id, name) VALUES (1, 'lander')");
  db.run("INSERT INTO agent (repo_id, harness, start) VALUES (1, 'fake', 'auto')");
  db.run(
    "INSERT INTO issue (repo_id, tracker, source, source_id, key, title, body, url, state, labels) VALUES (1, 'github', 'acme/data', 'i1', '#33', 't', '', 'u', 'open', ?)",
    [JSON.stringify(["lander", "config"])],
  );
  expect(db.query("SELECT start FROM agent").all()).toEqual([{ start: "auto" }]);
  expect(db.query("SELECT value FROM issue, json_each(issue.labels)").all()).toEqual([{ value: "lander" }, { value: "config" }]);
  const refused = expect.objectContaining({ code: "SQLITE_CONSTRAINT_CHECK" });
  expect(() => db.run("INSERT INTO agent (repo_id, harness, start) VALUES (1, 'fake', 'label')")).toThrow(refused);
  expect(() => db.run("INSERT INTO issue (repo_id, tracker, source, source_id, key, title, body, url, state, labels) VALUES (1, 'github', 'acme/data', 'i2', '#34', 't', '', 'u', 'open', 'lander')")).toThrow(refused);
  expect(() => db.run("INSERT INTO issue (repo_id, tracker, source, source_id, key, title, body, url, state, labels) VALUES (1, 'github', 'acme/data', 'i3', '#35', 't', '', 'u', 'open', '{}')")).toThrow(refused);
});

test("an agent row has its tab, its folder, and its start time, or none of them, and a session only with a tab", () => {
  const db = openDatabase(":memory:");
  db.exec("INSERT INTO repo (id, name) VALUES (1, 'lander')");
  db.run("INSERT INTO agent (repo_id, harness, session, block, folder, started_at) VALUES (1, 'flywheel', 's1', 'block:1', '/tmp/lander-14', 5)");
  db.run("INSERT INTO agent (repo_id, harness, block, folder, started_at) VALUES (1, 'openai', 'block:2', '/tmp/lander-15', 6)");
  db.run("INSERT INTO agent (repo_id, harness) VALUES (1, 'flywheel')");
  expect(db.query("SELECT session, block, folder, started_at FROM agent ORDER BY id").all()).toEqual([
    { session: "s1", block: "block:1", folder: "/tmp/lander-14", started_at: 5 },
    { session: null, block: "block:2", folder: "/tmp/lander-15", started_at: 6 },
    { session: null, block: null, folder: null, started_at: null },
  ]);
  const refused = expect.objectContaining({ code: "SQLITE_CONSTRAINT_CHECK" });
  expect(() => db.run("INSERT INTO agent (repo_id, harness, session, block) VALUES (1, 'flywheel', 's2', 'block:3')")).toThrow(refused);
  expect(() => db.run("INSERT INTO agent (repo_id, harness, session) VALUES (1, 'flywheel', 's3')")).toThrow(refused);
});

test("a database of version 8 keeps its agents and the rows that name them, and the foreign keys hold after the rebuild of the table of agents", () => {
  const path = join(scratchFolder("lander-db-"), "lander.db");
  const first = connectDatabase(path);
  first.exec("PRAGMA foreign_keys = ON");
  first.exec(schema.slice(0, schema.indexOf("PRAGMA user_version = 8;\n") + "PRAGMA user_version = 8;\n".length));
  first.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'lander');
    INSERT INTO mission (id, repo_id, harness, start, session, block, folder, started_at) VALUES (1, 1, 'flywheel', 'auto', 's1', 'block:1', '/tmp/lander-14', 5);
    INSERT INTO payload (id, mission_id, request) VALUES (1, 1, 'Fix the typo');
    INSERT INTO signal (id, source_id, observed_at, fact, url) VALUES (1, 'comment:1', 6, 'alice commented', 'u');
    INSERT INTO delivery (signal_id, mission_id) VALUES (1, 1);
  `);
  first.close();
  const db = openDatabase(path);
  expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 18 });
  expect(db.query("SELECT id, harness, start, session, block, folder, started_at, branch FROM agent").all()).toEqual([
    { id: 1, harness: "flywheel", start: "auto", session: "s1", block: "block:1", folder: "/tmp/lander-14", started_at: 5, branch: null },
  ]);
  expect(db.query("SELECT agent.id FROM work JOIN agent ON agent.id = work.agent_id").all()).toEqual([{ id: 1 }]);
  expect(db.query("SELECT agent_id FROM delivery").all()).toEqual([{ agent_id: 1 }]);
  expect(() => db.run("INSERT INTO work (agent_id, request) VALUES (99, 'Fix the README')")).toThrow(expect.objectContaining({ code: "SQLITE_CONSTRAINT_FOREIGNKEY" }));
  db.close();
});

test("a database of version 10 keeps its skips, its reviews are reviews of the queue, and its review_candidate table is new and empty until the next poll", () => {
  const path = join(scratchFolder("lander-db-"), "lander.db");
  const first = connectDatabase(path);
  first.exec(schema.slice(0, schema.indexOf("PRAGMA user_version = 10;\n") + "PRAGMA user_version = 10;\n".length));
  first.exec(`
    INSERT INTO review_candidate (github_repo, number, title, author, url, opened_at, requested, reviewed, teams, paths) VALUES ('acme/data', 12, 't', 'mona', 'u', 0, 1, 0, '[]', '[]');
    INSERT INTO review_skip (github_repo, number, skipped_at) VALUES ('acme/data', 12, 5);
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO mission (id, repo_id, harness, session, block, folder, started_at) VALUES (1, 1, 'flywheel', 's1', 'block:1', '/tmp/review', 4);
    INSERT INTO review_mission (mission_id, github_repo, number) VALUES (1, 'acme/data', 12);
  `);
  first.close();
  const db = openDatabase(path);
  expect(db.query("SELECT count(*) AS count FROM review_candidate").get()).toEqual({ count: 0 });
  expect(db.query("SELECT name FROM pragma_table_info('review_candidate') WHERE name IN ('mine', 'reviewed', 'reviewed_at') ORDER BY name").all()).toEqual([{ name: "mine" }, { name: "reviewed_at" }]);
  expect(db.query("SELECT github_repo, number, skipped_at FROM review_skip").all()).toEqual([{ github_repo: "acme/data", number: 12, skipped_at: 5 }]);
  expect(db.query("SELECT agent_id, by_hand FROM review_agent").all()).toEqual([{ agent_id: 1, by_hand: 0 }]);
  db.close();
});

test("a database of version 11 keeps its deliveries, and each one is finished, because telemetry wrote each row after the harness had the fact", () => {
  const path = join(scratchFolder("lander-db-"), "lander.db");
  const first = connectDatabase(path);
  first.exec(schema.slice(0, schema.indexOf("PRAGMA user_version = 11;\n") + "PRAGMA user_version = 11;\n".length));
  first.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO mission (id, repo_id, harness, session, block, folder, started_at) VALUES (1, 1, 'flywheel', 's1', 'block:1', '/tmp/lander-14', 5);
    INSERT INTO signal (id, source_id, observed_at, fact, url) VALUES (1, 'comment:1', 6, 'alice commented', 'u');
    INSERT INTO delivery (signal_id, mission_id) VALUES (1, 1);
  `);
  first.close();
  const db = openDatabase(path);
  expect(db.query("SELECT signal_id, agent_id, finished FROM delivery").all()).toEqual([{ signal_id: 1, agent_id: 1, finished: 1 }]);
  expect(() => db.run("UPDATE delivery SET finished = 2")).toThrow(expect.objectContaining({ code: "SQLITE_CONSTRAINT_CHECK" }));
  db.close();
});

test("a database of version 12 keeps its QA reports and their evidence, and each report from before the migration has the time of the migration", () => {
  const path = join(scratchFolder("lander-db-"), "lander.db");
  const first = connectDatabase(path);
  first.exec("PRAGMA foreign_keys = ON");
  first.exec(schema.slice(0, schema.indexOf("PRAGMA user_version = 12;\n") + "PRAGMA user_version = 12;\n".length));
  first.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO rung (id, repo_id, name) VALUES (1, 1, 'dev');
    INSERT INTO mission (id, repo_id, harness) VALUES (1, 1, 'flywheel');
    INSERT INTO payload (id, mission_id, request) VALUES (1, 1, 'Fix the typo');
    INSERT INTO qa_run (id, payload_id, rung_id, commit_sha, result) VALUES (1, 1, 1, 'm1', 'pass');
    INSERT INTO evidence (qa_run_id, command, output) VALUES (1, 'make qa', 'ok');
  `);
  first.close();
  const before = Date.now();
  const db = openDatabase(path);
  const [report] = db.query<{ id: number; result: string; reported_at: number }, []>("SELECT id, result, reported_at FROM qa_run").all();
  expect(report).toMatchObject({ id: 1, result: "pass" });
  expect(Math.abs((report?.reported_at ?? 0) - before)).toBeLessThan(2_000);
  expect(db.query("SELECT qa_run.commit_sha, evidence.command FROM evidence JOIN qa_run ON qa_run.id = evidence.qa_run_id").all()).toEqual([{ commit_sha: "m1", command: "make qa" }]);
  expect(() => db.run("INSERT INTO qa_run (work_id, rung_id, commit_sha, result) VALUES (1, 1, 'm2', 'pass')")).toThrow(expect.objectContaining({ code: "SQLITE_CONSTRAINT_NOTNULL" }));
  expect(() => db.run("INSERT INTO evidence (qa_run_id, command, output) VALUES (99, 'make qa', 'ok')")).toThrow(expect.objectContaining({ code: "SQLITE_CONSTRAINT_FOREIGNKEY" }));
  db.close();
});

test("a database of version 13 keeps each row of its renamed tables and columns, its foreign keys hold, and its schema names agents and work", () => {
  const path = join(scratchFolder("lander-db-"), "lander.db");
  const first = connectDatabase(path);
  first.exec("PRAGMA foreign_keys = ON");
  first.exec(schema.slice(0, schema.indexOf("PRAGMA user_version = 13;\n") + "PRAGMA user_version = 13;\n".length));
  first.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO rung (id, repo_id, name) VALUES (1, 1, 'dev');
    INSERT INTO issue (id, repo_id, tracker, source_id, key, title, body, url, state) VALUES (1, 1, 'github', 'i1', '#14', 't', '', 'u', 'open');
    INSERT INTO mission (id, repo_id, harness, session, block, folder, started_at) VALUES (1, 1, 'flywheel', 's1', 'block:1', '/tmp/lander-14', 5), (2, 1, 'flywheel', NULL, NULL, NULL, NULL), (3, 1, 'claude', NULL, NULL, NULL, NULL);
    INSERT INTO payload (id, mission_id, issue_id, request) VALUES (1, 1, 1, NULL), (2, 1, NULL, 'Fix the typo');
    INSERT INTO pull_request (id, github_repo, number, role, payload_id, rung_id, opened_at, head_sha, head_committed_at, state, merge_sha) VALUES
      (1, 'acme/data', 7, 'change', 1, NULL, 1, 'h1', 1, 'merged', 'm1'), (2, 'acme/data', 8, 'promotion', NULL, 1, 2, 'h2', 2, 'open', NULL);
    INSERT INTO promotion_payload (pull_request_id, payload_id) VALUES (2, 1);
    INSERT INTO qa_run (id, payload_id, rung_id, commit_sha, result, reported_at) VALUES (1, 1, 1, 'm1', 'pass', 9);
    INSERT INTO comment (id, source_id, pull_request_id, mission_id, author, author_kind, body, posted_at) VALUES (1, 'c1', 1, 1, 'lander', 'person', 'Done.', 6);
    INSERT INTO signal (id, source_id, observed_at, fact, url) VALUES (1, 'comment:1', 6, 'alice commented', 'u');
    INSERT INTO delivery (signal_id, mission_id, finished) VALUES (1, 1, 1);
    INSERT INTO plan (mission_id, issue_id) VALUES (2, 1);
    INSERT INTO review_mission (mission_id, github_repo, number, by_hand) VALUES (3, 'acme/data', 12, 1);
  `);
  first.close();
  const db = openDatabase(path);
  expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 18 });
  expect(db.query("SELECT id, harness, session FROM agent ORDER BY id").all()).toEqual([
    { id: 1, harness: "flywheel", session: "s1" },
    { id: 2, harness: "flywheel", session: null },
    { id: 3, harness: "claude", session: null },
  ]);
  expect(db.query("SELECT id, agent_id, issue_id, request FROM work ORDER BY id").all()).toEqual([
    { id: 1, agent_id: 1, issue_id: 1, request: null },
    { id: 2, agent_id: 1, issue_id: null, request: "Fix the typo" },
  ]);
  expect(db.query("SELECT id, work_id FROM pull_request ORDER BY id").all()).toEqual([
    { id: 1, work_id: 1 },
    { id: 2, work_id: null },
  ]);
  expect(db.query("SELECT pull_request_id, work_id FROM promotion_work").all()).toEqual([{ pull_request_id: 2, work_id: 1 }]);
  expect(db.query("SELECT id, work_id, result FROM qa_run").all()).toEqual([{ id: 1, work_id: 1, result: "pass" }]);
  expect(db.query("SELECT id, agent_id FROM comment").all()).toEqual([{ id: 1, agent_id: 1 }]);
  expect(db.query("SELECT signal_id, agent_id, finished FROM delivery").all()).toEqual([{ signal_id: 1, agent_id: 1, finished: 1 }]);
  expect(db.query("SELECT agent_id, issue_id FROM plan").all()).toEqual([{ agent_id: 2, issue_id: 1 }]);
  expect(db.query("SELECT agent_id, number, by_hand FROM review_agent").all()).toEqual([{ agent_id: 3, number: 12, by_hand: 1 }]);
  expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
  expect(db.query("SELECT name FROM sqlite_master WHERE name LIKE '%mission%' OR name LIKE '%payload%' OR sql LIKE '%mission%' OR sql LIKE '%payload%'").all()).toEqual([]);
  expect(() => db.run("INSERT INTO work (agent_id, request) VALUES (99, 'Fix the README')")).toThrow(expect.objectContaining({ code: "SQLITE_CONSTRAINT_FOREIGNKEY" }));
  db.close();
});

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
  expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 18 });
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

test("a database of version 15 keeps each yes to a merge as the answer yes, and a PR has one answer, yes or no", () => {
  const path = join(scratchFolder("lander-db-"), "lander.db");
  const first = connectDatabase(path);
  first.exec("PRAGMA foreign_keys = ON");
  first.exec(schema.slice(0, schema.indexOf("PRAGMA user_version = 15;\n") + "PRAGMA user_version = 15;\n".length));
  first.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO agent (id, repo_id, harness) VALUES (1, 1, 'flywheel');
    INSERT INTO work (id, agent_id, request) VALUES (1, 1, 'acme/data#7 Fix the race');
    INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state) VALUES
      (1, 'acme/data', 7, 'change', 1, 1, 'h1', 1, 'open'),
      (2, 'acme/data', 8, 'change', 1, 2, 'h2', 2, 'open');
    INSERT INTO merge_yes (pull_request_id, said_at) VALUES (1, 5);
  `);
  first.close();
  const db = openDatabase(path);
  expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 18 });
  expect(db.query("SELECT pull_request_id, answer, said_at FROM merge_answer").all()).toEqual([{ pull_request_id: 1, answer: "yes", said_at: 5 }]);
  expect(db.query("SELECT name FROM pragma_table_list WHERE name = 'merge_yes'").all()).toEqual([]);
  expect(() => db.run("INSERT INTO merge_answer (pull_request_id, answer, said_at) VALUES (1, 'no', 6)")).toThrow(expect.objectContaining({ code: "SQLITE_CONSTRAINT_PRIMARYKEY" }));
  expect(() => db.run("INSERT INTO merge_answer (pull_request_id, answer, said_at) VALUES (2, 'later', 6)")).toThrow(expect.objectContaining({ code: "SQLITE_CONSTRAINT_CHECK" }));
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
  expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 18 });
  expect(db.query("SELECT id, source_id, issue_id, repo_id, tracker, source, field, kind, base, value, made_at, sent_at, settled_at, outcome, reason FROM write ORDER BY id").all()).toEqual(before);
  expect(db.query("SELECT DISTINCT project_id FROM write").all()).toEqual([{ project_id: null }]);
  expect(db.query("SELECT id, parent_id FROM issue").all()).toEqual([{ id: 1, parent_id: null }]);
  expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
  db.run(`INSERT INTO write (source_id, made_at, field, kind, base, value, issue_id) VALUES ('delete:c', 9, 'issue', 'delete', '{}', '{"rewire":[]}', 1)`);
  db.close();
});

test("a review_candidate row holds its teams and its paths as JSON arrays, and a review_agent row names an agent", () => {
  const db = openDatabase(":memory:");
  const insert = (teams: string) =>
    db.run(
      "INSERT INTO review_candidate (github_repo, number, title, author, url, opened_at, mine, requested, reviewed_at, teams, paths) VALUES ('acme/data', 1, 't', 'mona', 'u', 0, 0, 0, NULL, ?, '[]')",
      [teams],
    );
  expect(() => insert("acme/data-eng")).toThrow(expect.objectContaining({ code: "SQLITE_CONSTRAINT_CHECK" }));
  insert('["acme/data-eng"]');
  expect(db.query("SELECT value FROM review_candidate, json_each(review_candidate.teams)").all()).toEqual([{ value: "acme/data-eng" }]);
  expect(() => db.run("INSERT INTO review_agent (agent_id, github_repo, number) VALUES (99, 'acme/data', 1)")).toThrow(
    expect.objectContaining({ code: "SQLITE_CONSTRAINT_FOREIGNKEY" }),
  );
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

test("the database of the user is a file in the home folder, with its folder made on the first open", async () => {
  const home = scratchFolder("lander-home-");
  openUserDatabase(home).run("INSERT INTO repo (name) VALUES ('lander')");
  expect(existsSync(join(home, ".local", "share", "lander", "lander.db"))).toBe(true);
  expect(openUserDatabase(home).query("SELECT name FROM repo").all()).toEqual([{ name: "lander" }]);
});

test("the watch calls back once after each commit of another connection, and not after the watch stops", async () => {
  const home = scratchFolder("lander-home-");
  const board = openUserDatabase(home);
  const telemetry = openUserDatabase(home);
  let changes = 0;
  const stop = watchDatabase(board, () => changes++);
  await Bun.sleep(600);
  expect(changes).toBe(0);
  telemetry.run("INSERT INTO repo (name) VALUES ('lander')");
  await Bun.sleep(600);
  expect(changes).toBe(1);
  stop();
  telemetry.run("INSERT INTO repo (name) VALUES ('data')");
  await Bun.sleep(600);
  expect(changes).toBe(1);
});

test("a read waits for the write of another process to end", async () => {
  const home = scratchFolder("lander-home-");
  const board = openUserDatabase(home);
  const file = join(home, ".local", "share", "lander", "lander.db");
  const writer = await holdLock(file, "BEGIN EXCLUSIVE; INSERT INTO repo (name) VALUES ('lander')", 500);
  expect(board.query("SELECT name FROM repo").all()).toEqual([{ name: "lander" }]);
  expect(await writer.exited).toBe(0);
});

test("the commit of a write of another process waits while this process reads, so the write does not fail with database is locked", async () => {
  const file = join(scratchFolder("lander-db-"), "lander.db");
  const db = openDatabase(file);
  // A read in a transaction holds the read lock until the transaction ends, and the commit of a write needs each read lock to end.
  db.exec("BEGIN");
  db.query("SELECT count(*) FROM repo").get();
  const writer = await holdLock(file, "BEGIN IMMEDIATE; INSERT INTO repo (name) VALUES ('lander')", 100);
  await Bun.sleep(300);
  db.exec("COMMIT");
  expect(await writer.exited).toBe(0);
  expect(db.query("SELECT name FROM repo").all()).toEqual([{ name: "lander" }]);
  db.close();
});

/** Makes a database file at version 12, which has migrations still to run. */
function databaseOfVersion12() {
  const file = join(scratchFolder("lander-db-"), "lander.db");
  const old = connectDatabase(file);
  old.exec(schema.slice(0, schema.indexOf("PRAGMA user_version = 12;\n") + "PRAGMA user_version = 12;\n".length));
  old.close();
  return file;
}

/**
 * Starts a process that opens the database file. The process prints a line after its first read of `PRAGMA user_version`, which takes no
 * lock, and waits for a line on stdin before it goes on. The promise gives the process when it has printed the line.
 */
async function pausedOpener(file: string) {
  const open = `
    import { Database } from "bun:sqlite";
    import { readSync } from "node:fs";
    import { openDatabase } from ${JSON.stringify(join(import.meta.dir, "../../src/core/database.ts"))};
    const query = Database.prototype.query;
    let paused = false;
    Database.prototype.query = function (sql) {
      const statement = query.call(this, sql);
      if (sql !== "PRAGMA user_version") return statement;
      const get = statement.get;
      statement.get = function () {
        const row = get.call(this);
        if (!paused) (paused = true, console.log("read the version"), readSync(0, Buffer.alloc(1)));
        return row;
      };
      return statement;
    };
    openDatabase(${JSON.stringify(file)});
  `;
  const opener = Bun.spawn([process.execPath, "-e", open], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  await opener.stdout.getReader().read();
  return {
    goOn: () => (opener.stdin.write("\n"), opener.stdin.end()),
    result: async () => ({ code: await opener.exited, stderr: await new Response(opener.stderr).text() }),
  };
}

test("two processes that open a database of an old version at the same time both open it, and each migration runs once", async () => {
  const file = databaseOfVersion12();
  const openers = await Promise.all([pausedOpener(file), pausedOpener(file)]);
  for (const opener of openers) opener.goOn();
  const results = await Promise.all(openers.map((opener) => opener.result()));
  expect(results.map(({ code }) => code), results.map(({ stderr }) => stderr).join("\n")).toEqual([0, 0]);
  const db = connectDatabase(file);
  const latest = openDatabase(":memory:");
  expect(db.query("PRAGMA user_version").get()).toEqual(latest.query("PRAGMA user_version").get());
  expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
  latest.close();
  db.close();
});

test("a process that finds the migrations done under the write lock opens the database while another process reads", async () => {
  const file = databaseOfVersion12();
  const opener = await pausedOpener(file);
  const db = openDatabase(file);
  // A read in a transaction holds the read lock until the transaction ends. A commit waits for each read lock to end, and a rollback does not.
  db.exec("BEGIN");
  db.query("SELECT count(*) FROM repo").get();
  opener.goOn();
  const { code, stderr } = await opener.result();
  db.exec("COMMIT");
  expect(code, stderr).toBe(0);
  db.close();
}, 10_000);
