import { expect, test } from "bun:test";
import { join } from "node:path";
import { endAsDone } from "../../src/core/agent.ts";
import { openDatabase } from "../../src/core/database.ts";
import { checkConfig } from "../../src/core/config/load.ts";
import { addCreate, deriveWrite } from "../../src/core/sync/write.ts";
import { endAgent } from "../../src/core/agent.ts";
import { readIssueDetail, readWork } from "../../src/core/work.ts";
import { scratchFolder } from "../scratch.ts";

/** The config with the TOML of the test, the one Repo lander, whose `.lander.toml` has no rungs, and the TOML `more`. */
async function configOf(more = "") {
  const root = scratchFolder("lander-work-");
  const repo = join(root, "lander");
  await Bun.write(join(repo, ".lander.toml"), "rungs = []\n");
  return checkConfig(join(root, "config.toml"), `[[repos]]\npath = "${repo}"\n${more}`);
}

/** One Repo with one Project. Issue 1 has an agent and two PRs. Issue 2 has no agent, and issue 1 blocks it. */
function seeded() {
  const db = openDatabase(":memory:");
  db.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'lander');
    INSERT INTO project (id, tracker, source_id, title, url) VALUES (1, 'github', 'p1', 'Board', 'https://github.com/users/GClunies/projects/2');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES
      (1, 1, 'github', 'GClunies/lander', 'i1', '#9', 'Board: the repo view', 'The board shows each Repo.', 'https://github.com/GClunies/lander/issues/9', 'open'),
      (2, 1, 'github', 'GClunies/lander', 'i2', '#15', 'Board chat input', '', 'https://github.com/GClunies/lander/issues/15', 'open');
    INSERT INTO issue_project (issue_id, project_id, position) VALUES (1, 1, 0);
    INSERT INTO blocked_by (issue_id, blocker_id) VALUES (2, 1);
    INSERT INTO agent (id, repo_id, harness) VALUES (1, 1, 'fake');
    INSERT INTO work (id, agent_id, issue_id) VALUES (1, 1, 1);
    INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state, merge_sha) VALUES
      (1, 'GClunies/lander', 12, 'change', 1, 10, 'h1', 10, 'closed', NULL),
      (2, 'GClunies/lander', 13, 'fix', 1, 20, 'h2', 20, 'open', NULL);
    INSERT INTO check_run (pull_request_id, commit_sha, name, state) VALUES (2, 'h2', 'test', 'running');
    INSERT INTO signal (origin, source_id, step, observed_at, pull_request_id, issue_id, fact, action, url) VALUES
      ('GitHub', 's1', 'opened', 100, NULL, 1, 'Issue #9 opened', NULL, 'https://github.com/GClunies/lander/issues/9'),
      ('GitHub', 's2', 'ci', 300, 2, NULL, 'check \`test\` started on PR 13', NULL, 'https://github.com/GClunies/lander/pull/13'),
      ('GitHub', 's3', 'pr', 200, 1, NULL, 'PR 12 closed', 'Ask the user how to go on', 'https://github.com/GClunies/lander/pull/12'),
      ('GitHub', 's4', 'opened', 900, NULL, 2, 'Issue #15 opened', NULL, 'https://github.com/GClunies/lander/issues/15');
  `);
  return db;
}

test("the work has each Repo with the owner of its first GitHub repository, each Project, and each Issue, the stage of each Issue, and the time of its newest signal", async () => {
  expect(readWork(seeded(), await configOf('github = ["GClunies/lander", "acme/lander"]\n'))).toEqual({
    repos: [{ id: 1, name: "lander", owner: "GClunies" }],
    projects: [{ id: 1, title: "Board", url: "https://github.com/users/GClunies/projects/2" }],
    issues: [
      {
        id: 1,
        repo_id: 1,
        project_id: 1,
        key: "#9",
        title: "Board: the repo view",
        state: "open",
        status: null,
        short_status: null,
        status_position: null,
        phase: null,
        estimate: null,
        assignees: [],
        labels: [],
        blockers: [],
        url: "https://github.com/GClunies/lander/issues/9",
        stage: { kind: "ci", failed: false, reason: "waiting for CI: check `test` is running" },
        older_open: false,
        merge: null,
        changed_at: 300,
        agent_id: 1,
        write_pending: false,
      },
      {
        id: 2,
        repo_id: 1,
        project_id: null,
        key: "#15",
        title: "Board chat input",
        state: "open",
        status: null,
        short_status: null,
        status_position: null,
        phase: null,
        estimate: null,
        assignees: [],
        labels: [],
        blockers: ["#9"],
        url: "https://github.com/GClunies/lander/issues/15",
        stage: { kind: "blocked", blockers: ["#9"], reason: "blocked by #9" },
        older_open: false,
        merge: null,
        changed_at: 900,
        agent_id: null,
        write_pending: false,
      },
    ],
    closed: [],
    requests: [],
    agents: [],
    creates: [],
    undelivered: new Set(),
  });
});

test("the work has each request, with its stage and its agent, and each agent that runs", async () => {
  const db = seeded();
  db.exec(`
    INSERT INTO agent (id, repo_id, harness, session, block, folder, started_at) VALUES
      (2, 1, 'flywheel', 's2', 'block:2', '/tmp/lander/2', 1),
      (3, 1, 'flywheel', 's3', 'block:3', '/tmp/lander/3', 1);
    INSERT INTO work (id, agent_id, request) VALUES (2, 2, 'Fix the typo in the README'), (3, 3, 'Bump the version');
    INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state, merge_sha, push_runs_read) VALUES
      (3, 'GClunies/lander', 14, 'change', 3, 30, 'h3', 30, 'merged', 'm3', 1);
    INSERT INTO signal (origin, source_id, step, observed_at, pull_request_id, issue_id, fact, url) VALUES ('GitHub', 's5', 'merged', 400, 3, NULL, 'PR 14 merged as m3', 'https://github.com/GClunies/lander/pull/14');
  `);
  const work = readWork(db, await configOf());
  expect(work.requests).toEqual([
    {
      id: 2,
      repo_id: 1,
      request: "Fix the typo in the README",
      stage: { kind: "started", reason: "the agent has opened no PR" },
      older_open: false,
      merge: null,
      changed_at: null,
      agent_id: 2,
    },
    {
      id: 3,
      repo_id: 1,
      request: "Bump the version",
      stage: { kind: "no-qa-rungs", reason: "merged, and the Repo has no QA rungs" },
      older_open: false,
      merge: null,
      changed_at: 400,
      agent_id: 3,
    },
  ]);
  // Agent 1 has no tab, as an agent from before migration 4. Agent 3 runs while its request is in a final stage, until it ends.
  const second = { id: 2, repo: "lander", harness: "flywheel", session: "s2", block: "block:2", folder: "/tmp/lander/2", label: "Fix the typo in the README", tab_name: null };
  expect<unknown>(work.agents).toEqual([second, { ...second, id: 3, session: "s3", block: "block:3", folder: "/tmp/lander/3", label: "Bump the version" }]);
  endAsDone(db, 3, "Done", 500);
  expect<unknown>(readWork(db, await configOf()).agents).toEqual([second]);
});

test("an Issue has the status of its own, never the Status of a GitHub Project, with its place and its phase, and the label of its estimate", async () => {
  const db = seeded();
  db.exec(`
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state, status, status_position, phase, estimate) VALUES
      (3, 1, 'linear', 'DATA', 'i3', 'DATA-3', 'Retry the export', '', 'https://linear.app/acme/issue/DATA-3', 'open', '{"id":"w1","name":"Triage"}', 0, 'triage', NULL),
      (5, 1, 'linear', 'DATA', 'i5', 'DATA-5', 'Size the export', '', 'https://linear.app/acme/issue/DATA-5', 'open', '{"id":"w2","name":"Todo"}', 1.5, 'planned', 3),
      (6, 1, 'linear', 'DATA', 'i6', 'DATA-6', 'Plan the export', '', 'https://linear.app/acme/issue/DATA-6', 'open', '{"id":"w2","name":"Todo"}', 1.5, 'planned', 13);
    INSERT INTO option (tracker, source, kind, parent, source_id, name) VALUES ('linear', 'data', 'estimate', NULL, '3', 'M');
    UPDATE issue SET status = '{"id":"s1","name":"In review"}', status_position = 4, phase = 'started' WHERE id = 1;
    UPDATE issue SET phase = 'backlog' WHERE id = 2;
    UPDATE issue_project SET status_option = '{"id":"o1","name":"In Progress"}' WHERE issue_id = 1;
    INSERT INTO issue_project (issue_id, project_id, position, status_option) VALUES (2, 1, 0, '{"id":"o2","name":"Done"}');
  `);
  expect(readWork(db, await configOf()).issues.map(({ key, status, status_position, phase, estimate }) => [key, status, status_position, phase, estimate])).toEqual([
    ["#9", "In review", 4, "started", null],
    ["#15", null, null, "backlog", null],
    ["DATA-3", "Triage", 0, "triage", null],
    // The T-shirt scale of DATA labels 3 as M, and an estimate that the scale that telemetry read lacks shows its number.
    ["DATA-5", "Todo", 1.5, "planned", "M"],
    ["DATA-6", "Todo", 1.5, "planned", "13"],
  ]);
});

test("a Linear Issue has the short name of its status beside the status, and each Issue has the names of its assignees and its labels", async () => {
  const db = seeded();
  db.exec(`
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state, status, phase, assignees, labels) VALUES
      (3, 1, 'linear', 'DATA', 'i3', 'DATA-3', 'Retry the export', '', 'https://linear.app/acme/issue/DATA-3', 'open', '{"id":"w1","name":"Waiting for QA"}', 'started', '[{"id":"u1","name":"mona"}]', '["bug","export"]'),
      (4, 1, 'linear', 'DATA', 'i4', 'DATA-4', 'Size the export', '', 'https://linear.app/acme/issue/DATA-4', 'open', '{"id":"w2","name":"Todo"}', 'planned', '[]', '[]');
    UPDATE issue SET status = '{"id":"s1","name":"Waiting for QA"}', phase = 'started', assignees = '[{"id":"u2","name":"octocat"},{"id":"u1","name":"mona"}]' WHERE id = 1;
  `);
  const { issues } = readWork(db, await configOf('[linear.status_names]\n"Waiting for QA" = "QA"\n'));
  expect(issues.map(({ key, status, short_status, assignees, labels }) => [key, status, short_status, assignees, labels])).toEqual([
    // A GitHub Issue has no short name, also with a status of the same name.
    ["#9", "Waiting for QA", null, ["octocat", "mona"], []],
    ["#15", null, null, [], []],
    ["DATA-3", "Waiting for QA", "QA", ["mona"], ["bug", "export"]],
    ["DATA-4", "Todo", null, [], []],
  ]);
});

test("an Issue whose newest PR closed with no merge while an older PR is open is started, and an older PR is open", async () => {
  const db = seeded();
  db.run("UPDATE pull_request SET state = CASE id WHEN 1 THEN 'open' ELSE 'closed' END");
  expect(readWork(db, await configOf()).issues.find((issue) => issue.id === 1)).toMatchObject({ stage: { kind: "started", reason: "PR 13 closed with no merge" }, older_open: true });
});

test("an agent waits for delivery of a PR close but not a check start or an Issue opening", async () => {
  const db = seeded();
  db.run("UPDATE agent SET session = 's1', block = 'block:1', folder = '/tmp/lander/1', started_at = 1 WHERE id = 1");
  const config = await configOf();
  const undelivered = () => [...readWork(db, config).undelivered];
  expect(undelivered()).toEqual([1]);
  db.run("INSERT INTO delivery (signal_id, agent_id, finished) SELECT id, 1, 0 FROM signal WHERE source_id = 's3'");
  expect(undelivered()).toEqual([1]);
  db.run("UPDATE delivery SET finished = 1");
  expect(undelivered()).toEqual([]);
});

test("the newest write of an Issue is pending only until telemetry settles it, as done, skipped, or failed", async () => {
  const db = seeded();
  const config = await configOf();
  const pending = () => readWork(db, config).issues.map((issue) => issue.write_pending);
  expect(pending()).toEqual([false, false]);
  deriveWrite(db, 1, "closed:github:i1", { field: "state", kind: "set", value: "closed" }, 10);
  deriveWrite(db, 2, "closed:github:i2", { field: "state", kind: "set", value: "closed" }, 11);
  expect(pending()).toEqual([true, true]);
  db.run("UPDATE write SET settled_at = 12, outcome = 'skipped', reason = 'The user opened #9 again.' WHERE issue_id = 1");
  db.run("UPDATE write SET settled_at = 13, outcome = 'failed', reason = 'GitHub refused the write: Resource not accessible by integration' WHERE issue_id = 2");
  expect(pending()).toEqual([false, false]);
});

test("the work has each pending create of an Issue in its Repos, and no create that telemetry settled as skipped or failed", async () => {
  const db = seeded();
  const config = await configOf();
  const repos = [{ name: "lander", github: ["GClunies/lander"], linear: [] }];
  const create = (title: string) =>
    addCreate(db, repos, { repo: "lander", tracker: "github", source: "GClunies/lander" }, { title, body: "", labels: [], assignees: [], milestone: null, projects: [], status: null, priority: null, due_date: null }, 10);
  create("Refunds");
  const skipped = create("Credits");
  const failed = create("Disputes");
  db.run("UPDATE write SET settled_at = 11, outcome = 'skipped', reason = 'The Issue was made by hand.' WHERE id = ?", [skipped]);
  db.run("UPDATE write SET settled_at = 12, outcome = 'failed', reason = 'GitHub refused the create: Resource not accessible by integration' WHERE id = ?", [failed]);
  expect(readWork(db, config).creates.map((write) => write.value.title)).toEqual(["Refunds"]);
});

test("a closed Issue with a work row has a stage and no blocker, a closed Issue with none is in the closed Issues, and an Issue that left its Tracker is in neither", async () => {
  const db = seeded();
  db.exec(`
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state, status, phase) VALUES
      (3, 1, 'github', 'GClunies/lander', 'i3', '#81', 'Board: the old view', '', 'https://github.com/GClunies/lander/issues/81', 'closed', '{"id":"s1","name":"Not planned"}', 'cancelled'),
      (4, 1, 'github', 'GClunies/lander', 'i4', '#82', 'Deleted while it was open', '', 'https://github.com/GClunies/lander/issues/82', 'closed', '{"id":"s2","name":"Todo"}', 'planned'),
      (5, 1, 'github', 'GClunies/lander', 'i5', '#83', 'Not read since migration 34', '', 'https://github.com/GClunies/lander/issues/83', 'closed', NULL, NULL);
    INSERT INTO issue_project (issue_id, project_id, position) VALUES (3, 1, 0);
    INSERT INTO blocked_by (issue_id, blocker_id) VALUES (1, 2), (3, 2);
    UPDATE issue SET state = 'closed', phase = 'completed' WHERE id = 1;
  `);
  const work = readWork(db, await configOf());
  expect(work.issues.map(({ key, state, blockers, stage }) => [key, state, blockers, stage.kind])).toEqual([
    ["#9", "closed", [], "ci"],
    ["#15", "open", [], "ready"],
  ]);
  expect(work.closed.map(({ key, project_id, status, phase, blockers, stage, agent_id }) => ({ key, project_id, status, phase, blockers, stage, agent_id }))).toEqual([
    { key: "#81", project_id: 1, status: "Not planned", phase: "cancelled", blockers: [], stage: null, agent_id: null },
  ]);
});

test("a Repo that left the config leaves the work with its Issues, requests, and agents, an agent of an Issue that shows stays, and the rows stay", async () => {
  const db = seeded();
  db.exec(`
    INSERT INTO repo (id, name) VALUES (2, 'web');
    INSERT INTO project (id, tracker, source_id, title, url) VALUES (2, 'github', 'p3', 'Site', 'https://github.com/users/GClunies/projects/3');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES
      (3, 2, 'github', 'GClunies/web', 'i30', '#30', 'Site header', '', 'https://github.com/GClunies/web/issues/30', 'open'),
      (4, 2, 'github', 'GClunies/web', 'i31', '#31', 'Site board', '', 'https://github.com/GClunies/web/issues/31', 'closed');
    INSERT INTO issue_project (issue_id, project_id, position) VALUES (3, 2, 0), (4, 1, 0);
    INSERT INTO agent (id, repo_id, harness, session, block, folder, started_at) VALUES
      (2, 2, 'flywheel', 's2', 'block:2', '/tmp/web/2', 1),
      (4, 2, 'flywheel', 's4', 'block:4', '/tmp/web/4', 1);
    INSERT INTO work (id, agent_id, issue_id, request) VALUES (2, 2, 4, NULL), (3, 2, NULL, 'Bump the version'), (4, 4, 2, NULL);
  `);
  const work = readWork(db, await configOf());
  expect(work.repos).toEqual([{ id: 1, name: "lander", owner: null }]);
  expect(work.issues.map((issue) => issue.key)).toEqual(["#9", "#15"]);
  expect(work.requests).toEqual([]);
  // Agent 4 of the Repo web has #15 of the Repo lander, which shows, so the board watches it.
  expect<unknown>(work.agents).toEqual([
    { id: 4, repo: "web", harness: "flywheel", session: "s4", block: "block:4", folder: "/tmp/web/4", label: "#15 Board chat input", tab_name: null },
  ]);
  expect(db.query("SELECT (SELECT count(*) FROM repo) AS repos, (SELECT count(*) FROM issue) AS issues, (SELECT count(*) FROM work) AS work").get()).toEqual({ repos: 2, issues: 4, work: 4 });
});

test("an Issue with no signal has no time of change", async () => {
  const db = seeded();
  db.run("DELETE FROM signal");
  expect(readWork(db, await configOf()).issues.map((issue) => issue.changed_at)).toEqual([null, null]);
});

test("a fact of a wait for a rung changes no age, and the detail of the Issue shows each fact of each wait", async () => {
  const db = seeded();
  const url13 = "https://github.com/GClunies/lander/pull/13";
  const url14 = "https://github.com/GClunies/lander/pull/14";
  db.exec(`
    INSERT INTO rung (id, repo_id, name) VALUES (1, 1, 'dev'), (2, 1, 'prod');
    INSERT INTO agent (id, repo_id, harness) VALUES (2, 1, 'fake');
    INSERT INTO work (id, agent_id, request) VALUES (2, 2, 'Bump the version');
    INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state, merge_sha, push_runs_read) VALUES
      (3, 'GClunies/lander', 14, 'change', 2, 30, 'h3', 30, 'merged', 'm3', 1);
    INSERT INTO signal (origin, source_id, step, observed_at, pull_request_id, issue_id, fact, url, wait_rung_id) VALUES
      ('GitHub', 's5', 'merged', 400, 3, NULL, 'PR 14 merged as m3', '${url14}', NULL),
      ('Lander', 'w1', 'qa', 1000, 2, NULL, 'the merge commit h2 of PR 13 is still not live on dev after 30 minutes', '${url13}', 1),
      ('Lander', 'w2', 'qa', 2000, 2, NULL, 'the merge commit h2 of PR 13 is still not live on dev after 60 minutes', '${url13}', 1),
      ('Lander', 'w3', 'qa', 3000, 2, NULL, 'the merge commit h2 of PR 13 is still not live on prod after 30 minutes', '${url13}', 2),
      ('Lander', 'w4', 'qa', 4000, 3, NULL, 'the merge commit m3 of PR 14 is still not live on dev after 30 minutes', '${url14}', 1);
  `);
  const config = await configOf();
  const work = readWork(db, config);
  expect(work.issues.find((issue) => issue.id === 1)?.changed_at).toBe(300);
  expect(work.requests.map((request) => request.changed_at)).toEqual([400]);
  expect(readIssueDetail(db, config, 1).signals).toEqual([
    { step: "opened", observed_at: 100, fact: "Issue #9 opened", url: "https://github.com/GClunies/lander/issues/9" },
    { step: "pr", observed_at: 200, fact: "PR 12 closed", url: "https://github.com/GClunies/lander/pull/12" },
    { step: "ci", observed_at: 300, fact: "check `test` started on PR 13", url: url13 },
    { step: "qa", observed_at: 1000, fact: "the merge commit h2 of PR 13 is still not live on dev after 30 minutes", url: url13 },
    { step: "qa", observed_at: 2000, fact: "the merge commit h2 of PR 13 is still not live on dev after 60 minutes", url: url13 },
    { step: "qa", observed_at: 3000, fact: "the merge commit h2 of PR 13 is still not live on prod after 30 minutes", url: url13 },
  ]);
});

test("the detail of an Issue has its stage, its PRs newest first, its newest PR with the checks of its head commit and its review threads, its signals oldest first with their steps, and no signal of another Issue", async () => {
  const db = seeded();
  db.exec(`
    UPDATE agent SET started_at = 50 WHERE id = 1;
    UPDATE pull_request SET base_branch = 'main' WHERE id = 2;
    INSERT INTO check_run (pull_request_id, commit_sha, name, state) VALUES (2, 'h2', 'lint', 'passed'), (2, 'h0', 'old', 'failed'), (1, 'h1', 'test', 'failed');
    INSERT INTO thread (source_id, pull_request_id, resolved) VALUES ('t1', 2, 0), ('t2', 2, 1), ('t3', 1, 0);
  `);
  const config = await configOf('github = ["GClunies/lander"]\n[gates."gclunies/lander"]\nclose_issue = "auto"\n');
  expect(readIssueDetail(db, config, 1)).toEqual({
    repo: "lander",
    close_issue: "auto",
    url: "https://github.com/GClunies/lander/issues/9",
    stage: { kind: "ci", failed: false, reason: "waiting for CI: check `test` is running" },
    older_open: false,
    merge: null,
    agent_id: 1,
    pullRequests: [
      { number: 13, url: "https://github.com/GClunies/lander/pull/13", state: "open" },
      { number: 12, url: "https://github.com/GClunies/lander/pull/12", state: "closed" },
    ],
    blockers: [],
    newest: {
      number: 13,
      head_sha: "h2",
      merge_sha: null,
      base_branch: "main",
      ci: [
        { kind: "check", name: "lint", state: "passed" },
        { kind: "check", name: "test", state: "running" },
      ],
      merge_runs: [],
      rungs: [],
      threads: 2,
      qa_at: null,
    },
    signals: [
      { step: "opened", observed_at: 100, fact: "Issue #9 opened", url: "https://github.com/GClunies/lander/issues/9" },
      { step: "pr", observed_at: 200, fact: "PR 12 closed", url: "https://github.com/GClunies/lander/pull/12" },
      { step: "ci", observed_at: 300, fact: "check `test` started on PR 13", url: "https://github.com/GClunies/lander/pull/13" },
    ],
    started_at: 50,
    done_at: null,
    ended: undefined,
  });
});

test("the detail of an Issue with no agent has no PR, no start, and no time of done", async () => {
  expect(readIssueDetail(seeded(), await configOf(), 2)).toMatchObject({
    close_issue: "ask",
    stage: { kind: "blocked", blockers: ["#9"] },
    agent_id: null,
    pullRequests: [],
    newest: null,
    started_at: null,
    done_at: null,
  });
});

test("the detail of an Issue has the runs that decide its stage: the required checks of the head commit, and the push runs of the merge commit, and no other check, with each rung, its newest QA report, and the time of done", async () => {
  const db = seeded();
  const config = await configOf();
  const merge = "INSERT INTO workflow_run (source_id, github_repo, workflow, event, branch, commit_sha, state) VALUES";
  db.exec(`
    INSERT INTO required_check (pull_request_id, name) VALUES (2, 'title');
    INSERT INTO check_run (pull_request_id, commit_sha, name, state) VALUES (2, 'm2', 'nightly', 'failed');
    ${merge} ('7', 'GClunies/lander', 'release.yml', 'push', 'main', 'm2', 'passed'), ('8', 'GClunies/lander', 'audit.yml', 'schedule', 'main', 'm2', 'failed');
  `);
  expect(readIssueDetail(db, config, 1)).toMatchObject({ stage: { kind: "ci", failed: false }, newest: { ci: [{ kind: "check", name: "title", state: "missing" }], merge_runs: [], rungs: [] } });

  db.exec(`
    UPDATE pull_request SET state = 'merged', merge_sha = 'm2', push_runs_read = 1 WHERE id = 2;
    INSERT INTO signal (origin, source_id, step, observed_at, pull_request_id, fact, url) VALUES ('GitHub', 'pull_request:GClunies/lander#13:merged:m2', 'merged', 500, 2, 'PR 13 merged', 'u');
  `);
  const runs = [{ kind: "workflow", name: "release.yml", state: "passed" }] as const;
  expect(readIssueDetail(db, config, 1)).toMatchObject({ stage: { kind: "no-qa-rungs" }, newest: { merge_sha: "m2", merge_runs: runs, rungs: [], qa_at: null }, done_at: 500 });

  db.exec(`
    INSERT INTO rung (id, repo_id, name) VALUES (1, 1, 'prod'), (2, 1, 'dev'), (3, 1, 'staging');
    INSERT INTO deployment (rung_id, commit_sha) VALUES (2, 'm2'), (3, 'm2');
    INSERT INTO qa_run (work_id, rung_id, commit_sha, result, reported_at) VALUES (1, 2, 'm2', 'pass', 700);
  `);
  const rungs = [["dev", "passed"], ["staging", "running"], ["prod", "queued"]].map(([name, state]) => ({ kind: "rung", name, state }));
  expect(readIssueDetail(db, config, 1)).toMatchObject({ stage: { kind: "qa", rung: "staging" }, newest: { merge_runs: runs, rungs, qa_at: 700 }, done_at: null });
});

test("the detail of an Issue has the last end of its agent after an end by hand, and an Issue that is open keeps its blocker while its PR is open", async () => {
  const db = seeded();
  const config = await configOf();
  db.run("INSERT INTO blocked_by (issue_id, blocker_id) VALUES (1, 2)");
  expect(readIssueDetail(db, config, 1)).toMatchObject({ stage: { kind: "ci" }, blockers: ["#15"], ended: undefined });
  expect(endAgent(db, 1, null, true, 900)).toBe("ended");
  expect(readIssueDetail(db, config, 1)).toMatchObject({ agent_id: null, newest: null, ended: { reason: "by_hand", ended_at: 900 } });
});
