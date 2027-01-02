import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { endAsDone, moveAgent, readAgentEnd, readAgents, undeliveredSignals } from "../../../src/core/agent.ts";
import { openDatabase } from "../../../src/core/database.ts";
import { recordDoneFacts } from "../../../src/core/done.ts";
import { pullSourceId, recordSignal } from "../../../src/core/signal.ts";
import { readWork } from "../../../src/core/work.ts";
import type { RexBlockId } from "../../../src/harness/contract.ts";
import type { Notification } from "../../../src/telemetry/notify.ts";
import { signalMessage } from "../../../src/telemetry/prompt.ts";
import { superviseAgents } from "../../../src/telemetry/supervise.ts";
import { afterMerge, mergedPull } from "../fake-github.ts";
import { scene, startAgent } from "../scene.ts";

const git = ["-c", "user.name=lander", "-c", "user.email=lander@example.invalid"];

async function until(done: () => boolean): Promise<void> {
  for (const deadline = Date.now() + 5_000; !done(); await Bun.sleep(5)) {
    if (Date.now() > deadline) throw new Error("The condition did not hold in 5 seconds.");
  }
}

/** A dev rung that is live when main contains the commit, with no promotion, and QA with the skill of the harness. */
const devRung = '[[rungs]]\nname = "dev"\nlive = [{ kind = "branch", branch = "main" }]\npromote = { kind = "none" }\n';

/**
 * A scene with an agent for #14 that started at the time 1000, its PR 12 open with a running check, and telemetry at the time of `clock`, 2500, that supervises it, with a
 * close of a tab that records each tab that it closes, and each notification that it sends. The worktree holds a commit that is on no other branch, as after a squash merge,
 * and an untracked, a modified, and an ignored file. With `prefixAfterStart`, telemetry runs with that `agent.branch_prefix`, as after a change of the
 * config after the start.
 */
async function supervised(landerToml = "rungs = []\n", prefixAfterStart?: string) {
  const world = await scene("", landerToml);
  const { id, agent } = await startAgent(world.control, { kind: "issue", reference: "#14" });
  const { config } = world.control;
  const later = prefixAfterStart === undefined ? config : { ...config, agent: { ...config.agent, branch_prefix: prefixAfterStart } };
  const folder = agent.folder;
  await Bun.write(join(folder, ".gitignore"), "dist/\n");
  await Bun.$`git -C ${folder} add .gitignore && git -C ${folder} ${git} commit -q -m ${"Ignore dist"}`;
  await Bun.write(join(folder, ".gitignore"), "dist/\nbuild/\n");
  await Bun.write(join(folder, "notes.txt"), "untracked\n");
  await Bun.write(join(folder, "dist", "lander"), "ignored\n");
  world.db.run(
    "INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state) VALUES (1, 'acme/data', 12, 'change', (SELECT id FROM work WHERE agent_id = ?), 1500, 'h1', 1500, 'open')",
    [id],
  );
  world.db.run("INSERT INTO check_run (pull_request_id, commit_sha, name, state) VALUES (1, 'h1', 'test', 'running')");
  const closed: RexBlockId[] = [];
  const warnings: string[] = [];
  const notifications: Notification[] = [];
  const notify = async (notification: Notification) => void notifications.push(notification);
  const clock = { now: 2_500 };
  const telemetry = superviseAgents({ ...world.control, config: later, now: () => clock.now }, (message) => warnings.push(message), notify, true, () => undefined, async (block) => void closed.push(block));
  const signal = (source: string, observed_at: number, fact: string) =>
    recordSignal(world.db, { source_id: source, observed_at, pull_request_id: 1, issue_id: null, origin: "GitHub", fact, action: "Read it, and answer with a change, a reply, or both, unless you wrote it", url: `https://github.com/acme/data/${source}`, step: "review" });
  /** GitHub merges PR 12 as the commit m1, and a poll of telemetry sees it at the time 2000. */
  const merge = () => {
    world.db.run("UPDATE pull_request SET state = 'merged', merge_sha = 'm1', push_runs_read = 1 WHERE id = 1");
    recordSignal(world.db, { source_id: pullSourceId("acme/data", 12, "merged", "m1"), observed_at: 2_000, pull_request_id: 1, issue_id: null, origin: "GitHub", fact: "PR 12 merged as m1", action: null, url: "https://github.com/acme/data/pull/12", step: "merged" });
  };
  const facts = () => world.fake.prompts(agent.session).slice(1);
  /** Whether telemetry wrote the time of the cleanup, which it writes after the last step of the cleanup. */
  const cleaned = () => (world.db.query<{ cleaned_at: number | null }, []>("SELECT cleaned_at FROM agent_end").get()?.cleaned_at ?? null) !== null;
  const branches = async () => (await Bun.$`git -C ${world.repo} branch ${"--format=%(refname:short)"}`.text()).trim().split("\n");
  telemetry.reconcile();
  await Bun.sleep(20);
  return { ...world, id, agent, folder, telemetry, clock, closed, warnings, notifications, signal, merge, facts, cleaned, branches };
}

