import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { join } from "node:path";
import { Board } from "../../src/board/board.tsx";
import type { AbsolutePath } from "../../src/core/config/user-file.ts";
import { dataFolder } from "../../src/core/database.ts";
import { readMissions } from "../../src/core/mission.ts";
import type { HarnessAdapter, Status } from "../../src/harness/contract.ts";
import { type Control, missionOf } from "../../src/telemetry/mission.ts";
import { reviewByHand } from "../../src/telemetry/review/by-hand.ts";
import { fakeGitHub, recording, signedIn } from "../telemetry/fake-github.ts";
import { scene, startMission, withSession, noSources, noTelemetry } from "../telemetry/scene.ts";

const width = 100;

/** The bottom border of the chat box: the idle chat status at the left, and the key hints or a notice at the right. */
const bottom = (keys: string) => ` ╰ ○ idle ${"─".repeat(width - 15 - keys.length)} ${keys} ─╯`;

/** The board of a scene, drawn in this process with the fake harness. `focused` holds each tab that the board focused. */
async function board() {
  const world = await scene();
  const focused: string[] = [];
  const focus = async (block: string) => {
    focused.push(block);
  };
  const { configFile } = world;
  const setup = await testRender(() => <Board sources={noSources} telemetry={noTelemetry} configFile={configFile} control={world.control} focus={focus} close={focus} />, { width, height: 9, kittyKeyboard: true });
  const frame = () => setup.captureCharFrame().split("\n").map((line) => line.trimEnd());
  const waitFor = async (done: (lines: string[]) => boolean): Promise<string[]> => {
    for (const deadline = Date.now() + 5_000; Date.now() < deadline; await Bun.sleep(10)) {
      await setup.renderOnce();
      if (done(frame())) return frame();
    }
    throw new Error(`The board did not match:\n${frame().join("\n")}`);
  };
  const mission = () => {
    const [row] = readMissions(world.db, world.control.config);
    if (row === undefined) throw new Error("No mission runs.");
    return withSession(row);
  };
  return { ...world, setup, focused, waitFor, mission };
}

test("shift+enter starts a mission for the selected Issue, its line shows each status from the harness and lost contact, and t resumes a lost mission", async () => {
  const { setup, fake, focused, waitFor, mission } = await board();
  await waitFor((lines) => lines[5]?.includes("#14") === true);
  setup.mockInput.pressKey("j");
  setup.mockInput.pressKey("j");
  setup.mockInput.pressEnter({ shift: true });

  const idle = await waitFor((lines) => lines[5]?.includes("idle") === true);
  expect(idle.slice(0, 6)).toEqual([
    " ◆ Lander                                                              ◌ telemetry starts  read now",
    " 1 Issue  ◐ 1 working",
    "",
    "   data  1 Issue  ─────────────────────────────────────────────────────────────────────────────────",
    "     No Project  ━━━━━━━━━━  0/1 landed",
    " ›     #14  Mission for one payload                               ◐ working  no PR yet  ○ idle",
  ]);
  expect(idle[8]).toBe(bottom("Mission 1 runs for #14."));

  fake.report(mission(), { kind: "needs_user", reason: "permission" });
  expect((await waitFor((lines) => lines[5]?.includes("needs you") === true))[5]).toBe(
    " ›     #14  Mission for one payload             ◐ working  no PR yet  ◆ needs you · permission",
  );
  setup.mockInput.pressKey("t");
  await waitFor(() => focused.length > 0);
  expect<unknown>(focused).toEqual([mission().block]);

  const lost = mission();
  fake.exit(lost);
  expect((await waitFor((lines) => lines[5]?.includes("lost") === true))[5]).toBe(
    " ›     #14  Mission for one payload                       ◐ working  no PR yet  ✕ lost contact",
  );

  setup.mockInput.pressKey("t");
  await waitFor((lines) => lines[5]?.includes("idle") === true && focused.length === 2);
  expect(mission().session).toBe(lost.session);
  expect(mission().block).not.toBe(lost.block);
  expect<unknown>(focused).toEqual([lost.block, mission().block]);
  setup.renderer.destroy();
});

