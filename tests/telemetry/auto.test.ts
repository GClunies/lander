import type { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { join } from "node:path";
import { checkConfig } from "../../src/core/config/load.ts";
import type { AbsolutePath } from "../../src/core/config/user-file.ts";
import { dataFolder } from "../../src/core/database.ts";
import { readAgents } from "../../src/core/agent.ts";
import { readWork } from "../../src/core/work.ts";
import type { RexBlockId } from "../../src/harness/contract.ts";
import { agentOf } from "../../src/telemetry/agent.ts";
import { endInterruptedStarts } from "../../src/telemetry/launch.ts";
import { superviseAgents } from "../../src/telemetry/supervise.ts";
import { scene, startAgent } from "./scene.ts";

async function until(done: () => boolean): Promise<void> {
  for (const deadline = Date.now() + 5_000; !done(); await Bun.sleep(5)) {
    if (Date.now() > deadline) throw new Error("The condition did not hold in 5 seconds.");
  }
}

/** Three Issues with the label `lander`, and a fourth with the label that #14 blocks. */
function label(db: Database): void {
  db.exec(`
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state, labels) VALUES
      (21, 1, 'github', 'acme/data', 'i21', '#21', 'First', '', 'https://github.com/acme/data/issues/21', 'open', '["lander"]'),
      (22, 1, 'github', 'acme/data', 'i22', '#22', 'Second', '', 'https://github.com/acme/data/issues/22', 'open', '["lander", "data"]'),
      (23, 1, 'github', 'acme/data', 'i23', '#23', 'Third', '', 'https://github.com/acme/data/issues/23', 'open', '["lander"]'),
      (24, 1, 'github', 'acme/data', 'i24', '#24', 'Blocked', '', 'https://github.com/acme/data/issues/24', 'open', '["lander"]');
    INSERT INTO blocked_by (issue_id, blocker_id) VALUES (24, 1);
  `);
}

/** The Issue and the start of each agent, by the key of the Issue. */
function agents(db: Database) {
  return db
    .query<{ key: string; start: string }, []>("SELECT issue.key, agent.start FROM agent JOIN work ON work.agent_id = agent.id JOIN issue ON issue.id = work.issue_id")
    .all()
    .toSorted((a, b) => a.key.localeCompare(b.key));
}

test("three labeled Issues with max_auto_agents = 2 start two auto agents, a manual start runs as a third agent, and the third labeled Issue starts after an auto agent ends", async () => {
  const { db, control } = await scene('[agent]\nauto_start_label = "lander"\nmax_auto_agents = 2\n');
  label(db);
  const warnings: string[] = [];
  const telemetry = superviseAgents(control, (message) => warnings.push(message), undefined);
  const stageOf = (key: string) => readWork(db, control.config).issues.find((issue) => issue.key === key)?.stage;

  telemetry.reconcile();
  await until(() => agents(db).length === 2);
  expect(agents(db)).toEqual([
    { key: "#21", start: "auto" },
    { key: "#22", start: "auto" },
  ]);
  expect(stageOf("#23")).toEqual({ kind: "planned", waits: "slot", reason: "waiting for an auto slot (2/2)" });
  expect(stageOf("#24")).toEqual({ kind: "planned", waits: "blockers", reason: "blocked by #14" });

  await startAgent(control, { kind: "issue", reference: "#14" }, "manual");
  telemetry.reconcile();
  await Bun.sleep(50);
  expect(agents(db)).toEqual([
    { key: "#14", start: "manual" },
    { key: "#21", start: "auto" },
    { key: "#22", start: "auto" },
  ]);
  expect(stageOf("#23")).toEqual({ kind: "planned", waits: "slot", reason: "waiting for an auto slot (2/2)" });

  // The PR of #21 merges in a Repo with no QA rungs, so #21 is in a final stage, and its auto agent ends.
  db.run(
    "INSERT INTO pull_request (github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state, merge_sha) VALUES ('acme/data', 31, 'change', (SELECT id FROM work WHERE issue_id = 21), 1, 'h31', 1, 'merged', 'm31')",
  );
  telemetry.reconcile();
  await until(() => agents(db).length === 4);
  expect(agents(db)).toEqual([
    { key: "#14", start: "manual" },
    { key: "#21", start: "auto" },
    { key: "#22", start: "auto" },
    { key: "#23", start: "auto" },
  ]);
  expect(warnings).toEqual([]);
  telemetry.stop();
});

test("with no auto_start_label, no agent starts by itself", async () => {
  const { db, control, starts } = await scene();
  label(db);
  const telemetry = superviseAgents(control, () => undefined, undefined);
  telemetry.reconcile();
  await Bun.sleep(50);
  expect(starts).toEqual([]);
  expect(readWork(db, control.config).issues.find((issue) => issue.key === "#21")?.stage).toEqual({ kind: "planned", waits: "agent", reason: "no agent yet" });
  telemetry.stop();
});

test("a new config with an auto_start_label starts auto agents with no restart of telemetry", async () => {
  const { db, control, home } = await scene();
  label(db);
  const telemetry = superviseAgents(control, () => undefined, undefined);
  telemetry.reconcile();
  await Bun.sleep(50);
  expect(agents(db)).toEqual([]);

  const config = await checkConfig(join(home, ".config", "lander", "config.toml"), `[agent]\nauto_start_label = "lander"\nmax_auto_agents = 1\n\n[[repos]]\npath = "${join(home, "repos", "data")}"\n`);
  telemetry.configure(config);
  telemetry.reconcile();
  await until(() => agents(db).length === 1);
  expect(agents(db)).toEqual([{ key: "#21", start: "auto" }]);
  telemetry.stop();
});

/** A scene with one auto slot, whose harness asks the user first in the worktree of #21, as a trust dialog of a new folder does. */
async function asking() {
  const world = await scene('[agent]\nauto_start_label = "lander"\nmax_auto_agents = 1\n');
  label(world.db);
  const folder = join(dataFolder(world.home), "worktrees", "data", "21") as AbsolutePath;
  world.fake.distrust(folder);
  const tab = () => {
    const row = world.db.query<{ id: number; block: RexBlockId; session: string | null }, []>("SELECT id, block, session FROM agent").get();
    if (row === null) throw new Error("No agent has a row.");
    return { ...row, folder };
  };
  return { ...world, folder, tab };
}

test("a stop ends when the auto agent that waits for its session gets it", async () => {
  const { db, fake, control, tab } = await asking();
  const telemetry = superviseAgents(control, () => undefined, undefined);
  telemetry.reconcile();
  await until(() => agents(db).length === 1);
  const { pending, ended } = telemetry.stop();
  expect(pending).toEqual([{ kind: "session", agent: tab().id }]);
  let stopped = false;
  void ended.then(() => (stopped = true));
  await Bun.sleep(50);
  expect(stopped).toBe(false);

  fake.answer(tab());
  await ended;
  expect(tab().session).not.toBeNull();
});

test("the next telemetry process closes the tab of an auto start that a stop interrupted, removes its rows, and starts the Issue again", async () => {
  const { db, fake, control, tab } = await asking();
  const first = superviseAgents(control, () => undefined, undefined);
  first.reconcile();
  await until(() => agents(db).length === 1);
  const interrupted = tab();
  // The process stops before the harness gives the session, for example at the limit of a stop.
  first.stop();

  const closed: string[] = [];
  const warnings: string[] = [];
  await endInterruptedStarts(db, async (block) => void closed.push(block), (message) => warnings.push(message));
  expect(closed).toEqual([interrupted.block]);
  expect(agents(db)).toEqual([]);

  const next = superviseAgents(control, (message) => warnings.push(message), undefined);
  next.reconcile();
  await until(() => agents(db).length === 1);
  expect(tab().block).not.toBe(interrupted.block);
  fake.answer(tab());
  await until(() => tab().session !== null);
  expect(agents(db)).toEqual([{ key: "#21", start: "auto" }]);
  expect(warnings).toEqual([]);
  next.stop();
});

test("a tab that Rex cannot close keeps the rows of its interrupted start, with a warning", async () => {
  const { db, control } = await asking();
  const first = superviseAgents(control, () => undefined, undefined);
  first.reconcile();
  await until(() => agents(db).length === 1);
  first.stop();

  const warnings: string[] = [];
  const refuse = async (block: RexBlockId) => {
    throw new Error(`Rex could not close the tab ${block}.`);
  };
  await endInterruptedStarts(db, refuse, (message) => warnings.push(message));
  expect(agents(db)).toEqual([{ key: "#21", start: "auto" }]);
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toStartWith("The start of agent 1 stopped before its harness gave a session, and Lander could not close its tab.");
});

test("an auto start whose harness gives no session gets a warning and no second try", async () => {
  const { db, fake, control, home } = await scene('[agent]\nauto_start_label = "lander"\nmax_auto_agents = 1\n');
  fake.distrust(join(dataFolder(home), "worktrees", "data", "21") as AbsolutePath);
  db.run("INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state, labels) VALUES (21, 1, 'github', 'acme/data', 'i21', '#21', 'First', '', 'https://github.com/acme/data/issues/21', 'open', '[\"lander\"]')");
  const warnings: string[] = [];
  const telemetry = superviseAgents(control, (message) => warnings.push(message), undefined);
  telemetry.reconcile();
  await until(() => agents(db).length === 1);
  const [row] = readAgents(db, control.config);
  if (row === undefined) throw new Error("No agent runs.");
  expect(row.session).toBeNull();
  fake.exit(agentOf(row));
  await until(() => warnings.length === 1);
  expect(warnings[0]).toStartWith(
    "The auto agent for https://github.com/acme/data/issues/21 did not start, and Lander does not try it again until telemetry starts again. Error: Agent 1 did not start, because its harness gave no session.",
  );
  telemetry.reconcile();
  await Bun.sleep(20);
  expect(db.query("SELECT id FROM agent").all()).toEqual([]);
  telemetry.stop();
});