test("an agent that started before a change of the branch prefix ends with its done end, and the cleanup deletes the branch that it started on", async () => {
  const { db, id, folder, telemetry, merge, facts, cleaned, branches } = await supervised("rungs = []\n", "gclunies/");
  merge();
  telemetry.reconcile();
  await until(() => facts().length === 1);
  endAsDone(db, id, "Done\nLanded: PR 12.\nLeft for you: nothing.", 3_000);
  telemetry.reconcile();
  await until(cleaned);
  expect(existsSync(folder)).toBe(false);
  expect(await branches()).toEqual(["main"]);
});

test("in a Repo with no rungs, the agent gets only one done signal at merge, runs and gets signals until its done end, and then its tab closes, its worktree goes with each of its files, its branch is deleted, and its rows stay", async () => {
  const { db, control, id, agent, folder, telemetry, closed, warnings, signal, merge, facts, cleaned, branches } = await supervised();
  merge();
  telemetry.reconcile();
  await until(() => facts().length === 1);
  expect(facts()).toEqual([
    [
      "[Lander] Automatic message, not from the user.",
      "",
      "Signal 2 from Lander, for #14: #14 is done: PR 12 merged, and the Repo has no QA rungs.",
      "Do: Run the after-merge steps, write the closing report, and end with `lander end https://github.com/acme/data/issues/14`, as the first prompt says.",
      "Link: https://github.com/acme/data/pull/12",
    ].join("\n"),
  ]);
  telemetry.reconcile();
  await Bun.sleep(50);
  expect(facts()).toHaveLength(1);

  // The work is final, and the agent still runs: it gets each new signal, and the board keeps its line.
  signal("comment", 2_600, "alice commented on PR 12");
  telemetry.reconcile();
  await until(() => facts().length === 2);
  expect(readAgents(db, control.config).map((row) => row.id)).toEqual([id]);

  // A tag with the name of the branch makes git name the branch heads/lander/14 in its short form, and the cleanup still deletes the branch.
  await Bun.$`git -C ${folder} tag lander/14`;
  endAsDone(db, id, "Done\nLanded: PR 12.\nLeft for you: nothing.", 3_000);
  signal("late", 3_100, "bob commented on PR 12");
  telemetry.reconcile();
  await until(() => closed.length === 1);
  expect(closed).toEqual([agent.block]);
  await until(cleaned);
  expect(existsSync(folder)).toBe(false);
  expect(await branches()).not.toContain("lander/14");
  expect(db.query("SELECT agent_id, reason, cleaned_at FROM agent_end").all()).toEqual([{ agent_id: id, reason: "done", cleaned_at: 2_500 }]);
  expect(facts()).toHaveLength(2);
  expect(readAgents(db, control.config)).toEqual([]);
  expect(warnings).toEqual([]);

  // The rows of the work stay: the merged PR, its checks, and its signals, and the end keeps the closing report.
  expect(db.query("SELECT number, state FROM pull_request").all()).toEqual([{ number: 12, state: "merged" }]);
  expect(db.query("SELECT name, state FROM check_run").all()).toEqual([{ name: "test", state: "running" }]);
  expect(readWork(db, control.config).issues.map((issue) => [issue.key, issue.stage.kind, issue.agent_id])).toEqual([["#14", "no-qa-rungs", id]]);
  expect(readAgentEnd(db, id)).toMatchObject({ reason: "done", report: "Done\nLanded: PR 12.\nLeft for you: nothing." });

  // The cleanup runs one time.
  telemetry.reconcile();
  await Bun.sleep(50);
  expect(closed).toHaveLength(1);
  telemetry.stop();
});

