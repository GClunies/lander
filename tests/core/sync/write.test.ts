import { expect, test } from "bun:test";
import { openDatabase } from "../../../src/core/database.ts";
import type { Change } from "../../../src/core/sync/change.ts";
import { addCreate, addEdit, deriveWrite, type NewIssue, readWrites } from "../../../src/core/sync/write.ts";
import { readIssueValues, readOptions } from "../../../src/core/sync/values.ts";

const repos = [{ name: "data", github: ["acme/data"], linear: ["DATA"] }];

/**
 * A GitHub Issue #14 and a Linear Issue DATA-7 with the estimate 3 as telemetry read them, DATA-8 of the team DATA, WEB-9 of the team WEB,
 * which has estimates off, and the options of each source.
 */
function seeded() {
  const db = openDatabase(":memory:");
  db.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO project (id, tracker, source_id, title, url) VALUES (1, 'github', 'p1', 'Billing', 'u'), (2, 'linear', 'lp1', 'Import', 'u');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state, labels, assignees, milestone, status, phase, priority, due_date, estimate) VALUES
      (1, 1, 'github', 'acme/data', 'i14', '#14', 'Export', 'All rows.', 'u14', 'open', '["bug"]', '[{"id":"u1","name":"mona"}]', NULL, '{"id":"is1","name":"Todo"}', 'planned', NULL, NULL, NULL),
      (2, 1, 'linear', 'DATA', 'lin-7', 'DATA-7', 'Import', '', 'u7', 'open', '[]', '[]', NULL, '{"id":"ws1","name":"Todo"}', 'planned', 3, NULL, 3),
      (3, 1, 'linear', 'DATA', 'lin-8', 'DATA-8', 'Parse', '', 'u8', 'open', '[]', '[]', NULL, NULL, NULL, 0, NULL, NULL),
      (4, 1, 'linear', 'WEB', 'lin-9', 'WEB-9', 'Page', '', 'u9', 'open', '[]', '[]', NULL, NULL, NULL, 0, NULL, NULL);
    INSERT INTO issue_project (issue_id, project_id, position, status_option) VALUES (1, 1, 0, '{"id":"st1","name":"Todo"}'), (2, 2, 0, NULL);
    INSERT INTO option (tracker, source, kind, parent, source_id, name) VALUES
      ('github', 'acme/data', 'label', NULL, 'l1', 'bug'), ('github', 'acme/data', 'label', NULL, 'l2', 'docs'),
      ('github', 'acme/data', 'person', NULL, 'u1', 'mona'), ('github', 'acme/data', 'person', NULL, 'u2', 'hubot'),
      ('github', 'acme/data', 'project', NULL, 'p1', 'Billing'), ('github', 'acme/data', 'project', NULL, 'p2', 'Roadmap'),
      ('github', 'acme/data', 'status', NULL, 'is1', 'Todo'), ('github', 'acme/data', 'status', NULL, 'is2', 'Done'),
      ('github', 'acme/data', 'status', 'p1', 'st1', 'Todo'), ('github', 'acme/data', 'status', 'p1', 'st2', 'QA'),
      ('github', 'acme/data', 'milestone', NULL, 'm1', 'v1'),
      ('linear', 'DATA', 'status', NULL, 'ws1', 'Todo'), ('linear', 'DATA', 'status', NULL, 'ws2', 'In Progress'),
      ('linear', 'DATA', 'person', NULL, 'lu1', 'Mona Lisa'), ('linear', 'DATA', 'label', NULL, 'll1', 'Bug'),
      ('linear', 'DATA', 'project', NULL, 'lp1', 'Import'), ('linear', 'DATA', 'milestone', 'lp1', 'lm1', 'Beta'), ('linear', 'DATA', 'team', NULL, 't1', 'Data'), ('linear', 'OPS', 'team', NULL, 't2', 'Operations'),
      ('linear', 'DATA', 'estimate', NULL, '1', '1'), ('linear', 'DATA', 'estimate', NULL, '2', '2'), ('linear', 'DATA', 'estimate', NULL, '3', '3'),
      ('linear', 'DATA', 'estimate', NULL, '5', '5'), ('linear', 'DATA', 'estimate', NULL, '8', '8'), ('linear', 'WEB', 'status', NULL, 'ws9', 'Todo');
  `);
  return db;
}

test("an issue row holds a priority, an estimate, and a due date only for Linear, one assignee at most for Linear, and a status with its place and one of the phases for both", () => {
  const db = openDatabase(":memory:");
  db.exec("INSERT INTO repo (id, name) VALUES (1, 'data')");
  const insert = (tracker: string, columns: Record<string, string | number>) =>
    db.run(
      `INSERT INTO issue (repo_id, tracker, source, source_id, key, title, body, url, state, ${Object.keys(columns).join(", ")}) VALUES (1, ?, 's', ?, 'k', 't', '', 'u', 'open', ${Object.keys(columns).map(() => "?").join(", ")})`,
      [tracker, crypto.randomUUID(), ...Object.values(columns)],
    );
  const refused = expect.objectContaining({ code: "SQLITE_CONSTRAINT_CHECK" });
  const status = '{"id":"s1","name":"Todo"}';
  insert("linear", { priority: 2, estimate: 3, due_date: "2026-12-31", status, status_position: 1.5, phase: "triage", assignees: '[{"id":"u1","name":"Mona"}]' });
  insert("github", { status, status_position: 2, phase: "planned", assignees: '[{"id":"u1","name":"mona"},{"id":"u2","name":"hubot"}]', milestone: '{"id":"m1","name":"v1"}' });
  expect(() => insert("github", { priority: 2 })).toThrow(refused);
  expect(() => insert("github", { estimate: 3 })).toThrow(refused);
  expect(() => insert("github", { due_date: "2026-12-31" })).toThrow(refused);
  expect(() => insert("github", { status: '"Todo"' })).toThrow(refused);
  expect(() => insert("github", { status_position: 2 })).toThrow(refused);
  expect(() => insert("linear", { phase: "review" })).toThrow(refused);
  expect(() => insert("linear", { priority: 5 })).toThrow(refused);
  expect(() => insert("linear", { due_date: "2026-02-30" })).toThrow(refused);
  expect(() => insert("linear", { due_date: "soon" })).toThrow(refused);
  expect(() => insert("linear", { assignees: '[{"id":"u1","name":"Mona"},{"id":"u2","name":"Lisa"}]' })).toThrow(refused);
  expect(() => insert("linear", { milestone: '"v1"' })).toThrow(refused);
});

test("a write row is pending, done, or skipped or failed with a reason, a create names its place until it links its Issue, only a write with a value has a send time, a delete has an Issue or a Project, its links, and its re-wire writes, and a parent write sets an Issue or none", () => {
  const db = openDatabase(":memory:");
  db.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO project (id, tracker, source_id, title, url) VALUES (1, 'github', 'p1', 'Billing', 'u');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES (1, 1, 'github', 'acme/data', 'i1', '#1', 't', '', 'u', 'open');
  `);
  const insert = (columns: Record<string, string | number | null>) =>
    db.run(`INSERT INTO write (source_id, made_at, ${Object.keys(columns).join(", ")}) VALUES (?, 1, ${Object.keys(columns).map(() => "?").join(", ")})`, [crypto.randomUUID(), ...Object.values(columns)]);
  const edit = { issue_id: 1, field: "title", kind: "set", base: '"t"', value: '"u"' };
  const create = { repo_id: 1, tracker: "github", source: "acme/data", field: "issue", kind: "create", value: '{"title":"New"}' };
  const deleteIssue = { issue_id: 1, field: "issue", kind: "delete", base: '{"blockers":[]}', value: '{"rewire":[]}' };
  const deleteProject = { project_id: 1, field: "project", kind: "delete", base: '{"members":[]}', value: '{"rewire":[]}' };
  const parent = { issue_id: 1, field: "parent", kind: "set", base: "null", value: '{"id":"i2","key":"#2"}' };
  const summary = { project_id: 1, field: "summary", kind: "set", base: '""', value: '"Bills"' };
  insert(edit);
  insert(summary);
  insert({ ...summary, field: "body" });
  insert(deleteIssue);
  insert({ ...deleteProject, sent_at: 2, settled_at: 3, outcome: "done" });
  insert(parent);
  insert({ ...parent, base: '{"id":"i2","key":"#2"}', value: "null" });
  insert({ ...edit, settled_at: 2, outcome: "done" });
  insert({ ...edit, settled_at: 2, outcome: "failed", reason: "GitHub refused it." });
  insert({ ...create, sent_at: 2 });
  insert({ ...edit, sent_at: 2 });
  insert({ ...create, tracker: "linear", source: "DATA", sent_at: 2 });
  insert({ ...create, issue_id: 1, settled_at: 3, outcome: "done" });
  const refused = expect.objectContaining({ code: "SQLITE_CONSTRAINT_CHECK" });
  expect(() => insert({ ...edit, settled_at: 2, outcome: "skipped" })).toThrow(refused);
  expect(() => insert({ ...edit, settled_at: 2, outcome: "done", reason: "why" })).toThrow(refused);
  expect(() => insert({ ...edit, outcome: "done" })).toThrow(refused);
  expect(() => insert({ ...edit, value: null })).toThrow(refused);
  expect(() => insert({ ...edit, base: null })).toThrow(refused);
  expect(() => insert({ ...edit, kind: "add" })).toThrow(refused);
  expect(() => insert({ ...edit, field: "labels" })).toThrow(refused);
  // A write that migration 15 made from a signal has no value, and telemetry never sent it.
  expect(() => insert({ ...edit, base: null, value: null, settled_at: 2, outcome: "done", sent_at: 2 })).toThrow(refused);
  expect(() => insert({ ...create, settled_at: 3, outcome: "done" })).toThrow(refused);
  expect(() => insert({ ...create, repo_id: null, tracker: null, source: null })).toThrow(refused);
  expect(() => insert({ ...edit, field: "issue" })).toThrow(refused);
  expect(() => insert({ ...edit, kind: "delete" })).toThrow(refused);
  expect(() => insert({ ...deleteIssue, issue_id: null })).toThrow(refused);
  expect(() => insert({ ...deleteIssue, project_id: 1 })).toThrow(refused);
  expect(() => insert({ ...deleteIssue, tracker: "github" })).toThrow(refused);
  expect(() => insert({ ...deleteProject, project_id: null })).toThrow(refused);
  expect(() => insert({ ...deleteProject, issue_id: 1 })).toThrow(refused);
  expect(() => insert({ ...deleteProject, tracker: "github" })).toThrow(refused);
  expect(() => insert({ ...deleteProject, kind: "set" })).toThrow(refused);
  expect(() => insert({ ...create, field: "project", project_id: 1 })).toThrow(refused);
  expect(() => insert({ ...deleteIssue, value: "{}" })).toThrow(refused);
  expect(() => insert({ ...deleteIssue, value: '{"rewire":7}' })).toThrow(refused);
  expect(() => insert({ ...deleteProject, base: '[{"id":"i1","key":"#1"}]' })).toThrow(refused);
  expect(() => insert({ ...parent, kind: "add" })).toThrow(refused);
  expect(() => insert({ ...parent, value: '"i2"' })).toThrow(refused);
  expect(() => insert({ ...parent, value: '{"id":"i2"}' })).toThrow(refused);
  expect(() => insert({ ...parent, base: '{"id":"i2","key":2}' })).toThrow(refused);
  // A Project has only its summary and its body as text to set, and a summary belongs to no Issue.
  expect(() => insert({ ...summary, issue_id: 1 })).toThrow(refused);
  expect(() => insert({ ...summary, field: "title" })).toThrow(refused);
  expect(() => insert({ ...summary, kind: "add" })).toThrow(refused);
  expect(() => insert({ ...edit, field: "summary" })).toThrow(refused);
  expect(() => insert({ ...summary, project_id: null })).toThrow(refused);
});