test("a payload with no Issue shows last in No Project with its request as the title, and t goes to its tab", async () => {
  const world = await scene();
  await startMission(world.control, { kind: "request", repo: "data", text: "Fix the typo in the README" }, "manual");
  const focused: string[] = [];
  const setup = await testRender(
    () => (
      <Board
        sources={noSources} telemetry={noTelemetry}
        configFile={world.configFile}
        control={world.control}
        focus={async (block) => {
          focused.push(block);
        }}
        close={async () => undefined}
      />
    ),
    { width, height: 10, kittyKeyboard: true },
  );
  let lines: string[] = [];
  for (const deadline = Date.now() + 5_000; Date.now() < deadline && lines[6]?.includes("idle") !== true; await Bun.sleep(10)) {
    await setup.renderOnce();
    lines = setup.captureCharFrame().split("\n").map((line) => line.trimEnd());
  }
  expect(lines.slice(0, 7)).toEqual([
    " ◆ Lander                                                              ◌ telemetry starts  read now",
    " 1 Issue  ○ 1 planned",
    "",
    " › data  1 Issue  ─────────────────────────────────────────────────────────────────────────────────",
    "     No Project  ━━━━━━━━━━  0/1 landed",
    "       #14  Mission for one payload                               ○ planned",
    "            Fix the typo in the README                            ◐ working  no PR yet  ○ idle",
  ]);
  setup.mockInput.pressKey("j");
  setup.mockInput.pressKey("j");
  setup.mockInput.pressKey("j");
  setup.mockInput.pressKey("t");
  for (const deadline = Date.now() + 5_000; Date.now() < deadline && focused.length === 0; await Bun.sleep(10)) await setup.renderOnce();
  expect(focused).toEqual([readMissions(world.db, world.control.config)[0]?.block ?? ""]);
  setup.renderer.destroy();
});

/** The board of a scene whose harness asks the user first in the worktree of #14, as a trust dialog of a new folder does. */
async function askingBoard() {
  const world = await scene();
  world.fake.distrust(join(dataFolder(world.home), "worktrees", "data", "14") as AbsolutePath);
  const { configFile } = world;
  const tabs = { focus: async () => undefined, close: async () => undefined };
  const setup = await testRender(() => <Board sources={noSources} telemetry={noTelemetry} configFile={configFile} control={world.control} {...tabs} />, { width, height: 9, kittyKeyboard: true });
  const frame = () => setup.captureCharFrame().split("\n").map((line) => line.trimEnd());
  const waitFor = async (done: (lines: string[]) => boolean): Promise<string[]> => {
    for (const deadline = Date.now() + 5_000; Date.now() < deadline; await Bun.sleep(10)) {
      await setup.renderOnce();
      if (done(frame())) return frame();
    }
    throw new Error(`The board did not match:\n${frame().join("\n")}`);
  };
  const tab = () => {
    const [row] = readMissions(world.db, world.control.config);
    if (row === undefined) throw new Error("No mission runs.");
    return { session: row.session, tab: missionOf(row) };
  };
  await waitFor((lines) => lines[5]?.includes("#14") === true);
  setup.mockInput.pressKey("j");
  setup.mockInput.pressKey("j");
  setup.mockInput.pressEnter({ shift: true });
  return { ...world, setup, waitFor, tab };
}

test("a start where the harness asks first shows needs you before the harness has a session, and the line works after the user answers in the tab", async () => {
  const { setup, fake, waitFor, tab } = await askingBoard();
  const asked = await waitFor((lines) => lines[5]?.includes("needs you") === true);
  expect(asked[5]).toBe(" ›     #14  Mission for one payload             ◐ working  no PR yet  ◆ needs you · permission");
  expect(asked[8]).toBe(bottom("Mission 1 runs for #14."));
  expect(tab().session).toBeNull();

  fake.answer(tab().tab);
  const idle = await waitFor((lines) => lines[5]?.includes("idle") === true);
  expect(idle[5]).toBe(" ›     #14  Mission for one payload                               ◐ working  no PR yet  ○ idle");
  expect(tab().session).not.toBeNull();
  setup.renderer.destroy();
});

test("a start whose tab closes before the harness has a session gives the reason, and the Issue has no mission again", async () => {
  const { setup, fake, waitFor, tab } = await askingBoard();
  await waitFor((lines) => lines[5]?.includes("needs you") === true);
  fake.exit(tab().tab);
  // The reason is wider than the bottom border, so it wraps whole onto the last lines inside the chat box, and the list keeps one line.
  const failed = await waitFor((lines) => lines[3]?.endsWith("○ planned") === true);
  expect(failed[3]).toBe(" ›     #14  Mission for one payload                                                  ○ planned");
  const reason = failed.slice(6, 8).map((line) => line.slice(3, -1).trim()).join(" ");
  expect(reason).toMatch(/^Mission 1 did not start, because its harness gave no session\. Error: The program of the fake tab \S+ exited before the user answered its question\.$/);
  expect(failed[8]).toStartWith(" ╰ ○ idle ─");
  setup.renderer.destroy();
});

