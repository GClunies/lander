import { expect, test } from "bun:test";
import { join } from "node:path";
import { endingAgents, readAgents } from "../../../src/core/agent.ts";
import { checkConfig } from "../../../src/core/config/load.ts";
import { dataFolder } from "../../../src/core/database.ts";
import { deletedIssueSignal, pullSourceId, recordSignal } from "../../../src/core/signal.ts";
import { readWork } from "../../../src/core/work.ts";
import type { RexBlockId } from "../../../src/harness/contract.ts";
import { endAbandonedAgents, prepareEnd } from "../../../src/telemetry/end.ts";
import type { Notification } from "../../../src/telemetry/notify.ts";
import { superviseAgents } from "../../../src/telemetry/supervise.ts";
import { pollIssues, sourceMarks } from "../../../src/telemetry/tracker/issues.ts";
import { fakeGitHub, githubComments } from "../fake-github.ts";
import { noLinear } from "../tracker/fake-linear.ts";
import { githubNode, openRead } from "../tracker/issues/given.ts";
import { billing, epochDays, metricsOf, row, scene, startAgent } from "../scene.ts";

const git = ["-c", "user.name=lander", "-c", "user.email=lander@example.invalid"];

/**
 * A scene whose Repo has `origin/HEAD` at its first commit and an agent of #14 with one commit on its branch, and a close of a tab that
 * records each tab that it closes, or fails when `failing` holds.
 */
async function ended(world: Awaited<ReturnType<typeof scene>>) {
  const agent = await startAgent(world.control, { kind: "issue", reference: "#14" });
  const folder = join(dataFolder(world.home), "worktrees", "data", "14");
  await Bun.$`git -C ${folder} ${git} commit -q --allow-empty -m ${"Write the agent row"}`;
  const sha = (await Bun.$`git -C ${folder} rev-parse --short HEAD`.text()).trim();
  const closed: RexBlockId[] = [];
  const close = { failing: false };
  const closeTab = async (block: RexBlockId) => {
    if (close.failing) throw new Error("Rex is not running.");
    closed.push(block);
  };
  const notifications: Notification[] = [];
  const warnings: string[] = [];
  const endAll = (readFailed = false) => endAbandonedAgents(world.control, readFailed, closeTab, async (notification) => void notifications.push(notification), (message) => warnings.push(message));
  return { ...world, agent, folder, sha, closed, close, closeTab, notifications, warnings, endAll };
}

/** The Issues and requests done, given up, and running in the total row of the harness of the scene in `lander metrics`. */
const outcomeOf = (world: Pick<Awaited<ReturnType<typeof scene>>, "db" | "control">) => row(metricsOf(world, epochDays, 2_000).out, "Outcome", "flywheel", "total").slice(2);

/** The agents that run, the rows of each agent and of its work, and each end record without its ID. */
function rowsOf({ db, control }: Pick<Awaited<ReturnType<typeof scene>>, "db" | "control">) {
  return {
    running: readAgents(db, control.config).map(({ id }) => id),
    agents: db.query("SELECT id FROM agent").all(),
    work: db.query("SELECT id FROM work").all(),
    ends: db.query<{ agent_id: number; issue_id: number; ended_at: number; reason: string }, []>("SELECT agent_id, issue_id, ended_at, reason FROM agent_end ORDER BY issue_id").all(),
    broken: db.query("PRAGMA foreign_key_check").all(),
  };
}

test("a closed Issue with an open unmerged PR keeps its agent and delivers the ask-the-user signal", async () => {
  const world = await ended(await scene("", "rungs = []\n", ["acme/data"]));
  const { db, control, endAll, fake, agent, closeTab } = world;
  db.run("UPDATE issue SET state = 'open' WHERE id = 1");
  db.run(
    "INSERT INTO pull_request (github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state) VALUES ('acme/data', 12, 'change', 1, 1000, 'h1', 1000, 'open')",
  );
  const issue = githubNode("acme/data", 14, { id: "i14", state: "CLOSED", title: "One agent for one Issue", body: "## Acceptance criteria\n\n- [ ] A start writes one agent row." });
  const github = fakeGitHub((request) => {
    if (request.startsWith("GET /repos/")) return [];
    if (request.startsWith('POST /graphql {"owner":')) return openRead([]);
    if (request.startsWith('POST /graphql {"ids":')) return { data: { nodes: [issue] } };
    return githubComments(request);
  });
  await pollIssues(db, { github: github.github, linear: noLinear }, control.config.repos, sourceMarks(), github.failed, control.now);
  expect(github.failures).toEqual([]);
  await endAll();
  const telemetry = superviseAgents(control, () => undefined, undefined, true, () => undefined, closeTab);
  telemetry.reconcile();
  await Bun.sleep(30);
  await telemetry.stop().ended;
  expect(fake.prompts(agent.agent.session)[1]).toContain("#14 is closed.\nDo: Ask the user how to go on.");
  await endAll();
  expect(rowsOf(world).running).toEqual([agent.id]);
});

