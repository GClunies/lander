import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { join } from "node:path";
import { Board } from "../../../src/board/board.tsx";
import type { AbsolutePath } from "../../../src/core/config/user-file.ts";
import { dataFolder } from "../../../src/core/database.ts";
import { readAgents, recordAgent } from "../../../src/core/agent.ts";
import { recordSignal } from "../../../src/core/signal.ts";
import type { HarnessAdapter, Status } from "../../../src/harness/contract.ts";
import { type Control, agentOf } from "../../../src/telemetry/agent.ts";
import { reviewByHand } from "../../../src/telemetry/review/by-hand.ts";
import { fakeGitHub, recording, signedIn } from "../../telemetry/fake-github.ts";
import { scene, startAgent, withSession, noTelemetry } from "../../telemetry/scene.ts";
import { bottom, ownerLine } from "./list/seed.ts";
import { row } from "./scene.tsx";

const width = 100;

/** The rule on the last line of the board, with a notice at the left. */
const notice = (text: string) => ` ── ${text} ${"─".repeat(width - 6 - text.length)}`;

/** The board of a scene, `height` lines high, drawn in this process with the fake harness. `focused` holds each tab that the board focused, and `closed` each tab that it closed. */
async function board(height = 10) {
  const world = await scene();
  const focused: string[] = [];
  const focus = async (block: string) => {
    focused.push(block);
  };
  const closed: string[] = [];
  const close = async (block: string) => {
    closed.push(block);
  };
  const { configFile } = world;
  const setup = await testRender(() => <Board telemetry={noTelemetry} configFile={configFile} control={world.control} focus={focus} close={close} />, { width, height, kittyKeyboard: true });
  const frame = () => setup.captureCharFrame().split("\n").slice(0, height).map((line) => line.trimEnd());
  const waitFor = async (done: (lines: string[]) => boolean): Promise<string[]> => {
    for (const deadline = Date.now() + 5_000; Date.now() < deadline; await Bun.sleep(10)) {
      await setup.renderOnce();
      if (done(frame())) return frame();
    }
    throw new Error(`The board did not match:\n${frame().join("\n")}`);
  };
  const agent = () => {
    const [row] = readAgents(world.db, world.control.config);
    if (row === undefined) throw new Error("No agent runs.");
    return withSession(row);
  };
  return { ...world, setup, focused, closed, waitFor, agent };
}

test("shift+enter starts an agent for the selected Issue, its line shows the state of the agent from each status of the harness and lost contact, t on a stuck agent goes to its tab and sends nothing, and t resumes a lost agent", async () => {
  const { setup, fake, focused, waitFor, agent } = await board();
  await waitFor((lines) => lines[6]?.includes("#14") === true);
  setup.mockInput.pressKey("j");
  setup.mockInput.pressKey("j");
  setup.mockInput.pressKey("j");
  setup.mockInput.pressEnter({ shift: true });

  // The agent took its first prompt and is idle with each fact, and its stage started waits for it, so it is stuck.
  const stuck = await waitFor((lines) => lines[6]?.includes("■ needs you") === true);
  expect(stuck.slice(0, 7)).toEqual([
    " ◆ Lander                                                              ◌ telemetry starts  read now",
    " 1 Issue",
    "",
    ownerLine("1 Repo · 1 Issue", { width }),
    "   data  1 Issue                                                                        Agent",
    "     No Project  ━━━━━━━━━━  0/1",
    " ›     #14  One agent for one Issue                                                     ■ needs you",
  ]);
  expect(stuck[9]).toBe(notice("Agent 1 runs for #14."));
  const prompts = [...fake.prompts(agent().session)];
  setup.mockInput.pressKey("t");
  await waitFor(() => focused.length > 0);
  expect<unknown>(focused).toEqual([agent().block]);
  expect(fake.prompts(agent().session)).toEqual(prompts);

  fake.report(agent(), { kind: "needs_user", reason: "permission" });
  expect((await waitFor((lines) => lines[6]?.includes("! needs you") === true))[6]).toBe(" ›     #14  One agent for one Issue                                                     ! needs you");

  // No telemetry runs, so nothing resumes the lost agent by itself.
  const lost = agent();
  fake.exit(lost);
  expect((await waitFor((lines) => lines[6]?.includes("✕") === true))[6]).toBe(" ›     #14  One agent for one Issue                                                     ✕ needs you");

  setup.mockInput.pressKey("t");
  await waitFor((lines) => lines[6]?.includes("■ needs you") === true && focused.length === 2);
  expect(agent().session).toBe(lost.session);
  expect(agent().block).not.toBe(lost.block);
  expect<unknown>(focused).toEqual([lost.block, agent().block]);
  setup.renderer.destroy();
});