test("an option names its Project for a Status of a GitHub Project and for each Linear milestone only, and a source has each value once", () => {
  const db = openDatabase(":memory:");
  const insert = (tracker: string, kind: string, parent: string | null, id = "o1") =>
    db.run("INSERT INTO option (tracker, source, kind, parent, source_id, name) VALUES (?, 'acme/data', ?, ?, ?, 'n')", [tracker, kind, parent, id]);
  const refused = expect.objectContaining({ code: "SQLITE_CONSTRAINT_CHECK" });
  insert("github", "status", "p1");
  insert("github", "milestone", null);
  insert("linear", "milestone", "p1");
  insert("linear", "status", null);
  insert("github", "status", null);
  expect(() => insert("linear", "status", "p1", "o2")).toThrow(refused);
  expect(() => insert("linear", "milestone", null, "o2")).toThrow(refused);
  expect(() => insert("github", "label", "p1", "o2")).toThrow(refused);
  expect(() => insert("github", "milestone", null)).toThrow(expect.objectContaining({ code: "SQLITE_CONSTRAINT_UNIQUE" }));
  db.run("INSERT INTO option (tracker, source, kind, parent, source_id, name) VALUES ('github', 'ACME/data', 'label', NULL, 'l1', 'bug')");
  expect(() => db.run("INSERT INTO option (tracker, source, kind, parent, source_id, name) VALUES ('github', 'acme/DATA', 'label', NULL, 'l1', 'bug')")).toThrow(
    expect.objectContaining({ code: "SQLITE_CONSTRAINT_UNIQUE" }),
  );
});