test("a poll ends the agent of a closed Issue with no PR: it closes the tab, keeps the branch, writes one end record, keeps the agent row and removes its work, the Issue leaves the work, and lander metrics shows it given up", async () => {
  const world = await ended(await scene());
  const { db, control, agent, folder, sha, closed, notifications, endAll } = world;
  await endAll();
  expect(closed).toEqual([]);
  db.run("UPDATE issue SET state = 'closed' WHERE id = 1");
  await endAll();
  expect(closed).toEqual([agent.agent.block]);
  expect(rowsOf(world)).toEqual({ running: [], agents: [{ id: agent.id }], work: [], ends: [{ agent_id: agent.id, issue_id: 1, ended_at: 1_000, reason: "closed" }], broken: [] });
  // The end keeps the worktree and the branch, so no cleanup of a done end waits for the agent.
  expect(endingAgents(db)).toEqual([]);
  expect(readWork(db, control.config).issues).toEqual([]);
  expect(outcomeOf(world)).toEqual(["0", "1", "0"]);
  const message = `#14 closed with no PR of the agent. Lander closed its Rex tab. Lander keeps its branch lander/14 in ${folder}, which has 1 commit that is not on origin/HEAD: ${sha} Write the agent row.`;
  expect(notifications).toEqual([{ title: `Lander: agent ${agent.id} ended`, message }]);
  expect((await Bun.$`git -C ${world.repo} log --format=%s lander/14 -1`.text()).trim()).toBe("Write the agent row");
  await endAll();
  expect(rowsOf(world).ends).toHaveLength(1);
});

test("a deleted Issue gives the reason deleted, and an agent with a PR stays after its Issue closes", async () => {
  const world = await ended(await scene());
  const { db, endAll } = world;
  db.run("UPDATE issue SET state = 'closed' WHERE id = 1");
  db.run("INSERT INTO pull_request (github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state) VALUES ('acme/data', 12, 'change', 1, 1, 'h', 1, 'open')");
  await endAll();
  expect(rowsOf(world).running).toHaveLength(1);
  db.run("DELETE FROM pull_request");
  recordSignal(db, { origin: "GitHub", action: "Ask the user how to go on", source_id: deletedIssueSignal("github", "i14"), observed_at: 1, pull_request_id: null, issue_id: 1, fact: "#14 was deleted", url: "https://github.com/acme/data/issues/14", step: "opened" });
  await endAll();
  expect(rowsOf(world).ends).toEqual([{ agent_id: world.agent.id, issue_id: 1, ended_at: 1_000, reason: "deleted" }]);
  expect(world.notifications[0]?.message).toStartWith("#14 was deleted with no PR of the agent.");
});

test("a close that fails keeps the agent with a warning, and the next poll ends it", async () => {
  const world = await ended(await scene());
  const { db, close, endAll, warnings } = world;
  db.run("UPDATE issue SET state = 'closed' WHERE id = 1");
  close.failing = true;
  await endAll();
  expect(rowsOf(world).running).toHaveLength(1);
  expect(warnings).toEqual([`Lander could not end agent ${world.agent.id}, and the next poll tries again. Error: Lander could not close the tab of agent ${world.agent.id}, so it keeps the agent. Error: Rex is not running.`]);
  close.failing = false;
  await endAll();
  expect(rowsOf(world).running).toEqual([]);
});

test("an end in the quiet time sends no notification", async () => {
  const world = await ended(await scene('[notifications]\nquiet_time = "00:00-23:59"\n'));
  world.db.run("UPDATE issue SET state = 'closed' WHERE id = 1");
  await world.endAll();
  expect(rowsOf(world).running).toEqual([]);
  expect(world.notifications).toEqual([]);
});

test("an agent of a Repo that left the config does not end by itself", async () => {
  const world = await ended(await scene());
  world.db.run("UPDATE issue SET state = 'closed' WHERE id = 1");
  const other = join(world.home, "repos", "other");
  await Bun.write(join(other, ".lander.toml"), "rungs = []\n");
  const config = await checkConfig(join(world.home, "config.toml"), `[[repos]]\npath = "${other}"\n`);
  await endAbandonedAgents({ ...world.control, config }, false, world.closeTab, async () => undefined, () => undefined);
  expect(rowsOf(world).running).toHaveLength(1);
});