test("a signal without an action counts in the Lifecycle but leaves the agent stuck, its comment stays hidden, t goes to its tab, and the rule follows the state of the agent", async () => {
  const { setup, db, fake, focused, waitFor, agent } = await board(30);
  recordSignal(db, {
    source_id: "issue:github:i14:1",
    observed_at: 1000,
    issue_id: 1,
    pull_request_id: null,
    origin: "GitHub",
    fact: "#14 is open",
    action: null,
    url: "https://github.com/acme/data/issues/14",
    step: "opened",
  });
  await waitFor((lines) => lines[6]?.includes("#14") === true);
  setup.mockInput.pressKey("j");
  setup.mockInput.pressKey("j");
  setup.mockInput.pressKey("j");
  setup.mockInput.pressEnter({ shift: true });
  await waitFor((lines) => lines[6]?.includes("■ needs you") === true);
  db.run("INSERT INTO comment (source_id, issue_id, agent_id, author, author_kind, body, posted_at) SELECT 'IC_plan', issue_id, agent_id, 'me', 'person', 'Retry only the failed batch.', ? FROM work", [Date.now()]);
  setup.mockInput.pressEnter();
  const pane = await waitFor((lines) => lines.some((line) => line.startsWith("  ▸ Lifecycle")));
  const lifecycle = pane.findIndex((line) => line.startsWith("  ▸ Lifecycle"));
  // The agent is idle with no PR. Only the bottom rule names the key that the test presses.
  expect(pane.slice(lifecycle - 2, lifecycle + 5)).toEqual([
    row("", "  Milestone  none"),
    "",
    `  ▸ Lifecycle${"3 of 10 steps · 1 signal".padStart(width - 14)}`,
    "  ■ Agent › · PR › · CI › · Review › · Merged › · QA › · Done",
    "  ■ Needs you: the agent stopped. No PR yet.",
    "",
    "  Description",
  ]);
  expect(pane.join("\n")).not.toContain("Retry only the failed batch.");
  expect(pane.at(-1)).toBe(bottom("t agent tab  tab field  enter edit  j k wheel scroll  esc close  ? all keys  q quit", width));
  setup.mockInput.pressKey("t");
  await waitFor(() => focused.length > 0);
  expect<unknown>(focused).toEqual([agent().block]);

  setup.resize(84, 30);
  setup.mockInput.pressTab({ shift: true });
  setup.mockInput.pressTab({ shift: true });
  const tab = agent();
  for (const [status, text, action] of [
    [{ kind: "working" }, "● No PR yet. The agent works.", "t agent tab"],
    [{ kind: "needs_user", reason: "question" }, "? Needs you: the agent asks a question. No PR yet.", "t answer"],
    [{ kind: "needs_user", reason: "permission" }, "! Needs you: the agent asks for a permission. No PR yet.", "t answer"],
    [{ kind: "needs_user", reason: "auth" }, "! Needs you: the agent needs a sign-in. No PR yet.", "t sign in"],
    [null, "✕ Needs you: Lander lost contact with the agent. No PR yet.", "t resume"],
  ] as const) {
    if (status === null) fake.exit(tab);
    else fake.report(tab, status);
    const lines = await waitFor((frame) => frame.some((line) => line.startsWith(`  ${text}`)));
    const sentence = lines.findIndex((line) => line.startsWith(`  ${text}`));
    expect(lines.slice(sentence, sentence + 3)).toEqual([`  ${text}`, "", "  Description"]);
    expect(lines.at(-1)).toBe(bottom(`${action}  tab field  enter show steps  esc close  ? all keys  q quit`, 84));
  }
  setup.renderer.destroy();
});

