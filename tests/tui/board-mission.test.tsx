import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { join } from "node:path";
import { Board } from "../../src/board/board.tsx";
import type { AbsolutePath } from "../../src/core/config/user-file.ts";
import { dataFolder } from "../../src/core/database.ts";
import { readMissions } from "../../src/core/mission.ts";
import { missionOf } from "../../src/telemetry/mission.ts";
import { scene, startMission, withSession, noSources, noTelemetry } from "../telemetry/scene.ts";

const width = 100;

/** The board of a scene, drawn in this process with the fake harness. `focused` holds each tab that the board focused. */
async function board() {
  const world = await scene();
  const focused: string[] = [];
  const focus = async (block: string) => {
    focused.push(block);
  };
  const { configFile } = world;
  const setup = await testRender(() => <Board sources={noSources} telemetry={noTelemetry} configFile={configFile} control={world.control} focus={focus} close={focus} />, { width, height: 8, kittyKeyboard: true });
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
  await waitFor((lines) => lines[3]?.includes("#14") === true);
  setup.mockInput.pressKey("j");
  setup.mockInput.pressKey("j");
  setup.mockInput.pressEnter({ shift: true });

  const idle = await waitFor((lines) => lines[3]?.includes("idle") === true);
  expect(idle.slice(0, 4)).toEqual([
    "Lander  1 Issue · 1 working",
    "  data 1",
    "    No Project · 0/1 landed",
    "▸     #14  Mission for one payload                                  working · no PR yet  ○ idle",
  ]);
  expect(idle[7]).toBe("Mission 1 runs for #14.");

  fake.report(mission(), { kind: "needs_user", reason: "permission" });
  expect((await waitFor((lines) => lines[3]?.includes("needs you") === true))[3]).toBe(
    "▸     #14  Mission for one payload                working · no PR yet  ◆ needs you · permission",
  );
  setup.mockInput.pressKey("t");
  await waitFor(() => focused.length > 0);
  expect<unknown>(focused).toEqual([mission().block]);

  const lost = mission();
  fake.exit(lost);
  expect((await waitFor((lines) => lines[3]?.includes("lost") === true))[3]).toBe(
    "▸     #14  Mission for one payload                          working · no PR yet  ✕ lost contact",
  );

  setup.mockInput.pressKey("t");
  await waitFor((lines) => lines[3]?.includes("idle") === true && focused.length === 2);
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
    { width, height: 12, kittyKeyboard: true },
  );
  let lines: string[] = [];
  for (const deadline = Date.now() + 5_000; Date.now() < deadline && lines[4]?.includes("idle") !== true; await Bun.sleep(10)) {
    await setup.renderOnce();
    lines = setup.captureCharFrame().split("\n").map((line) => line.trimEnd());
  }
  expect(lines.slice(0, 5)).toEqual([
    "Lander  1 Issue · 1 planned",
    "▸ data 1",
    "    No Project · 0/1 landed",
    "      #14  Mission for one payload                             planned · no mission yet",
    "           Fix the typo in the README                          working · no PR yet       ○ idle",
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
  const setup = await testRender(() => <Board sources={noSources} telemetry={noTelemetry} configFile={configFile} control={world.control} {...tabs} />, { width, height: 8, kittyKeyboard: true });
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
  await waitFor((lines) => lines[3]?.includes("#14") === true);
  setup.mockInput.pressKey("j");
  setup.mockInput.pressKey("j");
  setup.mockInput.pressEnter({ shift: true });
  return { ...world, setup, waitFor, tab };
}

test("a start where the harness asks first shows needs you before the harness has a session, and the line works after the user answers in the tab", async () => {
  const { setup, fake, waitFor, tab } = await askingBoard();
  const asked = await waitFor((lines) => lines[3]?.includes("needs you") === true);
  expect(asked[3]).toBe("▸     #14  Mission for one payload                working · no PR yet  ◆ needs you · permission");
  expect(asked[7]).toBe("Mission 1 runs for #14.");
  expect(tab().session).toBeNull();

  fake.answer(tab().tab);
  const idle = await waitFor((lines) => lines[3]?.includes("idle") === true);
  expect(idle[3]).toBe("▸     #14  Mission for one payload                                  working · no PR yet  ○ idle");
  expect(tab().session).not.toBeNull();
  setup.renderer.destroy();
});

test("a start whose tab closes before the harness has a session gives the reason, and the Issue has no mission again", async () => {
  const { setup, fake, waitFor, tab } = await askingBoard();
  await waitFor((lines) => lines[3]?.includes("needs you") === true);
  fake.exit(tab().tab);
  const failed = await waitFor((lines) => lines[3]?.includes("no mission yet") === true);
  expect(failed[3]).toBe("▸     #14  Mission for one payload                                     planned · no mission yet");
  expect(failed[7]).toStartWith("Mission 1 did not start, because its harness gave no session.");
  setup.renderer.destroy();
});
