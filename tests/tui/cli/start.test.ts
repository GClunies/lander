import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { join } from "node:path";
import { startCommand } from "../../../src/cli/start.ts";
import type { AbsolutePath } from "../../../src/core/config/user-file.ts";
import type { RexBlockId } from "../../../src/harness/contract.ts";
import type { Control } from "../../../src/telemetry/agent.ts";
import { fakeGitHub } from "../../telemetry/fake-github.ts";
import { billing, scene } from "../../telemetry/scene.ts";

const wait = (id: number) => `Lander waits for the session of agent ${id} from its harness. The agent tab can ask you a question first, for example whether you trust the folder.`;

/** The ID, the tab, and the session of the only agent row. */
function agentRow(control: Control) {
  const row = control.db.query<{ id: number; block: RexBlockId; session: string | null; folder: AbsolutePath }, []>("SELECT id, block, session, folder FROM agent").get();
  if (row === null) throw new Error("The start wrote no agent row.");
  return row;
}

/** Runs `lander start` with the arguments, and gives the lines that it printed so far and its exit code when it ends. */
function startOf(control: Control, ...args: string[]) {
  const log = spyOn(console, "log").mockImplementation(() => undefined);
  const error = spyOn(console, "error").mockImplementation(() => undefined);
  const lines = (calls: unknown[][]) => calls.map((call) => String(call[0]));
  return {
    out: () => lines(log.mock.calls),
    err: () => lines(error.mock.calls),
    code: startCommand(control, args),
  };
}

afterEach(() => mock.restore());

async function until(done: () => boolean): Promise<void> {
  for (const deadline = Date.now() + 5_000; !done(); await Bun.sleep(5)) {
    if (Date.now() > deadline) throw new Error("The condition did not hold in 5 seconds.");
  }
}

test("lander start for an Issue names the tab and the Rex session, says that it waits while the agent tab asks a question, and exits with 0 when the session comes", async () => {
  const { home, fake, control } = await scene();
  fake.distrust(join(home, ".local", "share", "lander", "worktrees", "data", "14") as AbsolutePath);
  const run = startOf(control, "#14");
  await until(() => run.out().length === 2);
  const agent = agentRow(control);
  expect(run.out()).toEqual([`Agent ${agent.id} runs in the Rex tab "#14 One agent for one Issue" of the Rex session data (${agent.block}).`, wait(agent.id)]);
  // The harness asks first, so the session waits for the answer of the user in the tab.
  await Bun.sleep(20);
  expect(run.out()).toHaveLength(2);
  fake.answer(agent);
  expect(await run.code).toBe(0);
  expect(run.out()[2]).toBe(`Agent ${agent.id} has the session ${agentRow(control).session}.`);
  expect(run.err()).toEqual([]);
});

test("lander start --project names the tab of the Project after the yes of the user", async () => {
  const { control } = await billing();
  spyOn(globalThis, "confirm").mockImplementation(() => true);
  const run = startOf(control, "--project", "Billing");
  expect(await run.code).toBe(0);
  const agent = agentRow(control);
  expect(run.out()).toEqual([
    `Agent ${agent.id} runs in the Rex tab "PROJ: Billing" of the Rex session data (${agent.block}).`,
    wait(agent.id),
    `Agent ${agent.id} has the session ${agent.session}.`,
  ]);
});

test("lander start --repo gives a new tab with no name of Lander, because Rex shows the title of the harness", async () => {
  const { control } = await scene();
  const run = startOf(control, "--repo", "data", "Fix the typo in the README");
  expect(await run.code).toBe(0);
  const agent = agentRow(control);
  expect(run.out()).toEqual([`Agent ${agent.id} runs in a new Rex tab of the Rex session data (${agent.block}).`, wait(agent.id), `Agent ${agent.id} has the session ${agent.session}.`]);
});

/** GitHub with the open PR 7 of acme/data, with no check, no review, no comment, no run, and no deployment of its head. */
function pullGitHub() {
  const head = "a".repeat(40);
  const answers: Record<string, unknown> = {
    "get /repos/acme/data/pulls/7": { html_url: "https://github.com/acme/data/pull/7", created_at: "2026-12-10T10:00:00Z", title: "Fix the migration race", body: null, state: "open", base: { ref: "main" }, head: { sha: head, ref: "fix", repo: { full_name: "bob/data" } }, mergeable: true, mergeable_state: "clean", merged: false },
    [`get /repos/acme/data/git/commits/${head}`]: { committer: { date: "2026-12-10T10:00:00Z" } },
    [`get /repos/acme/data/commits/${head}/check-runs?per_page=100`]: { check_runs: [] },
    "get /repos/acme/data/pulls/7/reviews?per_page=100": [],
    'post /graphql {"owner":"acme","name":"data","number":7}': {
      data: { repository: { pullRequest: { id: "pr7", body: "", createdAt: "2026-12-10T10:00:00Z", viewerDidAuthor: false, author: { login: "bob", __typename: "User" }, comments: { nodes: [] }, reviewThreads: { nodes: [] } } } },
    },
    [`get /repos/acme/data/actions/runs?head_sha=${head}&per_page=100`]: { workflow_runs: [] },
    [`get /repos/acme/data/deployments?sha=${head}&per_page=100`]: [],
  };
  return fakeGitHub((request) => answers[request.toLowerCase()]).github;
}

test("lander start --pr gives a new tab with no name of Lander in the Rex session of the GitHub repository", async () => {
  const { control } = await scene("", "rungs = []\n", ["acme/data"]);
  const run = startOf({ ...control, github: pullGitHub() }, "--pr", "acme/data#7");
  expect(await run.code).toBe(0);
  const agent = agentRow(control);
  expect(run.out()).toEqual([`Agent ${agent.id} runs in a new Rex tab of the Rex session acme/data (${agent.block}).`, wait(agent.id), `Agent ${agent.id} has the session ${agent.session}.`]);
  expect(run.err()).toEqual([]);
});

test("lander start whose agent tab closes before the session prints the tab and the wait, then fails with the reason and exits with 1", async () => {
  const { home, fake, control } = await scene();
  fake.distrust(join(home, ".local", "share", "lander", "worktrees", "data", "14") as AbsolutePath);
  const run = startOf(control, "#14");
  await until(() => run.out().length === 2);
  const agent = agentRow(control);
  fake.exit(agent);
  expect(await run.code).toBe(1);
  expect(run.out()).toHaveLength(2);
  expect(run.err()).toEqual([`Agent ${agent.id} did not start, because its harness gave no session. Error: The program of the fake tab ${agent.block} exited before the user answered its question.`]);
});