test("the detail pane keeps remove agent on the rule as it shrinks until only help and quit fit", async () => {
  const { setup, db, home, control, waitFor } = await board(30);
  // The start stopped before the harness gave a session, and the tab is gone.
  const folder = join(dataFolder(home), "worktrees", "data", "14") as AbsolutePath;
  const tab = { repo: "data", harness: control.config.agent.harness, block: "block:stopped", folder, started_at: 1_000, branch: "lander/14", tab_name: null };
  recordAgent(db, tab, { kind: "work", work: [{ issue_id: 1, request: null }], project_id: null });
  setup.resize(120, 30);
  setup.mockInput.pressKey("R");
  await waitFor((lines) => lines[6]?.includes("✕ needs you") === true);
  for (const key of "jjj") setup.mockInput.pressKey(key);
  setup.mockInput.pressEnter();
  const wide = await waitFor((lines) => lines[5] === "› One agent for one Issue");
  expect(wide.at(-1)).toBe(bottom("t remove agent  tab field  enter edit  j k wheel scroll  esc close  ? all keys  q quit", 120));
  setup.resize(84, 30);
  setup.mockInput.pressTab({ shift: true });
  setup.mockInput.pressTab({ shift: true });
  const folded = await waitFor((lines) => lines.some((line) => line.startsWith("› ▸ Lifecycle")));
  const heading = folded.findIndex((line) => line.startsWith("› ▸ Lifecycle"));
  expect(folded.slice(heading + 2, heading + 5)).toEqual(["  ✕ Needs you: Lander lost contact with the agent. No PR yet.", "", "  Description"]);
  expect(folded.at(-1)).toBe(bottom("t remove agent  tab field  enter show steps  esc close  ? all keys  q quit", 84));
  setup.mockInput.pressEnter();
  const expanded = await waitFor((lines) => lines.some((line) => line.startsWith("› ▾ Lifecycle")));
  expect(expanded.at(-1)).toBe(bottom("t remove agent  tab field  enter hide steps  esc close  ? all keys  q quit", 84));
  for (const [cols, hints] of [[56, "t remove agent  esc close  ? all keys  q quit"], [40, "? all keys  q quit"]] as const) {
    setup.resize(cols, 30);
    const narrow = await waitFor((lines) => lines.at(-1)?.length === cols - 1);
    expect(narrow.at(-1)).toBe(bottom(hints, cols));
  }
  setup.renderer.destroy();
});

test("shift+enter in the detail pane of an Issue starts its agent as on its line, and once the Issue has the agent it starts nothing more", async () => {
  const { db, control, starts, setup, waitFor } = await board(24);
  await waitFor((lines) => lines[6]?.includes("#14") === true);
  setup.mockInput.pressKey("j");
  setup.mockInput.pressKey("j");
  setup.mockInput.pressKey("j");
  setup.mockInput.pressEnter();
  const title = "› One agent for one Issue";
  const ready = await waitFor((lines) => lines[5] === title);
  expect(ready.at(-1)).toBe(bottom("⇧enter start  tab field  enter edit  j k wheel scroll  esc close  ? all keys  q quit", width));
  setup.resize(84, 24);
  setup.mockInput.pressTab({ shift: true });
  setup.mockInput.pressTab({ shift: true });
  const folded = await waitFor((lines) => lines.some((line) => line.startsWith("› ▸ Lifecycle")));
  expect(folded.at(-1)).toBe(bottom("⇧enter start  tab field  enter show steps  esc close  ? all keys  q quit", 84));
  setup.resize(width, 24);
  setup.mockInput.pressTab();
  setup.mockInput.pressTab();
  await waitFor((lines) => lines[5] === title);
  setup.mockInput.pressEnter({ shift: true });
  const started = await waitFor((lines) => lines[23] === notice("Agent 1 runs for #14."));
  expect(started.slice(3, 6)).toEqual(["  #14 · data · GitHub", "", title]);
  // The line of #14 shows its agent once the board reads it.
  setup.mockInput.pressEscape();
  await waitFor((lines) => lines[6]?.includes("needs you") === true);
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines[5] === title);

  setup.mockInput.pressEnter({ shift: true });
  for (const deadline = Date.now() + 300; Date.now() < deadline; await Bun.sleep(10)) await setup.renderOnce();
  // The key clears the notice, and no notice of a start and no question takes its place.
  expect(setup.captureCharFrame().split("\n")[23]?.trimEnd()).toBe(bottom("t agent tab  tab field  enter edit  j k wheel scroll  esc close  ? all keys  q quit", width));
  expect({ starts: starts.length, agents: readAgents(db, control.config).length }).toEqual({ starts: 1, agents: 1 });
  setup.renderer.destroy();
});