test("a replay of a merge whose release failed: the Issue is not done and its agent cannot end while a workflow run of the merge runs or failed, the agent gets the failure and is stuck only then, and after a new attempt passes it gets one done fact", async () => {
  const { db, fake, id, agent, telemetry, clock, notifications, facts } = await supervised();
  const world: Parameters<typeof afterMerge>[0] = { runs: [{ id: 1, file: "ci.yml", event: "push", progress: "in_progress" }], checks: [{ id: 1, name: "checks", progress: "in_progress" }] };
  const github = afterMerge(world);
  /** One poll after the merge, with the reconcile after it, and the facts the agent has received. */
  const poll = async (seconds: number) => {
    clock.now = mergedPull.merged_at + seconds * 1_000;
    await github.poll(db, clock.now);
    telemetry.reconcile();
    await Bun.sleep(50);
    return facts().flatMap((message) => message.split("\n").filter((line) => line.startsWith("Signal ")).map((line) => line.split("for #14: ")[1]));
  };
  const end = () => endAsDone(db, id, "Done", 3_000);
  const refusal = (reason: string) => `Agent 1 cannot end, because its work is not done. #14 is not done yet: ${reason}. End after the done fact of each Issue or request.`;
  fake.report(agent, { kind: "idle" });

  // The merge started ci.yml, and its checks run.
  expect(await poll(10)).toEqual([]);
  expect(await poll(70)).toEqual([]);
  expect(end).toThrow(refusal("waiting for CI on the merge commit: workflow `.github/workflows/ci.yml` is running"));
  expect(notifications).toEqual([]);

  // The checks passed, and the release failed.
  world.checks = [{ id: 1, name: "checks", progress: "success" }, { id: 2, name: "release", progress: "failure" }];
  world.runs = [{ id: 1, file: "ci.yml", event: "push", progress: "failure" }];
  const failed = ["check `release` failed on the merge commit bbbbbbb of PR 12.", "workflow `.github/workflows/ci.yml` failed on `main` at bbbbbbb."];
  expect(await poll(100)).toEqual(failed);
  expect(end).toThrow(refusal("workflow `.github/workflows/ci.yml` failed on the merge commit"));
  expect(notifications.map(({ message }) => message)).toEqual(["#14 One agent for one Issue. It is stuck: its turn ended, and only you can move it. Press t on the board to go to its tab."]);

  // The second attempt passes between two polls.
  world.checks = [{ id: 1, name: "checks", progress: "success" }, { id: 3, name: "release", progress: "success" }];
  world.runs = [{ id: 1, file: "ci.yml", event: "push", attempt: 2, progress: "success" }];
  const done = [...failed, "#14 is done: PR 12 merged, and the Repo has no QA rungs."];
  expect(await poll(130)).toEqual(done);
  expect(await poll(160)).toEqual(done);
  expect(github.warnings).toEqual([]);
  end();
  telemetry.stop();
});

test("an idle agent whose work is done works until it has its done fact, and then needs the user, so telemetry sends one notification that it is stuck", async () => {
  const { fake, agent, telemetry, notifications, merge, facts } = await supervised();
  fake.report(agent, { kind: "idle" });
  await Bun.sleep(50);
  expect(notifications).toEqual([]);
  merge();
  telemetry.reconcile();
  await until(() => facts().length === 1);
  // The turn of the done fact ends, and then the agent waits for the user.
  await until(() => notifications.length === 1);
  expect(notifications).toEqual([
    { title: "Lander: agent 1 needs you", message: "#14 One agent for one Issue. It is stuck: its turn ended, and only you can move it. Press t on the board to go to its tab." },
  ]);
  telemetry.reconcile();
  await Bun.sleep(50);
  expect(notifications).toHaveLength(1);
  telemetry.stop();
});