test("the stored values of an Issue give each field of its Tracker, and the options of a source keep the order of the Tracker", () => {
  const db = seeded();
  expect(readIssueValues(db, 1)).toEqual({
    id: 1,
    repo_id: 1,
    tracker: "github",
    source: "acme/data",
    source_id: "i14",
    key: "#14",
    values: {
      title: "Export",
      body: "All rows.",
      state: "open",
      status: [
        { project: null, option: { id: "is1", name: "Todo" } },
        { project: { id: "p1", name: "Billing" }, option: { id: "st1", name: "Todo" } },
      ],
      phase: "planned",
      labels: ["bug"],
      projects: [{ id: "p1", name: "Billing" }],
      blockers: [],
      parent: null,
      assignees: [{ id: "u1", name: "mona" }],
      milestone: null,
      priority: null,
      due_date: null,
      estimate: null,
    },
  });
  expect(readIssueValues(db, 2).values.status).toEqual([{ project: null, option: { id: "ws1", name: "Todo" } }]);
  expect(readIssueValues(db, 2).values.estimate).toEqual({ id: "3", name: "3" });
  expect(readOptions(db, "linear", "data").map(({ kind, name }) => `${kind} ${name}`)).toEqual(["status Todo", "status In Progress", "person Mona Lisa", "label Bug", "project Import", "milestone Beta", ...["1", "2", "3", "5", "8"].map((name) => `estimate ${name}`)]);
});

