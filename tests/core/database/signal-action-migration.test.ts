import { expect, test } from "bun:test";
import { join } from "node:path";
import { undeliveredSignals } from "../../../src/core/agent.ts";
import { checkConfig } from "../../../src/core/config/load.ts";
import { connectDatabase, openDatabase } from "../../../src/core/database.ts";
import schema from "../../../src/core/schema.sql" with { type: "text" };
import { signalMessage } from "../../../src/telemetry/prompt.ts";
import { superviseAgents } from "../../../src/telemetry/supervise.ts";
import { pollIssues, sourceMarks } from "../../../src/telemetry/tracker/issues.ts";
import { fakeHarness } from "../../harness/fake.ts";
import { scratchFolder } from "../../scratch.ts";
import { fakeGitHub, githubComments } from "../../telemetry/fake-github.ts";
import { noLinear } from "../../telemetry/tracker/fake-linear.ts";
import { githubNode, openRead } from "../../telemetry/tracker/issues/given.ts";

const reply = "Read it, and answer with a change, a reply, or both, unless you wrote it";
const ask = "Ask the user how to go on";
const fix = "Find out why it failed, and get it to pass";
const afterMerge = "Find out why it failed, and run it again, open a fix PR, or ask the user";

// These signals predate the agent. The migration also keeps them for the board.
const history: readonly [source: string, fact: string, origin: string, action: string | null][] = [
  ["issue:linear:i1:1", "PD-1 is open", "Linear", null],
  ["issue:linear:i1:2", "PD-1 is closed", "Linear", ask],
  ["issue:linear:i1:3", "PD-1 is open", "Linear", ask],
  ["project:linear:p1:1", "Export changed", "Linear", null],
  ["parent:linear:i1:i2:added:1", "PD-1 has a parent", "Linear", null],
  ["blocked_by:linear:i1:i2:added:1", "PD-2 blocks PD-1", "Linear", "Do not start it before its blocker is done, and ask the user if you started it already"],
  ["blocked_by:linear:i1:i2:removed:2", "PD-2 no longer blocks PD-1", "Linear", null],
  ["blocked_by:linear:i1:i3:added:3", "PD-3 blocks PD-1", "Linear", null],
  ["pull_request:acme/data#12:closed:h1", "PR 12 closed", "GitHub", ask],
  ["review:r1:changes_requested", "Alice requested changes", "GitHub", reply],
  ["review:r2:approved", "Bob approved", "GitHub", null],
  ["check_run:acme/data#12:2:failed", "check `build` failed on the merge commit abcdef0", "GitHub", afterMerge],
  ["check_run:acme/data#12:3:failed", "check `lint` failed on PR 12", "GitHub", fix],
  ["thread:t1:open:1", "A thread is open", "GitHub", null],
  ["thread:t1:resolved:1", "A thread is resolved", "GitHub", null],
  ["thread:t2:open:1", "Another thread is open", "GitHub", null],
  ["thread:t1:open:2", "A thread is open", "GitHub", reply],
  ["deployment_status:d1", "the deployment of h1 to `test` failed", "GitHub", fix],
  ["deployment_status:d2", "the deployment of abcdef0 to `prod` failed with an error", "GitHub", afterMerge],
  ["deployment_status:d3", "the deployment of abcdef0 to `prod` passed", "GitHub", null],
  ["ready:1:2", "PD-1 is ready", "Lander", "Start it"],
  ["promote:1:abcdef01", "Promote to prod", "Lander", "Promote it"],
  ["promotion_work:1:1", "PR 13 carries PD-1", "Lander", "Get the promotion PR ready to merge, and open no second one"],
  ["deployment:1:abcdef01", "Live on prod", "Lander", "Run the QA, and report it with `lander qa report`"],
  ["qa_check:1", "QA passed", "Lander", "Nothing now: the next rung or the end of the work follows"],
  ["qa_check:2", "QA failed", "Lander", "Find the cause, and open a fix PR"],
  ["done:3:abcdef01", "PD-3 is done", "Lander", "When every Issue is done, run the after-merge steps, write the closing report, and end with `lander end https://linear.app/acme/issue/PD-1`, as the first prompt says"],
];

