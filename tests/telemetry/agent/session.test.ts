import type { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { join } from "node:path";
import { checkConfig } from "../../../src/core/config/load.ts";
import type { AbsolutePath } from "../../../src/core/config/user-file.ts";
import { dataFolder } from "../../../src/core/database.ts";
import { forgetAgent, readAgents, recordAgent } from "../../../src/core/agent.ts";
import { recordSignal } from "../../../src/core/signal.ts";
import { type Contact, agentOf, goToAgent, prepareAgent, watchContact } from "../../../src/telemetry/agent.ts";
import { linkPullRequest } from "../../../src/telemetry/pull-request/pull-request.ts";
import { superviseAgents } from "../../../src/telemetry/supervise.ts";
import { fakeGitHub, recording } from "../fake-github.ts";
import { scene } from "../scene.ts";

async function until(done: () => boolean): Promise<void> {
  for (const deadline = Date.now() + 5_000; !done(); await Bun.sleep(5)) {
    if (Date.now() > deadline) throw new Error("The condition did not hold in 5 seconds.");
  }
}

/** A scene whose harness asks the user first in the worktree of #14, as a trust dialog of a new folder does. */
async function asking() {
  const world = await scene();
  world.fake.distrust(join(dataFolder(world.home), "worktrees", "data", "14") as AbsolutePath);
  const warnings: string[] = [];
  const telemetry = superviseAgents(world.control, (message) => warnings.push(message), undefined, true, () => undefined, async () => undefined);
  const rows = () => world.db.query("SELECT id, session, block FROM agent").all();
  const work = () => world.db.query("SELECT issue_id FROM work").all();
  return { ...world, warnings, telemetry, rows, work };
}

test("a start where the harness asks first writes the agent with its tab and no session, shows needs_user, holds each signal, and writes the session after the user answers", async () => {
  const { db, fake, control, telemetry, rows } = await asking();
  const { id, tab, session } = await (await prepareAgent(control, { kind: "issue", reference: "#14" })).start();
  expect(rows()).toEqual([{ id, session: null, block: tab.block }]);

  const [row] = readAgents(db, control.config);
  if (row === undefined) throw new Error("No agent runs.");
  const contacts: Contact[] = [];
  const errors: Error[] = [];
  const stop = watchContact(fake, agentOf(row), (contact) => contacts.push(contact), (error) => errors.push(error));
  await until(() => contacts.length > 0);
  expect({ contacts, errors }).toEqual({ contacts: [{ kind: "needs_user", reason: "permission" }], errors: [] });
  stop();

  recordSignal(db, {
    source_id: "comment:1",
    observed_at: 2_000,
    pull_request_id: null,
    issue_id: 1,
    origin: "GitHub",
    fact: "alice commented on #14",
    action: "Read it",
    url: "https://github.com/acme/data/issues/14#issuecomment-1",
    step: "review",
  });
  telemetry.reconcile();
  await Bun.sleep(20);
  expect(db.query("SELECT signal_id FROM delivery").all()).toEqual([]);

  fake.answer(tab);
  const given = await session;
  expect(rows()).toEqual([{ id, session: given, block: tab.block }]);
  expect(fake.prompts(given)).toHaveLength(1);
  telemetry.reconcile();
  await until(() => fake.prompts(given).length === 2);
  expect(fake.prompts(given)[1]).toBe("[Lander] Automatic message, not from the user.\n\nSignal 1 from GitHub, for #14: alice commented on #14.\nDo: Read it.\nLink: https://github.com/acme/data/issues/14#issuecomment-1");
  telemetry.stop();
});

test("a start whose tab closes before the harness gives a session fails, removes its rows, gets no resume, and the Issue can start again on the branch of its worktree, also after the branch prefix changed", async () => {
  const { db, fake, configFile, starts, control, telemetry, warnings, rows, work } = await asking();
  const first = await (await prepareAgent(control, { kind: "issue", reference: "#14" })).start();
  telemetry.reconcile();
  await Bun.sleep(20);
  fake.exit(first.tab);
  expect(await first.session.then(() => "a session", (error: Error) => error.message)).toBe(
    `Agent ${first.id} did not start, because its harness gave no session. Error: The program of the fake tab ${first.tab.block} exited before the user answered its question.`,
  );
  expect({ rows: rows(), work: work() }).toEqual({ rows: [], work: [] });
  telemetry.reconcile();
  await Bun.sleep(20);
  expect(warnings).toEqual([]);

  const changed = { ...control, config: await checkConfig(configFile, `[agent]\nbranch_prefix = "feat-"\n${await Bun.file(configFile).text()}`) };
  const again = await (await prepareAgent(changed, { kind: "issue", reference: "#14" })).start();
  fake.answer(again.tab);
  const session = await again.session;
  expect({ rows: rows(), work: work() }).toEqual({ rows: [{ id: again.id, session, block: again.tab.block }], work: [{ issue_id: 1 }] });
  expect(db.query("SELECT branch FROM agent").all()).toEqual([{ branch: "lander/14" }]);
  expect(starts.at(-1)?.prompt.split("\n")).toContain("The branch of your worktree is `lander/14`. Open the PR from that branch.");
  telemetry.stop();
});

test("the way to a lost agent with a tab and no session closes its tab and removes its rows, so the Issue can start again, and a close that fails keeps the rows", async () => {
  const { db, fake, control, home, rows, work } = await asking();
  // The process of the start stopped before the harness gave a session, so no process writes the session or removes the rows.
  const folder = join(dataFolder(home), "worktrees", "data", "14") as AbsolutePath;
  const tab = { repo: "data", harness: control.config.agent.harness, block: "block:stopped", folder, started_at: 1_000, branch: "lander/14", tab_name: null };
  const id = recordAgent(db, tab, { kind: "work", work: [{ issue_id: 1, request: null }], project_id: null });
  const [row] = readAgents(db, control.config);
  if (row === undefined) throw new Error("No agent runs.");
  const focused: string[] = [];
  const focus = async (block: string) => void focused.push(block);

  const refuse = async (block: string) => {
    throw new Error(`Rex could not close the tab ${block}.`);
  };
  expect(await goToAgent(control, row, true, { focus, close: refuse }).catch((error: Error) => error.message)).toBe(
    `Agent ${id} has no session, and Lander could not close its tab, so it keeps the agent. Error: Rex could not close the tab block:stopped.`,
  );
  expect({ rows: rows(), work: work() }).toEqual({ rows: [{ id, session: null, block: "block:stopped" }], work: [{ issue_id: 1 }] });

  // The close of a tab that is gone already succeeds, as `closeTab` of Rex does.
  const closed: string[] = [];
  expect(await goToAgent(control, row, true, { focus, close: async (block) => void closed.push(block) })).toEqual({
    kind: "removed",
    text: `Agent ${id} had no session, so Lander closed its tab and removed it. Its work can start again.`,
  });
  expect({ rows: rows(), work: work(), closed, focused }).toEqual({ rows: [], work: [], closed: ["block:stopped"], focused: [] });

  const again = await (await prepareAgent(control, { kind: "issue", reference: "#14" })).start();
  fake.answer(again.tab);
  const session = await again.session;
  expect({ rows: rows(), work: work() }).toEqual({ rows: [{ id: again.id, session, block: again.tab.block }], work: [{ issue_id: 1 }] });
});

/** The tables that hold a row, by name. */
function filledTables(db: Database): string[] {
  const tables = db.query<{ name: string }, []>("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name").all();
  return tables.map(({ name }) => name).filter((name) => db.query(`SELECT 1 FROM ${name} LIMIT 1`).get() !== null);
}

test("a start whose session never comes removes its rows with the PR that telemetry linked to its work row and each row of that PR, a second removal changes nothing, and the Issue can start again", async () => {
  const { db, fake, control } = await asking();
  const responses = await recording("GClunies-lander-29");
  const github = fakeGitHub((request) => responses[request]);
  const link = (agent: number) =>
    linkPullRequest(db, github.github, () => 2_000, () => db.query<{ id: number }, [number]>("SELECT id FROM work WHERE agent_id = ?").get(agent)?.id, {
      github_repo: "GClunies/lander",
      number: 29,
    });
  expect(filledTables(db)).toEqual(["issue", "repo"]);

  // The PR closes #14 already, so telemetry links it to the new work row and reads its facts before the harness gives a session.
  const first = await (await prepareAgent(control, { kind: "issue", reference: "#14" })).start();
  await link(first.id);
  await github.poll(db);
  expect(filledTables(db)).toEqual(["agent", "check_run", "comment", "issue", "pull_request", "repo", "signal", "work", "workflow_run"]);
  expect(db.query("SELECT count(*) AS n FROM comment WHERE agent_id = ?").get(first.id)).toEqual({ n: 2 });

  fake.exit(first.tab);
  expect(await first.session.then(() => "a session", (error: Error) => error.message)).toBe(
    `Agent ${first.id} did not start, because its harness gave no session. Error: The program of the fake tab ${first.tab.block} exited before the user answered its question.`,
  );
  // A workflow run is a fact of a commit, not of the PR, so it stays.
  expect(filledTables(db)).toEqual(["issue", "repo", "workflow_run"]);
  forgetAgent(db, first.id);
  expect(filledTables(db)).toEqual(["issue", "repo", "workflow_run"]);

  const again = await (await prepareAgent(control, { kind: "issue", reference: "#14" })).start();
  fake.answer(again.tab);
  await again.session;
  await link(again.id);
  expect(db.query("SELECT pull_request.number, work.agent_id FROM pull_request JOIN work ON work.id = pull_request.work_id").all()).toEqual([{ number: 29, agent_id: again.id }]);
});