test("each field of each Tracker takes a write of the user, pending, with the stored value as its base", () => {
  const db = seeded();
  const github: Change[] = [
    { field: "title", kind: "set", value: "Export the rows" },
    { field: "body", kind: "set", value: "Every row." },
    { field: "state", kind: "set", value: "closed" },
    { field: "status", kind: "set", value: { project: null, name: "Done" } },
    { field: "status", kind: "set", value: { project: { id: "p1", name: "Billing" }, name: "QA" } },
    { field: "labels", kind: "add", value: { id: "l2", name: "docs" } },
    { field: "labels", kind: "remove", value: { id: "l1", name: "bug" } },
    { field: "projects", kind: "add", value: { id: "p2", name: "Roadmap" } },
    { field: "projects", kind: "remove", value: { id: "p1", name: "Billing" } },
    { field: "assignees", kind: "add", value: { id: "u2", name: "hubot" } },
    { field: "assignees", kind: "remove", value: { id: "u1", name: "mona" } },
    { field: "milestone", kind: "set", value: { id: "m1", name: "v1" } },
  ];
  const linear: Change[] = [
    { field: "status", kind: "set", value: { project: null, name: "In Progress" } },
    { field: "labels", kind: "add", value: { id: "ll1", name: "Bug" } },
    { field: "projects", kind: "set", value: null },
    { field: "blockers", kind: "add", value: { id: "lin-8", key: "DATA-8" } },
    { field: "assignees", kind: "set", value: { id: "lu1", name: "Mona Lisa" } },
    { field: "milestone", kind: "set", value: { id: "lm1", name: "Beta" } },
    { field: "priority", kind: "set", value: 1 },
    { field: "estimate", kind: "set", value: { id: "5", name: "5" } },
    { field: "due_date", kind: "set", value: "2026-12-31" },
    { field: "team", kind: "set", value: "OPS" },
  ];
  const ids = [...github.map((change) => addEdit(db, readIssueValues(db, 1), change, 10)), ...linear.map((change) => addEdit(db, readIssueValues(db, 2), change, 11))];
  const writes = readWrites(db, { ids });
  expect(writes.map(({ field, kind, value, outcome }) => ({ field, kind, value, outcome }))).toEqual([...github, ...linear].map((change) => ({ ...change, outcome: null })));
  expect(writes.every(({ source_id, repo_id }) => source_id.startsWith("edit:") && repo_id === 1)).toBe(true);
  expect(writes.find((write) => write.field === "status" && write.tracker === "github")?.base).toEqual(readIssueValues(db, 1).values.status);
  expect(writes.find((write) => write.field === "priority")).toMatchObject({ tracker: "linear", source: "DATA", base: 3, made_at: 11 });
  expect(writes.find((write) => write.field === "team")).toMatchObject({ base: "DATA", value: "OPS" });
  expect(writes.find((write) => write.field === "estimate")?.base).toEqual({ id: "3", name: "3" });
  expect(readWrites(db, "pending")).toEqual(writes);
  expect(readWrites(db, { issue: 2 }).map(({ field }) => field)).toEqual(linear.map(({ field }) => field));
});