test("an end by hand asks a question that names the commits, and the yes writes one end record by hand and keeps the agent row, so the open Issue shows given up, is ready again, and starts a new agent", async () => {
  const world = await ended(await scene());
  const { db, control, agent, folder, sha, closed, closeTab } = world;
  const { question, end } = await prepareEnd(control, agent.id, closeTab);
  const kept = `Lander keeps its branch lander/14 in ${folder}, which has 1 commit that is not on origin/HEAD: ${sha} Write the agent row.`;
  expect(question).toBe(`End agent ${agent.id} of #14? Lander closes its Rex tab, which ends its session. ${kept}`);
  expect(rowsOf(world).running).toHaveLength(1);
  expect(await end()).toBe(`Ended agent ${agent.id} of #14. ${kept}`);
  expect(closed).toEqual([agent.agent.block]);
  expect(rowsOf(world)).toEqual({ running: [], agents: [{ id: agent.id }], work: [], ends: [{ agent_id: agent.id, issue_id: 1, ended_at: 1_000, reason: "by_hand" }], broken: [] });
  expect(endingAgents(db)).toEqual([]);
  expect(readWork(db, control.config).issues.map(({ key, stage, agent_id }) => ({ key, stage, agent_id }))).toEqual([
    { key: "#14", stage: { kind: "ready", reason: "no agent yet" }, agent_id: null },
  ]);
  expect(outcomeOf(world)).toEqual(["0", "1", "0"]);
  expect(await end()).toBe(`Agent ${agent.id} ended already.`);
  await expect(prepareEnd(control, agent.id, closeTab)).rejects.toThrow(`Agent ${agent.id} runs on no Issue, so Lander cannot end it.`);
  const next = await startAgent(control, { kind: "issue", reference: "#14" });
  expect([next.id, rowsOf(world).running, rowsOf(world).agents]).toEqual([agent.id + 1, [agent.id + 1], [{ id: agent.id }, { id: agent.id + 1 }]]);
  expect(outcomeOf(world)).toEqual(["0", "1", "1"]);
});

test("an end by hand of an agent with a PR removes the PR and its facts with the agent, and a branch with no new commit says so", async () => {
  const world = await scene();
  const agent = await startAgent(world.control, { kind: "issue", reference: "#14" });
  world.db.run("INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state) VALUES (1, 'acme/data', 12, 'change', 1, 1, 'h', 1, 'open')");
  world.db.run("INSERT INTO check_run (pull_request_id, commit_sha, name, state) VALUES (1, 'h', 'test', 'running')");
  const { question, end } = await prepareEnd(world.control, agent.id, async () => undefined);
  expect(question).toEndWith(`Lander keeps its branch lander/14 in ${join(dataFolder(world.home), "worktrees", "data", "14")}, which has no commit that is not on origin/HEAD.`);
  await end();
  expect(world.db.query("SELECT count(*) AS count FROM pull_request").get()).toEqual({ count: 0 });
  expect(world.db.query("SELECT count(*) AS count FROM check_run").get()).toEqual({ count: 0 });
  expect(rowsOf(world).broken).toEqual([]);
});

test("the end of an agent of a Project names each of its Issues and writes one end record for each, with the reason of each, and lander metrics shows each Issue given up", async () => {
  const world = await billing("", false);
  const agent = await startAgent(world.control, { kind: "project", reference: "Billing", repo: undefined });
  world.db.run("UPDATE issue SET state = 'closed' WHERE id IN (21, 22)");
  recordSignal(world.db, { origin: "GitHub", action: "Ask the user how to go on", source_id: deletedIssueSignal("github", "i22"), observed_at: 1, pull_request_id: null, issue_id: 22, fact: "#22 was deleted", url: "https://github.com/acme/data/issues/22", step: "opened" });
  const notifications: Notification[] = [];
  const endAll = () => endAbandonedAgents(world.control, false, async () => undefined, async (notification) => void notifications.push(notification), () => undefined);
  await endAll();
  expect(rowsOf(world).running).toHaveLength(1);
  world.db.run("UPDATE issue SET state = 'closed' WHERE id = 23");
  await endAll();
  expect(rowsOf(world).ends.map(({ issue_id, reason }) => ({ issue_id, reason }))).toEqual([
    { issue_id: 21, reason: "closed" },
    { issue_id: 22, reason: "deleted" },
    { issue_id: 23, reason: "closed" },
  ]);
  expect(notifications[0]?.message).toStartWith(`#21 closed, #22 was deleted, #23 closed with no PR of the agent.`);
  expect(notifications[0]?.title).toBe(`Lander: agent ${agent.id} ended`);
  expect(outcomeOf(world)).toEqual(["0", "3", "0"]);
});