test("version 40 keeps the signals and their deliveries and gives the agent only the unfinished actions for the current head or merge", async () => {
  const home = scratchFolder("lander-db-");
  const path = join(home, "lander.db");
  await Bun.write(join(home, "data", ".lander.toml"), "rungs = []\n");
  const config = await checkConfig(join(home, "config.toml"), `[[repos]]\npath = "${join(home, "data")}"\n`);
  const [repo] = config.repos;
  if (repo === undefined) throw new Error("No Repo in the config.");
  const fake = fakeHarness();
  const { tab, session } = await fake.start({ folder: repo.path, command: config.harness[config.agent.harness].command, rexSession: "data", prompt: "Export" });
  const started = await session;
  const first = connectDatabase(path);
  const version = "PRAGMA user_version = 40;\n";
  first.exec("PRAGMA foreign_keys = ON");
  first.exec(schema.slice(0, schema.indexOf(version) + version.length));
  first.exec("INSERT INTO repo (id, name) VALUES (1, 'data')");
  first.run("INSERT INTO agent (id, repo_id, harness, session, block, folder, started_at) VALUES (1, 1, ?, ?, ?, ?, 10)", [config.agent.harness, started, tab.block, tab.folder]);
  first.exec(`
    INSERT INTO rung (id, repo_id, name) VALUES (1, 1, 'prod');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES
      (1, 1, 'linear', 'PD', 'i1', 'PD-1', 'Export', '', 'https://linear.app/acme/issue/PD-1', 'open'),
      (2, 1, 'linear', 'PD', 'i2', 'PD-2', 'Import', '', 'https://linear.app/acme/issue/PD-2', 'open'),
      (3, 1, 'linear', 'PD', 'i3', 'PD-3', 'Parse', '', 'https://linear.app/acme/issue/PD-3', 'open');
    INSERT INTO work (id, agent_id, issue_id) VALUES (1, 1, 1), (3, 1, 3);
    INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state, merge_sha) VALUES
      (1, 'acme/data', 12, 'change', 3, 1, 'h1', 1, 'merged', 'abcdef01');
    INSERT INTO workflow_run (source_id, github_repo, workflow, branch, commit_sha, state) VALUES
      ('11', 'acme/data', 'ci.yml', 'branch', 'old', 'failed'), ('12', 'acme/data', 'ci.yml', 'main', 'abcdef01', 'failed');
    INSERT INTO qa_run (id, work_id, rung_id, commit_sha, result, reported_at) VALUES (1, 3, 1, 'abcdef01', 'pass', 1), (2, 3, 1, 'old', 'pass', 2);
    INSERT INTO qa_check_run (qa_run_id, exit_code, ran_at) VALUES (1, 0, 2), (2, 1, 3);
  `);
  for (const [source, fact, origin] of history) {
    first.run("INSERT INTO signal (source_id, observed_at, issue_id, pull_request_id, fact, url, step) VALUES (?, 1, ?, ?, ?, 'u', 'qa')", [source, origin === "Linear" ? 1 : null, origin === "Linear" ? null : 1, fact]);
  }
  first.exec(`
    INSERT INTO signal (id, source_id, observed_at, issue_id, fact, url, step) VALUES
      (40, 'issue:linear:i1:4', 11, 1, 'PD-1 changed', 'u', 'opened'),
      (41, 'issue:linear:i1:gone:12', 12, 1, 'PD-1 is no longer open', 'u1', 'opened'),
      (42, 'issue:linear:i3:deleted', 13, 3, 'PD-3 was deleted', 'u3', 'opened');
    INSERT INTO signal (id, source_id, observed_at, pull_request_id, fact, url, step, wait_rung_id) VALUES
      (45, 'comment:c1:14', 14, 1, 'Alice commented', 'c', 'review', NULL),
      (46, 'base:acme/data#12:behind:old', 15, 1, 'PR 12 is behind. Update and push', 'p', 'pr', NULL),
      (47, 'mergeable:acme/data#12:old', 16, 1, 'PR 12 is mergeable. Ask the user. Record the answer', 'p', 'merged', NULL),
      (48, 'check_run:acme/data#12:1:failed', 17, 1, 'A check failed', 'https://github.com/acme/data/actions/runs/11/job/1', 'ci', NULL),
      (49, 'workflow_run:12:1:failed', 18, 1, 'A workflow failed', 'w', 'qa', NULL),
      (50, 'workflow_run:12:2:passed', 19, 1, 'A workflow passed', 'w', 'qa', NULL),
      (52, 'wait:1:abcdef01:1', 20, 1, 'Waiting for prod', 'p', 'qa', 1);
    INSERT INTO delivery (signal_id, agent_id, finished) VALUES (45, 1, 1), (52, 1, 0);
  `);
  const kept = (db: typeof first) => [
    db.query("SELECT id, observed_at, issue_id, pull_request_id, url, step, wait_rung_id FROM signal ORDER BY id").all(),
    db.query("SELECT * FROM delivery ORDER BY signal_id").all(),
  ];
  const before = kept(first);
  first.close();

  const db = openDatabase(path);
  expect(kept(db)).toEqual(before);
  expect(db.query("SELECT source_id, fact, origin, action FROM signal WHERE observed_at = 1 ORDER BY id").all()).toEqual(history.map(([source, fact, origin, action]) => ({ source_id: source.startsWith("deployment_status:") ? `${source}:1` : source, fact, origin, action })));
  expect(db.query("SELECT id, fact, action, head_sha FROM signal WHERE id BETWEEN 45 AND 50 ORDER BY id").all()).toEqual([
    { id: 45, fact: "Alice commented", action: reply, head_sha: null },
    { id: 46, fact: "PR 12 at old is behind", action: "Update and push", head_sha: "old" },
    { id: 47, fact: "PR 12 at old is mergeable", action: "Ask the user. Record the answer", head_sha: "old" },
    { id: 48, fact: "A check failed at old", action: fix, head_sha: "old" },
    { id: 49, fact: "A workflow failed", action: afterMerge, head_sha: null },
    { id: 50, fact: "A workflow passed", action: null, head_sha: null },
  ]);
  const refused = expect.objectContaining({ code: "SQLITE_CONSTRAINT_CHECK" });
  expect(() => db.run("UPDATE signal SET origin = 'Other'")).toThrow(refused);
  expect(() => db.run("UPDATE signal SET action = ''")).toThrow(refused);
  expect(() => db.run("INSERT INTO signal (source_id, observed_at, fact, url, step) VALUES ('s', 1, 'f', 'u', 'ci')")).toThrow(expect.objectContaining({ code: "SQLITE_CONSTRAINT_NOTNULL" }));
  const warnings: string[] = [];
  const control = { db, config, home, adapterFor: () => fake, faultsOf: async () => [], github: fakeGitHub(() => undefined).github, now: () => 30, closeTab: async () => undefined };
  const telemetry = superviseAgents(control, (message) => warnings.push(message), undefined, true, () => undefined, control.closeTab);
  telemetry.reconcile();
  await Bun.sleep(0);
  await telemetry.stop().ended;
  expect(warnings).toEqual([]);
  expect(fake.prompts(started).slice(1)).toEqual([`[Lander] Automatic message, not from the user.

Signal 41 from Linear, for PD-1: PD-1 is no longer open.
Do: Ask the user how to go on.
Link: u1

Signal 49 from GitHub, for PD-3: A workflow failed.
Do: Find out why it failed, and run it again, open a fix PR, or ask the user.
Link: w

Signal 52 from Lander, for PD-3: Waiting for prod. (can be a repeat: telemetry stopped during its delivery)
Do: Check why, and tell the user only when something looks wrong.
Link: p`]);
  expect(db.query("SELECT signal_id FROM delivery WHERE finished = 1 ORDER BY signal_id").all()).toEqual([{ signal_id: 41 }, { signal_id: 45 }, { signal_id: 49 }, { signal_id: 52 }]);
  db.close();
});