test("a change that the Tracker of the Issue does not take, a value that is not an option of its source, and a change that changes nothing each throw the reason and add no write", () => {
  const db = seeded();
  // DATA-8 has an agent that runs, WEB-9 the work and an open PR of an agent that ended at done, and OPS-10 a team whose options telemetry has not read.
  db.exec(`INSERT INTO agent (id, repo_id, harness) VALUES (1, 1, 'fake'), (2, 1, 'fake'); INSERT INTO work (id, agent_id, issue_id) VALUES (1, 1, 3), (2, 2, 4);
    INSERT INTO agent_end (agent_id, ended_at, reason, report) VALUES (2, 5, 'done', 'Done');
    INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state) VALUES (1, 'acme/data', 12, 'change', 2, 1, 'h1', 1, 'open');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES (5, 1, 'linear', 'OPS', 'lin-10', 'OPS-10', 'Deploy', '', 'u10', 'open');`);
  const refused: [number, Change, string][] = [
    [2, { field: "state", kind: "set", value: "closed" }, "A Linear Issue has no state that Lander can change."],
    [1, { field: "priority", kind: "set", value: 1 }, "A GitHub Issue has no priority that Lander can change."],
    [1, { field: "projects", kind: "set", value: null }, "A GitHub Issue takes add or remove of projects, not set."],
    [2, { field: "assignees", kind: "add", value: { id: "lu1", name: "Mona Lisa" } }, "A Linear Issue takes set of assignees, not add."],
    [1, { field: "title", kind: "set", value: " " }, "The title of an Issue cannot be empty."],
    [1, { field: "title", kind: "set", value: "Export" }, "#14 has this title already."],
    [1, { field: "state", kind: "set", value: "open" }, "#14 is open already."],
    [1, { field: "status", kind: "set", value: { project: { id: "p1", name: "Billing" }, name: "Done" } }, 'There is no status "Done" in the GitHub Project "Billing".'],
    [1, { field: "status", kind: "set", value: { project: { id: "p1", name: "Billing" }, name: "Todo" } }, '#14 has the status "Todo" already.'],
    [1, { field: "status", kind: "set", value: { project: { id: "p2", name: "Roadmap" }, name: "QA" } }, '#14 is in no GitHub Project "Roadmap".'],
    [1, { field: "status", kind: "set", value: { project: null, name: "QA" } }, 'There is no status "QA" in the GitHub repository acme/data.'],
    [1, { field: "status", kind: "set", value: { project: null, name: "Todo" } }, '#14 has the status "Todo" already.'],
    [1, { field: "status", kind: "set", value: { project: "each", name: "QA" } }, "A status of #14 is its own, or is in one GitHub Project. Name the Project."],
    [2, { field: "status", kind: "set", value: { project: null, name: "QA" } }, 'There is no status "QA" in the Linear team DATA.'],
    [1, { field: "labels", kind: "add", value: { id: "l1", name: "bug" } }, '#14 has the label "bug" already.'],
    [1, { field: "labels", kind: "add", value: { id: "l9", name: "wontfix" } }, 'There is no label "wontfix" in the GitHub repository acme/data. Telemetry reads the values to pick on each poll.'],
    [1, { field: "labels", kind: "remove", value: { id: "l2", name: "docs" } }, '#14 has no label "docs".'],
    [1, { field: "assignees", kind: "add", value: { id: "u9", name: "octocat" } }, 'There is no person to assign "octocat" in the GitHub repository acme/data. Telemetry reads the values to pick on each poll.'],
    [2, { field: "projects", kind: "set", value: { id: "lp1", name: "Import" } }, 'DATA-7 has the Project "Import" already.'],
    [2, { field: "blockers", kind: "add", value: { id: "lin-9", key: "WEB-9" } }, "There is no Issue WEB-9 in the Linear team DATA that Lander read."],
    [2, { field: "blockers", kind: "add", value: { id: "lin-7", key: "DATA-7" } }, "DATA-7 cannot block itself."],
    [2, { field: "blockers", kind: "remove", value: { id: "lin-8", key: "DATA-8" } }, "DATA-8 does not block DATA-7."],
    [3, { field: "milestone", kind: "set", value: { id: "lm1", name: "Beta" } }, "DATA-8 is in no Linear Project, and each Linear milestone belongs to a Project."],
    [2, { field: "priority", kind: "set", value: 7 }, "A Linear priority is a number from 0 to 4: 0 none, 1 urgent, 2 high, 3 medium, 4 low."],
    [2, { field: "priority", kind: "set", value: 3 }, "DATA-7 has the priority medium already."],
    [2, { field: "due_date", kind: "set", value: "2026-02-30" }, "A due date is a day as YYYY-MM-DD, for example 2026-12-31, not 2026-02-30."],
    [2, { field: "due_date", kind: "set", value: "2026-13-01" }, "A due date is a day as YYYY-MM-DD, for example 2026-12-31, not 2026-13-01."],
    [2, { field: "due_date", kind: "set", value: null }, "DATA-7 has no due date already."],
    [1, { field: "estimate", kind: "set", value: { id: "3", name: "3" } }, "A GitHub Issue has no estimate that Lander can change."],
    [2, { field: "estimate", kind: "set", value: { id: "3", name: "3" } }, "DATA-7 has the estimate 3 already."],
    [3, { field: "estimate", kind: "set", value: null }, "DATA-8 has no estimate already."],
    [2, { field: "estimate", kind: "set", value: { id: "4", name: "4" } }, "The Linear team DATA takes an estimate of 1, 2, 3, 5, or 8, not 4."],
    [4, { field: "estimate", kind: "set", value: { id: "5", name: "5" } }, "Estimates are off for the Linear team WEB, so WEB-9 takes no estimate."],
    [4, { field: "estimate", kind: "set", value: null }, "Estimates are off for the Linear team WEB, so WEB-9 takes no estimate."],
    [5, { field: "estimate", kind: "set", value: { id: "5", name: "5" } }, "There is no estimate 5 in the Linear team OPS. Telemetry reads the values to pick on each poll."],
    [1, { field: "parent", kind: "set", value: null }, "A GitHub Issue has no parent that Lander can change."],
    [1, { field: "team", kind: "set", value: "OPS" }, "A GitHub Issue has no team that Lander can change."],
    [2, { field: "team", kind: "set", value: "data" }, "DATA-7 is in the Linear team DATA already."],
    [2, { field: "team", kind: "set", value: "XYZ" }, "There is no Linear team XYZ that telemetry read. Telemetry reads the teams on each poll."],
    [3, { field: "team", kind: "set", value: "OPS" }, "DATA-8 has an agent. End the agent first, then move the Issue."],
    [4, { field: "team", kind: "set", value: "OPS" }, "WEB-9 has the work of an agent that ended, which stays in its Repo, so Lander does not move the Issue."],
  ];
  for (const [issue, change, reason] of refused) expect(() => addEdit(db, readIssueValues(db, issue), change, 10), `${change.field} ${change.kind}`).toThrow(reason);
  expect(db.query("SELECT count(*) AS count FROM write").get()).toEqual({ count: 0 });
  // With no work row, as after a hand end, WEB-9 moves by a key in any case, which the write holds as Linear spells it.
  db.exec("DELETE FROM pull_request; DELETE FROM work WHERE id = 2");
  expect(readWrites(db, { ids: [addEdit(db, readIssueValues(db, 4), { field: "team", kind: "set", value: "ops" }, 10)] })).toMatchObject([{ base: "WEB", value: "OPS" }]);
  // An estimate goes out after the pending move, to a team whose scale can differ.
  expect(() => addEdit(db, readIssueValues(db, 4), { field: "estimate", kind: "set", value: null }, 10)).toThrow("WEB-9 moves to another Linear team. Set its estimate after the move.");
});

