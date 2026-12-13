import { expect, spyOn, test } from "bun:test";
import { chmodSync, rmSync } from "node:fs";
import { join } from "node:path";
import { testRender } from "@opentui/solid";
import { Board } from "../../../src/board/board.tsx";
import { checkConfig } from "../../../src/core/config/load.ts";
import { noTelemetry, scene } from "../../telemetry/scene.ts";

const width = 80;
const height = 12;

/**
 * The board of a home folder with no config.toml and no rows, drawn in this process. `tick` runs the 15 second tick of the board at once,
 * which the test takes from the call of setInterval.
 */
async function board() {
  const world = await scene();
  rmSync(world.configFile);
  world.db.exec("DELETE FROM issue; DELETE FROM repo;");
  const control = { ...world.control, config: await checkConfig(world.configFile, "") };
  const intervals = spyOn(globalThis, "setInterval");
  const setup = await testRender(() => <Board telemetry={noTelemetry} configFile={world.configFile} control={control} focus={async () => undefined} close={async () => undefined} />, { width, height, kittyKeyboard: true });
  const tick = intervals.mock.calls.find(([, delay]) => delay === 15_000)?.[0];
  intervals.mockRestore();
  if (typeof tick !== "function") throw new Error("The board has no 15 second tick.");
  const frame = () => setup.captureCharFrame().split("\n").slice(0, height).map((line) => line.trimEnd());
  const waitFor = async (done: (lines: string[]) => boolean): Promise<string[]> => {
    for (const deadline = Date.now() + 5_000; Date.now() < deadline; await Bun.sleep(10)) {
      await setup.renderOnce();
      if (done(frame())) return frame();
    }
    throw new Error(`The board did not match ${String(done)}:\n${frame().join("\n")}`);
  };
  /** Opens the help, waits until the line above the rule, where the next setup step shows, matches, and closes the help. */
  const step = async (matches: (line: string) => boolean) => {
    setup.mockInput.pressKey("?");
    await waitFor((lines) => lines.at(-1)?.includes("other key close") === true && matches(lines.at(-2) ?? ""));
    setup.mockInput.pressKey("x");
    await waitFor((lines) => lines.at(-1)?.includes("? all keys") === true);
  };
  return { ...world, setup, waitFor, step, tick: () => tick() };
}

const hint = "   New here? Ask your agent to set up Lander.";
/** Whether a line of the board holds the text, as a notice too wide for the rule wraps above it. */
const shows = (text: string) => (lines: string[]) => lines.some((line) => line.includes(text));

test("the board follows config.toml on its tick: the hint goes and the next step moves on, a bad text shows its error one time, and a failed read recovers on the next tick", async () => {
  const { configFile, repo, setup, waitFor, step, tick } = await board();
  await waitFor((lines) => lines.includes(hint));
  await step((line) => line === " Next: add your first Repo. Ask your agent to set up Lander.");

  await Bun.write(join(repo, ".lander.toml"), '[[rungs]]\nname = "dev"\nlive = [{ kind = "branch", branch = "develop" }]\npromote = { kind = "none" }\n');
  await Bun.write(configFile, `[[repos]]\npath = "${repo}"\n`);
  tick();
  await step((line) => line === " Next: name a QA skill for the rungs of data. Ask your agent to tune Lander.");
  expect(await waitFor(() => true)).not.toContain(hint);

  await Bun.write(configFile, '[mission]\nharness = "codex"\n');
  tick();
  await waitFor(shows('mission.harness must be one of "flywheel", "claude", "openai".'));
  setup.mockInput.pressKey("x");
  await waitFor(shows("q quit"));
  // The same bad text shows its error no second time.
  tick();
  await Bun.sleep(100);
  expect((await waitFor(() => true)).at(-1)).toContain("q quit");

  await Bun.write(configFile, `[harness.flywheel]\nqa_skill = "qa"\n\n[[repos]]\npath = "${repo}"\n`);
  chmodSync(configFile, 0o000);
  try {
    tick();
    await waitFor(shows("EACCES"));
  } finally {
    chmodSync(configFile, 0o644);
  }
  setup.mockInput.pressKey("x");
  tick();
  await step((line) => line !== "" && !line.includes("Next:"));
}, 20_000);