test("an Issue that is landed after QA on the last rung gets one done fact, and an end while its work is not done is refused with the reason", async () => {
  const { db, id, telemetry, merge, facts } = await supervised(devRung);
  db.run("INSERT INTO rung (id, repo_id, name) VALUES (1, 1, 'dev')");
  merge();
  expect(() => endAsDone(db, id, "Done", 2_600)).toThrow("Agent 1 cannot end, because its work is not done. #14 is not done yet: waiting for dev. End after the done fact of each Issue or request.");
  db.run("INSERT INTO deployment (rung_id, commit_sha) VALUES (1, 'm1')");
  db.run("INSERT INTO qa_run (work_id, rung_id, commit_sha, result, reported_at) VALUES (1, 1, 'm1', 'pass', 2_400)");
  telemetry.reconcile();
  await until(() => facts().length === 1);
  expect(facts()[0]).toBe([
    "[Lander] Automatic message, not from the user.",
    "",
    "Signal 2 from Lander, for #14: #14 is landed: PR 12 merged, and QA passed on dev.",
    "Do: Run the after-merge steps, write the closing report, and end with `lander end https://github.com/acme/data/issues/14`, as the first prompt says.",
    "Link: https://github.com/acme/data/pull/12",
  ].join("\n"));
  telemetry.reconcile();
  await Bun.sleep(50);
  expect(facts()).toHaveLength(1);

  // The done end keeps the QA result of the merge commit.
  endAsDone(db, id, "Done", 2_700);
  expect(db.query("SELECT rung_id, commit_sha, result FROM qa_run").all()).toEqual([{ rung_id: 1, commit_sha: "m1", result: "pass" }]);
  telemetry.stop();
});

test("an agent that the upgrade ended gets no done fact and no resume, and telemetry cleans up its tab, its worktree, and its branch after its program exits", async () => {
  const { db, fake, id, agent, folder, telemetry, closed, warnings, merge, facts, cleaned, branches } = await supervised();
  merge();
  // Migration 26 writes this row for an agent whose work was final before the upgrade.
  db.run("INSERT INTO agent_end (agent_id, ended_at, reason) VALUES (?, 2400, 'upgrade')", [id]);
  fake.exit(agent);
  telemetry.reconcile();
  await until(cleaned);
  expect(closed).toEqual([agent.block]);
  expect(existsSync(folder)).toBe(false);
  expect(await branches()).not.toContain("lander/14");
  expect(facts()).toEqual([]);
  expect(db.query("SELECT block FROM agent WHERE id = ?").get(id)).toEqual({ block: agent.block });
  expect(warnings).toEqual([]);
  telemetry.stop();
});

test("the cleanup keeps a worktree that another agent runs in, and a resume does not move an agent that ended", async () => {
  const { db, id, agent, folder, telemetry, closed, merge, cleaned, branches } = await supervised();
  // The Issue #14 of a second GitHub repository of the Repo gets the same worktree.
  db.run("INSERT INTO agent (id, repo_id, harness, session, block, folder, started_at) VALUES (9, 1, 'flywheel', 's9', 'block:9', ?, 1)", [folder]);
  merge();
  endAsDone(db, id, "Done", 3_000);
  expect(moveAgent(db, id, agent.block, { session: "s2", block: "block:2" }, "telemetry", 3_100)).toBe(false);
  expect(db.query("SELECT count(*) AS n FROM agent_resume").get()).toEqual({ n: 0 });
  telemetry.reconcile();
  await until(cleaned);
  expect(closed).toEqual([agent.block]);
  expect(existsSync(folder)).toBe(true);
  expect(await branches()).toContain("lander/14");
  telemetry.stop();
});

test("the cleanup waits until the turn of the agent ends, and a worktree at a detached HEAD goes with no error and deletes no branch", async () => {
  const { db, fake, id, agent, folder, telemetry, closed, warnings, merge, cleaned, branches } = await supervised();
  await Bun.$`git -C ${folder} checkout -q --detach`;
  merge();
  telemetry.reconcile();
  await Bun.sleep(50);
  fake.report(agent, { kind: "working" });
  await Bun.sleep(50);
  endAsDone(db, id, "Done", 3_000);
  telemetry.reconcile();
  await Bun.sleep(100);
  expect(closed).toEqual([]);
  expect(existsSync(folder)).toBe(true);
  fake.report(agent, { kind: "idle" });
  await until(cleaned);
  expect(existsSync(folder)).toBe(false);
  expect(closed).toEqual([agent.block]);
  expect(await branches()).toContain("lander/14");
  expect(warnings).toEqual([]);
  telemetry.stop();
});