/** The status of a harness that gives none, as Flywheel gives no status for a tab whose harness has no session yet. It ends when its consumer stops it. */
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

test("each key of a mission acts in 1 second or less while its harness gives no status, as Flywheel does for a tab with no session", async () => {
  const world = await scene("[review_queue]\nenabled = false\n");
  const repos = world.control.config.repos.map((repo) => ({ ...repo, github: ["tc39/proposal-temporal"] }));
  const silent: HarnessAdapter = { ...world.control.adapterFor("flywheel"), status: noStatus };
  const github = fakeGitHub(signedIn("GClunies", await recording("reviews-tc39-proposal-temporal"))).github;
  const control: Control = { ...world.control, config: { ...world.control.config, repos }, adapterFor: () => silent, github };
  const review = await reviewByHand(control, "tc39/proposal-temporal#2894", undefined);
  if (review.kind !== "started") throw new Error("The review by hand did not start.");
  // The harness asks the user first in the worktree of #14, so the mission of #14 gets a tab and no session.
  world.fake.distrust(join(dataFolder(world.home), "worktrees", "data", "14") as AbsolutePath);
  const focused: string[] = [];
  const closed: string[] = [];
  const tabs = { focus: async (block: string) => void focused.push(block), close: async (block: string) => void closed.push(block) };
  const height = 11;
  const setup = await testRender(() => <Board sources={noSources} telemetry={noTelemetry} configFile={world.configFile} control={control} {...tabs} />, { width, height, kittyKeyboard: true });
  const frame = () => setup.captureCharFrame().split("\n").slice(0, height).map((line) => line.trimEnd());
  /** Whether the whole notice shows: in the bottom border of the chat box, the last line of the board, or wrapped onto the last lines inside the box. */
  const shows = (notice: string) => {
    const inside = frame().filter((line) => line.startsWith(" │ ")).map((line) => line.slice(3, -1).trim());
    return frame()[height - 1]?.endsWith(` ${notice} ─╯`) === true || inside.join(" ").endsWith(notice);
  };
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
  await timeOf(() => undefined, () => frame()[7]?.includes("#14") === true);
  expect(frame()[3]).toStartWith(" › ◇ Review  tc39/proposal-temporal#2894");

  // The line of #14 is under the line of the review by hand, the line of the Repo, and the line of No Project.
  setup.mockInput.pressKey("j");
  setup.mockInput.pressKey("j");
  setup.mockInput.pressKey("j");
  expect(await timeOf(() => setup.mockInput.pressEnter({ shift: true }), () => shows("Mission 2 runs for #14."))).toBeLessThanOrEqual(1000);
  const issueMission = readMissions(world.db, control.config).find(({ id }) => id === 2);
  expect(issueMission?.session).toBeNull();
  expect(await timeOf(() => setup.mockInput.pressKey("t"), () => focused.length === 1)).toBeLessThanOrEqual(1000);
  expect(focused).toEqual([issueMission?.block ?? ""]);
  expect(await timeOf(() => setup.mockInput.pressKey("m"), () => shows("The selected line waits for no yes to merge."))).toBeLessThanOrEqual(1000);
  expect(await timeOf(() => setup.mockInput.pressKey("y"), () => shows("The selected line waits for no yes to promote."))).toBeLessThanOrEqual(1000);

  setup.mockInput.pressKey("k");
  setup.mockInput.pressKey("k");
  setup.mockInput.pressKey("k");
  const notWorking = "Lander gives the yes only while the review mission works or is idle. Press t to go to its tab.";
  expect(await timeOf(() => setup.mockInput.pressKey("y"), () => shows(notWorking))).toBeLessThanOrEqual(1000);
  expect(await timeOf(() => setup.mockInput.pressKey("t"), () => focused.length === 2)).toBeLessThanOrEqual(1000);
  expect(await timeOf(() => setup.mockInput.pressKey("s"), () => shows("Ended the review of tc39/proposal-temporal#2894."))).toBeLessThanOrEqual(1000);
  expect(focused[1]).toBe(review.launched.tab.block);
  expect(closed).toEqual([review.launched.tab.block]);
  setup.renderer.destroy();
});