test("a request shows last in No Project with its text as the title and no phase and no status, and t goes to its tab", async () => {
  const world = await scene();
  world.db.run(`UPDATE issue SET status = '{"id":"IS_kgAD","name":"Todo"}', status_position = 2, phase = 'planned' WHERE id = 1`);
  await startAgent(world.control, { kind: "request", repo: "data", text: "Fix the typo in the README" });
  const focused: string[] = [];
  const setup = await testRender(
    () => (
      <Board
        telemetry={noTelemetry}
        configFile={world.configFile}
        control={world.control}
        focus={async (block) => {
          focused.push(block);
        }}
        close={async () => undefined}
      />
    ),
    { width, height: 13, kittyKeyboard: true },
  );
  let lines: string[] = [];
  for (const deadline = Date.now() + 5_000; Date.now() < deadline && lines[7]?.includes("needs you") !== true; await Bun.sleep(10)) {
    await setup.renderOnce();
    lines = setup.captureCharFrame().split("\n").map((line) => line.trimEnd());
  }
  expect(lines.slice(0, 8)).toEqual([
    " ◆ Lander                                                              ◌ telemetry starts  read now",
    " 1 Issue  ◔ 1 Planned",
    "",
    ownerLine("1 Repo · 1 Issue", { chosen: true, width }),
    "   data  1 Issue                                                         Phase  Status  Agent",
    "     No Project  ━━━━━━━━━━  0/1",
    "       #14  One agent for one Issue                                        ◔    Todo",
    "            Fix the typo in the README                                                  ■ needs you",
  ]);
  setup.mockInput.pressKey("j");
  setup.mockInput.pressKey("j");
  setup.mockInput.pressKey("j");
  setup.mockInput.pressKey("j");
  setup.mockInput.pressKey("j");
  setup.mockInput.pressKey("t");
  for (const deadline = Date.now() + 5_000; Date.now() < deadline && focused.length === 0; await Bun.sleep(10)) await setup.renderOnce();
  expect(focused).toEqual([readAgents(world.db, world.control.config)[0]?.block ?? ""]);
  setup.renderer.destroy();
});

/** The board of a scene whose harness asks the user first in the worktree of #14, as a trust dialog of a new folder does. */
async function askingBoard() {
  const world = await scene();
  world.fake.distrust(join(dataFolder(world.home), "worktrees", "data", "14") as AbsolutePath);
  const { configFile } = world;
  const tabs = { focus: async () => undefined, close: async () => undefined };
  const setup = await testRender(() => <Board telemetry={noTelemetry} configFile={configFile} control={world.control} {...tabs} />, { width, height: 10, kittyKeyboard: true });
  const frame = () => setup.captureCharFrame().split("\n").map((line) => line.trimEnd());
  const waitFor = async (done: (lines: string[]) => boolean): Promise<string[]> => {
    for (const deadline = Date.now() + 5_000; Date.now() < deadline; await Bun.sleep(10)) {
      await setup.renderOnce();
      if (done(frame())) return frame();
    }
    throw new Error(`The board did not match:\n${frame().join("\n")}`);
  };
  const tab = () => {
    const [row] = readAgents(world.db, world.control.config);
    if (row === undefined) throw new Error("No agent runs.");
    return { session: row.session, tab: agentOf(row) };
  };
  await waitFor((lines) => lines[6]?.includes("#14") === true);
  setup.mockInput.pressKey("j");
  setup.mockInput.pressKey("j");
  setup.mockInput.pressKey("j");
  setup.mockInput.pressEnter({ shift: true });
  return { ...world, setup, waitFor, tab };
}