test("lander metrics counts an Issue of a Project done at its merge while its agent runs, and an end by hand of the agent keeps it done and gives up each other Issue", async () => {
  const world = await billing("", false);
  const agent = await startAgent(world.control, { kind: "project", reference: "Billing", repo: undefined });
  world.db.run(
    "INSERT INTO pull_request (github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state, merge_sha, merged_at, push_runs_read) VALUES ('acme/data', 12, 'change', (SELECT id FROM work WHERE issue_id = 21), 1000, 'h', 1000, 'merged', 'm', 1500, 1)",
  );
  // Telemetry writes the signal of the merge with its row, and the done time is when it saw the merge.
  const merge = { origin: "GitHub", action: null, pull_request_id: 1, issue_id: null, fact: "PR 12 merged as m", url: "https://github.com/acme/data/pull/12", step: "merged" } as const;
  recordSignal(world.db, { ...merge, source_id: pullSourceId("acme/data", 12, "merged", "m"), observed_at: 1_500 });
  world.db.exec(`
    INSERT INTO pull_request (github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state, merge_sha, merged_at, push_runs_read)
      VALUES ('acme/data', 13, 'change', (SELECT id FROM work WHERE issue_id = 22), 1000, 'h2', 1000, 'merged', 'm2', 1500, 1);
    INSERT INTO workflow_run (source_id, github_repo, workflow, event, branch, commit_sha, state) VALUES ('17', 'acme/data', 'release.yml', 'push', 'main', 'm2', 'failed');
  `);
  recordSignal(world.db, { ...merge, pull_request_id: 2, source_id: pullSourceId("acme/data", 13, "merged", "m2"), observed_at: 1_500, fact: "PR 13 merged as m2", url: "https://github.com/acme/data/pull/13" });
  expect(outcomeOf(world)).toEqual(["1", "0", "2"]);
  await (await prepareEnd(world.control, agent.id, async () => undefined)).end();
  expect(world.db.query("SELECT issue_id, reason, done_at FROM agent_end ORDER BY issue_id").all()).toEqual([
    { issue_id: 21, reason: "by_hand", done_at: 1_500 },
    { issue_id: 22, reason: "by_hand", done_at: null },
    { issue_id: 23, reason: "by_hand", done_at: null },
  ]);
  expect(outcomeOf(world)).toEqual(["1", "2", "0"]);
  expect(world.db.query("SELECT issue_id FROM work").all()).toEqual([{ issue_id: 22 }]);
  expect(rowsOf(world)).toMatchObject({ running: [], broken: [] });
  world.db.run("UPDATE workflow_run SET state = 'passed', attempt = 2");
  expect(outcomeOf(world)).toEqual(["1", "2", "0"]);
});

test("an end by hand of an agent with no Issue fails with the reason", async () => {
  const world = await scene();
  const agent = await startAgent(world.control, { kind: "request", repo: "data", text: "Fix the typo" });
  expect(prepareEnd(world.control, agent.id, async () => undefined)).rejects.toThrow(`Agent ${agent.id} runs on no Issue, so Lander cannot end it.`);
});

test("a poll whose read of Issues or PRs failed ends no agent, and the next poll with no failed read ends it", async () => {
  const world = await ended(await scene());
  world.db.run("UPDATE issue SET state = 'closed' WHERE id = 1");
  await world.endAll(true);
  expect(rowsOf(world).running).toHaveLength(1);
  expect(world.closed).toEqual([]);
  await world.endAll();
  expect(rowsOf(world).running).toEqual([]);
});

test("an end whose agent a resume moved to a new tab during the close closes the new tab too, and then ends the agent", async () => {
  const world = await ended(await scene());
  const { db, control, agent } = world;
  const closed: string[] = [];
  const resumed = "block:resumed" as RexBlockId;
  const closeTab = async (block: RexBlockId) => {
    closed.push(block);
    // A resume of telemetry in another process moves the agent to a new tab after the close of the first.
    if (closed.length === 1) db.run("UPDATE agent SET block = ? WHERE id = ?", [resumed, agent.id]);
  };
  const { end } = await prepareEnd(control, agent.id, closeTab);
  await end();
  expect(closed).toEqual([agent.agent.block, resumed]);
  expect(rowsOf(world)).toMatchObject({ running: [], agents: [{ id: agent.id }], ends: [{ reason: "by_hand" }], broken: [] });
});
