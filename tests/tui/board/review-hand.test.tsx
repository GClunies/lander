import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { Board } from "../../../src/board/board.tsx";
import { readAgents } from "../../../src/core/agent.ts";
import type { RexBlockId } from "../../../src/harness/contract.ts";
import type { Control } from "../../../src/telemetry/agent.ts";
import { reviewByHand } from "../../../src/telemetry/review/by-hand.ts";
import { pollReviewQueue } from "../../../src/telemetry/review/poll.ts";
import { fakeGitHub, recording } from "../../telemetry/fake-github.ts";
import { scene, noTelemetry, withSession } from "../../telemetry/scene.ts";

const width = 100;
const height = 16;
const temporal = ["tc39/proposal-temporal"];

/**
 * The board of a scene whose Repo names tc39/proposal-temporal, with the rows of the recorded open PRs, drawn in this process with the
 * fake harness. `focused` and `closed` hold each tab that the board focused and closed.
 */
async function board(toml: string) {
  const world = await scene(toml, undefined, temporal);
  const answers = await recording("reviews-tc39-proposal-temporal");
  const github = fakeGitHub((request) => answers[request]).github;
  const control: Control = { ...world.control, github };
  await pollReviewQueue(world.db, github, { enabled: true }, control.config.repos, () => undefined);
  const focused: string[] = [];
  const closed: string[] = [];
  const tabs = { focus: async (block: RexBlockId) => void focused.push(block), close: async (block: RexBlockId) => void closed.push(block) };
  const { configFile } = world;
  const setup = await testRender(() => <Board telemetry={noTelemetry} configFile={configFile} control={control} {...tabs} />, { width, height, kittyKeyboard: true });
  const frame = () => setup.captureCharFrame().split("\n").slice(0, height).map((line) => line.trimEnd());
  const waitFor = async (done: (lines: string[]) => boolean): Promise<string[]> => {
    for (const deadline = Date.now() + 5_000; Date.now() < deadline; await Bun.sleep(10)) {
      await setup.renderOnce();
      if (done(frame())) return frame();
    }
    throw new Error(`The board did not match:\n${frame().join("\n")}`);
  };
  const agents = () => readAgents(world.db, control.config);
  return { ...world, control, setup, waitFor, focused, closed, agents };
}

/** The rule on the last line with the key hints at the right, and with a notice at the left. */
const keys = (hints: string) => ` ${"─".repeat(width - 6 - hints.length)} ${hints} ──`;
const notice = (text: string) => ` ── ${text} ${"─".repeat(width - 6 - text.length)}`;
const repoLine = (marker: string) => ` ${marker} data  1 Issue  ${"─".repeat(81)}`;
const queueIdle = " › ◇ Review queue 1  tc39/proposal-temporal#3344  fix: step months arithmeticall…  Goldloli  ○ idle";
const handIdle = "   ◇ Review  tc39/proposal-temporal#2894  WIP: Cookbook example showing how to ha…  ptomato  ○ idle";

test("a review by hand from lander review shows on its own line next to the review of the queue, y gives the yes, and s ends it and closes its tab", async () => {
  const { control, setup, fake, waitFor, focused, closed, agents } = await board('[review_queue]\nrules = [{ title = "^fix" }]\n');
  await waitFor((lines) => lines[3]?.includes("Review queue") === true);
  setup.mockInput.pressEnter({ shift: true });
  await waitFor((lines) => lines[3]?.endsWith("idle") === true);
  const [queued] = agents();
  if (queued === undefined) throw new Error("No review of the queue.");

  // `lander review` runs in another process, and the board sees its rows on the next read of the database. In this process, R reads it.
  const review = await reviewByHand(control, "https://github.com/tc39/proposal-temporal/pull/2894");
  if (review.kind !== "started") throw new Error("The review by hand did not start.");
  setup.mockInput.pressKey("R");
  const started = await waitFor((lines) => lines[4]?.endsWith("idle") === true);
  expect(started.slice(3, 7)).toEqual([queueIdle, handIdle, "", repoLine(" ")]);
  // Both tabs run: the review of the queue and the review by hand, and no tab closed.
  const [, byHand] = agents();
  if (byHand === undefined) throw new Error("No review by hand.");
  expect(byHand.block).not.toBe(queued.block);
  expect(closed).toEqual([]);
  expect(focused).toEqual([]);

  setup.mockInput.pressKey("j");
  expect((await waitFor((lines) => lines[15]?.includes("t tab") === true))[15]).toBe(keys("t tab  y post  s end  ? all keys  q quit"));
  setup.mockInput.pressKey("y");
  await waitFor((lines) => lines[15]?.includes("posts") === true);
  expect(fake.prompts(withSession(byHand).session).slice(1)).toEqual(["The user says yes to your draft review of tc39/proposal-temporal#2894. Post it on GitHub now."]);
  setup.mockInput.pressKey("s");
  const ended = await waitFor((lines) => lines[15]?.includes("Ended") === true);
  expect(ended[15]).toBe(notice("Ended the review of tc39/proposal-temporal#2894."));
  expect(ended.slice(3, 6)).toEqual([queueIdle.replace("›", " "), "", repoLine("›")]);
  expect(closed).toEqual([byHand.block]);
  expect(agents().map(({ id }) => id)).toEqual([queued.id]);
  setup.renderer.destroy();
}, 20_000);

test("with enabled = false, each review by hand of the GitHub repository of the Repo shows on its own line", async () => {
  const { control, setup, waitFor } = await board("[review_queue]\nenabled = false\n");
  expect((await waitFor((lines) => lines[5]?.includes("#14") === true))[3]).toBe(repoLine("›"));
  await reviewByHand(control, "tc39/proposal-temporal#2894");
  await reviewByHand(control, "tc39/proposal-temporal#3317");
  setup.mockInput.pressKey("R");
  const both = await waitFor((lines) => lines[4]?.includes("#3317") === true);
  expect(both.slice(3, 7).map((line) => line.slice(0, 40))).toEqual([" › ◇ Review  tc39/proposal-temporal#2894", "   ◇ Review  tc39/proposal-temporal#3317", "", repoLine(" ").slice(0, 40)]);
  setup.renderer.destroy();
});