test("a start where the harness asks first shows needs you before the harness has a session, and the line goes on after the user answers in the tab", async () => {
  const { setup, fake, waitFor, tab } = await askingBoard();
  const asked = await waitFor((lines) => lines[6]?.includes("needs you") === true);
  expect(asked[6]).toBe(" ›     #14  One agent for one Issue                                                     ! needs you");
  expect(asked[9]).toBe(notice("Agent 1 runs for #14."));
  expect(tab().session).toBeNull();

  fake.answer(tab().tab);
  // The harness gave the session, and the agent is idle with each fact, so it is stuck.
  const answered = await waitFor((lines) => lines[6]?.includes("■ needs you") === true);
  expect(answered[6]).toBe(" ›     #14  One agent for one Issue                                                     ■ needs you");
  expect(tab().session).not.toBeNull();
  setup.renderer.destroy();
});

test("a start whose tab closes before the harness has a session gives the reason, and the Issue has no agent again", async () => {
  const { db, control, setup, fake, waitFor, tab } = await askingBoard();
  await waitFor((lines) => lines[6]?.includes("needs you") === true);
  fake.exit(tab().tab);
  // The reason is wider than the rule, so it wraps whole onto the lines above a bare rule, and the preview leaves to give the list its room.
  const failed = await waitFor((lines) => lines[6]?.includes("needs you") === false && lines.join(" ").includes("did not start"));
  expect(failed[6]).toBe(" ›     #14  One agent for one Issue");
  expect(readAgents(db, control.config)).toEqual([]);
  const reason = failed.slice(7, 9).map((line) => line.trim()).join(" ");
  expect(reason).toMatch(/^Agent 1 did not start, because its harness gave no session\. Error: The program of the fake tab \S+ exited before the user answered its question\.$/);
  expect(failed[9]).toBe(` ${"─".repeat(width - 2)}`);
  setup.renderer.destroy();
});

/** The status of a harness that gives none, as a program gives none before it reports its first status. It ends when its consumer stops it. */
const noStatus = (): AsyncIterable<Status> => ({
  [Symbol.asyncIterator]() {
    const stopped = Promise.withResolvers<IteratorResult<Status>>();
    return {
      next: () => stopped.promise,
      return: async () => {
        stopped.resolve({ done: true, value: undefined });
        return { done: true, value: undefined };
      },
    };
  },
});

test("each key of an agent acts in 1 second or less while its harness gives no status, as before the program of its tab reports one", async () => {
  const world = await scene("[review_queue]\nenabled = false\n", undefined, ["tc39/proposal-temporal"]);
  const silent: HarnessAdapter = { ...world.control.adapterFor("flywheel"), status: noStatus };
  const github = fakeGitHub(signedIn("GClunies", await recording("reviews-tc39-proposal-temporal"))).github;
  const control: Control = { ...world.control, adapterFor: () => silent, github };
  const review = await reviewByHand(control, "tc39/proposal-temporal#2894");
  if (review.kind !== "started") throw new Error("The review by hand did not start.");
  // The harness asks the user first in the worktree of #14, so the agent of #14 gets a tab and no session.
  world.fake.distrust(join(dataFolder(world.home), "worktrees", "data", "14") as AbsolutePath);
  const focused: string[] = [];
  const closed: string[] = [];
  const tabs = { focus: async (block: string) => void focused.push(block), close: async (block: string) => void closed.push(block) };
  const height = 10;
  const setup = await testRender(() => <Board telemetry={noTelemetry} configFile={world.configFile} control={control} {...tabs} />, { width, height, kittyKeyboard: true });
  const frame = () => setup.captureCharFrame().split("\n").slice(0, height).map((line) => line.trimEnd());
  /** Whether the whole notice shows: set into the rule on the last line of the board, or wrapped onto the lines above a bare rule. */
  const shows = (notice: string) => frame()[height - 1]?.startsWith(` ── ${notice} `) === true || frame().map((line) => line.trim()).join(" ").includes(notice);
  /** Presses the key, and gives the milliseconds until the board shows what the key did. */
  const timeOf = async (press: () => void, done: () => boolean): Promise<number> => {
    const pressed = Date.now();
    press();
    for (;;) {
      await setup.renderOnce();
      if (done()) return Date.now() - pressed;
      if (Date.now() - pressed > 5_000) throw new Error(`The board did not show what the key did:\n${frame().join("\n")}`);
      await Bun.sleep(5);
    }
  };
  await timeOf(() => undefined, () => frame()[8]?.includes("#14") === true);
  expect(frame()[3]).toStartWith(" › ◇ Review  tc39/proposal-temporal#2894");

  // The line of #14 is under the line of the review by hand, the line of the owner, the line of the Repo, and the line of No Project.
  setup.mockInput.pressKey("j");
  setup.mockInput.pressKey("j");
  setup.mockInput.pressKey("j");
  setup.mockInput.pressKey("j");
  setup.mockInput.pressKey("j");
  expect(await timeOf(() => setup.mockInput.pressEnter({ shift: true }), () => shows("Agent 2 runs for #14."))).toBeLessThanOrEqual(1000);
  const issueAgent = readAgents(world.db, control.config).find(({ id }) => id === 2);
  expect(issueAgent?.session).toBeNull();
  expect(await timeOf(() => setup.mockInput.pressKey("t"), () => focused.length === 1)).toBeLessThanOrEqual(1000);
  expect(focused).toEqual([issueAgent?.block ?? ""]);
  expect(await timeOf(() => setup.mockInput.pressKey("y"), () => shows("The selected line waits for no yes to promote."))).toBeLessThanOrEqual(1000);

  setup.mockInput.pressKey("k");
  setup.mockInput.pressKey("k");
  setup.mockInput.pressKey("k");
  setup.mockInput.pressKey("k");
  expect(await timeOf(() => setup.mockInput.pressKey("t"), () => focused.length === 2)).toBeLessThanOrEqual(1000);
  expect(await timeOf(() => setup.mockInput.pressKey("s"), () => shows("Ended the review of tc39/proposal-temporal#2894."))).toBeLessThanOrEqual(1000);
  expect(focused[1]).toBe(review.launched.tab.block);
  expect(closed).toEqual([review.launched.tab.block]);
  setup.renderer.destroy();
});