/** A database with the Repo data and no rungs, and agent 1 of a request, as a start of a request or a takeover of a PR writes it, with its PR 13 open. */
function requestAgent() {
  const db = openDatabase(":memory:");
  db.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO agent (id, repo_id, harness, session, block, folder, started_at) VALUES (1, 1, 'flywheel', 's1', 'block:1', '/tmp/data-r', 1);
    INSERT INTO work (id, agent_id, request) VALUES (1, 1, 'Fix the typo');
    INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state) VALUES (1, 'acme/data', 13, 'change', 1, 10, 'h1', 10, 'open');
  `);
  const facts = () => db.query("SELECT source_id, step, observed_at, pull_request_id, fact, url FROM signal ORDER BY id").all();
  return { db, facts };
}

test("a Project agent ends only when each of its Issues is done, with one end record", () => {
  const db = openDatabase(":memory:");
  db.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state, labels) VALUES
      (1, 1, 'github', 'acme/data', 'i1', '#21', 't', '', 'u1', 'open', '[]'), (2, 1, 'github', 'acme/data', 'i2', '#22', 't', '', 'u2', 'open', '[]');
    INSERT INTO agent (id, repo_id, harness, session, block, folder, started_at) VALUES (1, 1, 'flywheel', 's1', 'block:1', '/tmp/data-p', 1);
    INSERT INTO work (id, agent_id, issue_id) VALUES (1, 1, 1), (2, 1, 2);
    INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state, merge_sha, push_runs_read) VALUES
      (1, 'acme/data', 31, 'change', 1, 10, 'h1', 10, 'merged', 'm1', 1), (2, 'acme/data', 32, 'change', 2, 10, 'h2', 10, 'open', NULL, 0);
  `);
  expect(() => endAsDone(db, 1, "Done", 20)).toThrow("#22 is not done yet");
  expect(db.query("SELECT count(*) AS ends FROM agent_end").get()).toEqual({ ends: 0 });
  db.run("UPDATE pull_request SET state = 'merged', merge_sha = 'm2', push_runs_read = 1 WHERE id = 2");
  endAsDone(db, 1, "Done", 30);
  expect(db.query("SELECT agent_id, reason, report FROM agent_end").all()).toEqual([{ agent_id: 1, reason: "done", report: "Done" }]);
});

test("a request gets one done fact when its PR merges, a fix PR that merges again gives a new one, and an agent that ended gets none", () => {
  const { db, facts } = requestAgent();
  recordDoneFacts(db, () => 20);
  expect(facts()).toEqual([]);
  db.run("UPDATE pull_request SET state = 'merged', merge_sha = 'm1', push_runs_read = 1 WHERE id = 1");
  recordDoneFacts(db, () => 30);
  recordDoneFacts(db, () => 40);
  const first = { source_id: "done:1:m1", step: "done", observed_at: 30, pull_request_id: 1, fact: "The request is done: PR 13 merged, and the Repo has no QA rungs", url: "https://github.com/acme/data/pull/13" };
  expect(facts()).toEqual([first]);
  expect(signalMessage(undeliveredSignals(db, 1))).toBe([
    "[Lander] Automatic message, not from the user.",
    "",
    "Signal 1 from Lander, for your request: The request is done: PR 13 merged, and the Repo has no QA rungs.",
    "Do: Run the after-merge steps, write the closing report, and end with `lander end https://github.com/acme/data/pull/13`, as the first prompt says.",
    "Link: https://github.com/acme/data/pull/13",
  ].join("\n"));

  db.run("INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state, merge_sha, push_runs_read) VALUES (2, 'acme/data', 14, 'fix', 1, 50, 'h2', 50, 'merged', 'm2', 1)");
  recordDoneFacts(db, () => 60);
  expect(facts()).toEqual([first, { source_id: "done:1:m2", step: "done", observed_at: 60, pull_request_id: 2, fact: "The request is done: PR 14 merged, and the Repo has no QA rungs", url: "https://github.com/acme/data/pull/14" }]);

  endAsDone(db, 1, "Done", 70);
  db.run("INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state, merge_sha, push_runs_read) VALUES (3, 'acme/data', 15, 'fix', 1, 80, 'h3', 80, 'merged', 'm3', 1)");
  recordDoneFacts(db, () => 90);
  expect(facts()).toHaveLength(2);
});