test("the upgrade scopes failures by the deployment and check history and names the current head in pending messages", () => {
  const db = connectDatabase(":memory:");
  const version = "PRAGMA user_version = 40;";
  const end = schema.indexOf(version) + version.length;
  db.exec(schema.slice(0, end));
  db.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO agent (id, repo_id, harness, block, folder, started_at) VALUES (1, 1, 'fake', 'block', '/agent', 1);
    INSERT INTO work (id, agent_id, request) VALUES (1, 1, 'Export');
    INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state)
      VALUES (1, 'acme/data', 12, 'change', 1, 1, '123456789', 1, 'open');
    INSERT INTO github_deployment (source_id, github_repo, environment, commit_sha, state) VALUES ('d', 'acme/data', 'dev', 'abcdef012', 'failure');
    INSERT INTO check_run (pull_request_id, name, commit_sha, state) VALUES (1, 'external', 'abcdef012', 'failed'), (1, 'lint', '123456789', 'failed');
    INSERT INTO signal (source_id, observed_at, pull_request_id, fact, url, step) VALUES
      ('deployment_status:d1', 2, 1, 'the deployment of abcdef0 to \`dev\` failed', 'p', 'qa'),
      ('check_run:acme/data#12:1:failed', 2, 1, 'check \`external\` failed on PR 12', 'c', 'ci'),
      ('check_run:acme/data#12:2:failed', 3, 1, 'check \`lint\` failed on PR 12', 'c', 'ci'),
      ('mergeable:acme/data#12:123456789', 4, 1, 'PR 12 is mergeable. Ask the user', 'p', 'merged'),
      ('base:acme/data#12:behind:123456789', 5, 1, 'PR 12 is behind main. Update and push', 'p', 'pr');
  `);
  db.exec(schema.slice(end));
  expect(undeliveredSignals(db, 1).map(({ id }) => id)).toEqual([3]);
  db.run("UPDATE check_run SET state = 'passed' WHERE name = 'lint'");
  expect(signalMessage(undeliveredSignals(db, 1))).toContain("Signal 4 from GitHub, for your request: PR 12 at 1234567 is mergeable.\nDo: Ask the user.");
  db.run("UPDATE pull_request SET base_branch = 'main', merge_verdict = 'behind', merge_verdict_sha = head_sha");
  expect(signalMessage(undeliveredSignals(db, 1))).toBe(`[Lander] Automatic message, not from the user.

Signal 3 from GitHub, for your request: check \`lint\` failed on PR 12 at 1234567.
Do: Find out why it failed, and get it to pass.
Link: c

Signal 5 from GitHub, for your request: PR 12 at 1234567 is behind main.
Do: Update and push.
Link: p`);
  db.close();
});