test("E on an Issue with an agent asks a question that names its branch and commits, y ends the agent and closes its tab, and the Issue has no agent again", async () => {
  const world = await board(17);
  const { setup, db, home, focused, closed, waitFor, agent } = world;
  await waitFor((lines) => lines[6]?.includes("#14") === true);
  setup.mockInput.pressKey("j");
  setup.mockInput.pressKey("j");
  setup.mockInput.pressKey("j");
  setup.mockInput.pressKey("E");
  expect((await waitFor((lines) => lines[16]?.includes("no Issue with an agent") === true))[16]).toBe(notice("The selected line is no Issue with an agent."));
  setup.mockInput.pressEnter({ shift: true });
  await waitFor((lines) => lines[6]?.includes("needs you") === true);
  const { block } = agent();

  setup.mockInput.pressKey("E");
  const asked = (await waitFor((lines) => lines.join(" ").includes("End agent 1 of #14?"))).join(" ").replace(/[─\s]+/g, " ");
  const folder = join(dataFolder(home), "worktrees", "data", "14");
  expect(asked).toContain(`End agent 1 of #14? Lander closes its Rex tab, which ends its session. Lander keeps its branch lander/14 in ${folder}, which has no commit that is not on origin/HEAD.`);
  expect(asked).toContain("y yes");
  setup.mockInput.pressKey("n");
  await waitFor((lines) => !lines.join(" ").includes("End agent 1"));
  expect(db.query("SELECT id FROM agent").all()).toEqual([{ id: 1 }]);

  setup.mockInput.pressKey("E");
  await waitFor((lines) => lines.join(" ").includes("End agent 1 of #14?"));
  setup.mockInput.pressKey("y");
  const ready = await waitFor((lines) => lines.includes("   no agent"));
  expect(ready[6]).toBe(" ›     #14  One agent for one Issue");
  expect(ready.join(" ").replace(/[─\s]+/g, " ")).toContain("Ended agent 1 of #14.");
  expect<unknown>(closed).toEqual([block]);
  expect(focused).toEqual([]);
  expect(db.query("SELECT agent_id, issue_id, reason FROM agent_end").all()).toEqual([{ agent_id: 1, issue_id: 1, reason: "by_hand" }]);
  expect([db.query("SELECT id FROM agent").all(), db.query("SELECT count(*) AS count FROM work").get()]).toEqual([[{ id: 1 }], { count: 0 }]);
  expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
  setup.renderer.destroy();
}, 20_000);