test("a create gives a Linear Issue its UUID from the start and a GitHub Issue none, and a create that does not fit the Repo or its source throws the reason", () => {
  const db = seeded();
  const fields: Omit<NewIssue, "id"> = { title: "Refunds", body: "", labels: [], assignees: [], milestone: null, projects: [], status: null, priority: null, due_date: null };
  const linear = addCreate(db, repos, { repo: "data", tracker: "linear", source: "data" }, { ...fields, projects: [{ id: "lp1", name: "Import" }], milestone: { id: "lm1", name: "Beta" }, status: "Todo", priority: 2 }, 20);
  const github = addCreate(db, repos, { repo: "data", tracker: "github", source: "acme/data" }, { ...fields, labels: [{ id: "l2", name: "docs" }], projects: [{ id: "p1", name: "Billing" }] }, 21);
  const [made, other] = readWrites(db, { ids: [linear, github] });
  if (made?.kind !== "create" || other?.kind !== "create") throw new Error("Each write is a create.");
  expect(made).toMatchObject({ issue_id: null, repo_id: 1, tracker: "linear", source: "DATA", kind: "create", base: null, sent_at: null, outcome: null, made_at: 20 });
  expect(made.source_id).toBe(`create:${made.value.id}`);
  expect(made.value.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(other.value).toEqual({ ...fields, id: null, labels: [{ id: "l2", name: "docs" }], projects: [{ id: "p1", name: "Billing" }] });
  const refused: [Parameters<typeof addCreate>[2], Partial<typeof fields>, string][] = [
    [{ repo: "web", tracker: "github", source: "acme/web" }, {}, "config.toml has no Repo with the name web."],
    [{ repo: "data", tracker: "github", source: "acme/web" }, {}, "The Repo data has no GitHub repository acme/web in config.toml."],
    [{ repo: "data", tracker: "github", source: "acme/data" }, { title: "" }, "The title of an Issue cannot be empty."],
    [{ repo: "data", tracker: "github", source: "acme/data" }, { priority: 1 }, "A GitHub Issue has no status, priority, or due date that a create sets."],
    [{ repo: "data", tracker: "linear", source: "DATA" }, { milestone: { id: "lm1", name: "Beta" } }, "Each Linear milestone belongs to a Project, so give the Project too."],
    [{ repo: "data", tracker: "linear", source: "DATA" }, { status: "Done" }, 'There is no status "Done" in the Linear team DATA.'],
    [{ repo: "data", tracker: "linear", source: "DATA" }, { assignees: [{ id: "lu2", name: "Ada" }] }, 'There is no person to assign "Ada" in the Linear team DATA.'],
    [{ repo: "data", tracker: "linear", source: "DATA" }, { due_date: "tomorrow" }, "A due date is a day as YYYY-MM-DD"],
  ];
  for (const [target, change, reason] of refused) expect(() => addCreate(db, repos, target, { ...fields, ...change }, 22)).toThrow(reason);
  const empty = openDatabase(":memory:");
  expect(() => addCreate(empty, repos, { repo: "data", tracker: "github", source: "acme/data" }, fields, 22)).toThrow("Telemetry has not read the Repo data yet.");
  expect(db.query("SELECT count(*) AS count FROM write").get()).toEqual({ count: 2 });
});

test("a status of a GitHub Issue that no poll read since migration 34 is refused, because the write would have no status as its base", () => {
  const db = openDatabase(":memory:");
  db.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES (1, 1, 'github', 'acme/data', 'i14', '#14', 'Import', '', 'u', 'open');
    INSERT INTO option (tracker, source, kind, parent, source_id, name) VALUES ('github', 'acme/data', 'status', NULL, 'is1', 'Todo');
  `);
  expect(() => addEdit(db, readIssueValues(db, 1), { field: "status", kind: "set", value: { project: null, name: "Todo" } }, 1)).toThrow("Lander has not read the status of #14 yet. Try again after the next poll.");
});

test("a write that telemetry derives is added one time for its source ID, with no check, and leaves the pending writes when it settles", () => {
  const db = seeded();
  const status: Change = { field: "status", kind: "set", value: { project: "each", name: "In QA (staging)" } };
  deriveWrite(db, 1, "status:github:i14:1:m1", status, 30);
  deriveWrite(db, 1, "status:github:i14:1:m1", status, 31);
  const [write] = readWrites(db, { issue: 1 });
  expect(readWrites(db, { issue: 1 })).toHaveLength(1);
  expect(write).toMatchObject({ source_id: "status:github:i14:1:m1", ...status, base: readIssueValues(db, 1).values.status, made_at: 30, outcome: null });
  db.run("UPDATE write SET settled_at = 40, outcome = 'failed', reason = ? WHERE id = ?", ['There is no status "In QA (staging)".', write?.id ?? 0]);
  expect(readWrites(db, "pending")).toEqual([]);
  expect(readWrites(db, { issue: 1 })[0]).toMatchObject({ outcome: "failed", settled_at: 40, reason: 'There is no status "In QA (staging)".' });
});