test("the first GitHub poll restores only pending version 40 edits with a unique revision", async () => {
  const db = connectDatabase(":memory:");
  const version = "PRAGMA user_version = 40;";
  const end = schema.indexOf(version) + version.length;
  db.exec(schema.slice(0, end));
  const issue = githubNode("acme/data", 1);
  db.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO agent (id, repo_id, harness, block, folder, started_at) VALUES (1, 1, 'fake', 'block', '/agent', 1);
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state)
      VALUES (1, 1, 'github', 'acme/data', '${issue.id}', '#1', '${issue.title}', '', '${issue.url}', 'open');
    INSERT INTO work (agent_id, issue_id) VALUES (1, 1);
  `);
  const time = (second: number) => `2026-12-17T00:00:0${second}Z`;
  for (const [index, second] of [1, 2, 3, 4, 4, 5].entries()) {
    db.run("INSERT INTO signal (source_id, observed_at, issue_id, fact, url, step) VALUES (?, ?, 1, '#1 changed', 'u', 'opened')", [`issue:github:${issue.id}:${time(second)}:${index}`, index + 2]);
  }
  db.exec("INSERT INTO delivery (signal_id, agent_id, finished) VALUES (2, 1, 0), (5, 1, 1), (6, 1, 1)");
  db.exec(schema.slice(end));
  let reads = 0;
  const fake = fakeGitHub((request, query) => {
    if (request.startsWith("GET ")) return [];
    if (query.includes("states: [OPEN]")) return openRead([issue]);
    if (query.includes("userContentEdits") || query.includes("RENAMED_TITLE_EVENT")) {
      reads++;
      const times = query.includes("userContentEdits") ? [1, 4, 5] : [2];
      return { data: { node: { id: issue.id, edits: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: times.map((second) => ({ at: time(second) })) } } } };
    }
    return githubComments(request);
  });
  const poll = () => pollIssues(db, { github: fake.github, linear: noLinear }, [{ name: "data", github: ["acme/data"], linear: [] }], sourceMarks(), fake.failed, () => 10);
  await poll();
  expect(fake.failures).toEqual([]);
  expect(signalMessage(undeliveredSignals(db, 1))).toBe(`[Lander] Automatic message, not from the user.

Signal 1 from GitHub, for #1: the body of #1 changed.
Do: Read the Issue again, and check that the change still meets it.
Link: u

Signal 2 from GitHub, for #1: the title of #1 changed. (can be a repeat: telemetry stopped during its delivery)
Do: Read the Issue again, and check that the change still meets it.
Link: u`);
  const firstRead = reads;
  await poll();
  expect(reads).toBe(firstRead);
  db.close();
});
