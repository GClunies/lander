import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { Board } from "../../src/board/board.tsx";
import { readMissions } from "../../src/core/mission.ts";
import type { RexBlockId } from "../../src/harness/contract.ts";
import type { GitHub } from "../../src/telemetry/github.ts";
import type { Control } from "../../src/telemetry/mission.ts";
import { pollReviewQueue } from "../../src/telemetry/review/poll.ts";
import { fakeGitHub, recording } from "../telemetry/fake-github.ts";
import { scene, noSources, noTelemetry, withSession } from "../telemetry/scene.ts";

const width = 100;
const height = 16;
const temporal = ["tc39/proposal-temporal"];

/**
 * The board of a scene whose Repo names tc39/proposal-temporal, with the rows of the recorded open PRs, drawn in this process with the
 * fake harness. Each read of GitHub waits until the test releases it, so the test sees the check run. `focused` and `closed` hold each
 * tab that the board focused and closed.
 */
async function board(toml: string) {
  const world = await scene(`${toml}[chat]\nheight_percent = 40\n`);
  const answers = await recording("reviews-tc39-proposal-temporal");
  const recorded = fakeGitHub((request) => answers[request]).github;
  const reads: PromiseWithResolvers<void>[] = [];
  const github: GitHub = {
    get: (path, shape) => recorded.get(path, shape),
    graphql: async (query, variables, shape) => {
      const read = Promise.withResolvers<void>();
      reads.push(read);
      await read.promise;
      return recorded.graphql(query, variables, shape);
    },
  };
  const repos = world.control.config.repos.map((repo) => ({ ...repo, github: temporal }));
  const control: Control = { ...world.control, config: { ...world.control.config, repos }, github };
  await pollReviewQueue(world.db, recorded, { enabled: true }, repos, () => undefined);
  const focused: string[] = [];
  const closed: string[] = [];
  const tabs = { focus: async (block: RexBlockId) => void focused.push(block), close: async (block: RexBlockId) => void closed.push(block) };
  const { configFile } = world;
  const setup = await testRender(() => <Board sources={noSources} telemetry={noTelemetry} configFile={configFile} control={control} {...tabs} />, { width, height, kittyKeyboard: true });
  const frame = () => setup.captureCharFrame().split("\n").slice(0, height).map((line) => line.trimEnd());
  const waitFor = async (done: (lines: string[]) => boolean): Promise<string[]> => {
    for (const deadline = Date.now() + 5_000; Date.now() < deadline; await Bun.sleep(10)) {
      await setup.renderOnce();
      if (done(frame())) return frame();
    }
    throw new Error(`The board did not match:\n${frame().join("\n")}`);
  };
  const send = async (text: string) => {
    await setup.mockInput.typeText(text);
    setup.mockInput.pressEnter();
  };
  /** Releases the next read of GitHub. */
  const release = async () => {
    for (const deadline = Date.now() + 5_000; reads.length === 0; await Bun.sleep(5)) if (Date.now() > deadline) throw new Error("No read of GitHub.");
    reads.shift()?.resolve();
  };
  const missions = () => readMissions(world.db, control.config);
  return { ...world, control, setup, waitFor, send, release, focused, closed, missions };
}

const rule = `── Chat ${"─".repeat(width - 8)}`;
const queueLine = "▸ Review queue 1  tc39/proposal-temporal#3344  fix: step months arithmetically when count…  Goldloli";
const queueIdle = "▸ Review queue 1  tc39/proposal-temporal#3344  fix: step months arithmetically wh…  Goldloli  ○ idle";
const handIdle = "  Review  tc39/proposal-temporal#2894  WIP: Cookbook example showing how to handle…  ptomato  ○ idle";

test("/review starts a review by hand in a new tab next to the review of the queue, refuses a merged PR, and goes to the tab of a PR that has a mission", async () => {
  const { setup, fake, starts, waitFor, send, release, focused, closed, missions } = await board('[review_queue]\nrules = [{ title = "^fix" }]\n');
  expect((await waitFor((lines) => lines[1]?.includes("Review queue") === true))[1]).toBe(queueLine);
  setup.mockInput.pressEnter({ shift: true });
  expect((await waitFor((lines) => lines[1]?.endsWith("idle") === true))[1]).toBe(queueIdle);
  const [queued] = missions();
  if (queued === undefined) throw new Error("No review of the queue.");

  setup.mockInput.pressTab();
  await setup.mockInput.typeText("/");
  const listed = await waitFor((lines) => lines[13]?.startsWith("  /review") === true);
  expect(listed.slice(12, 15)).toEqual(["  /lander-setup  configure Lander with a guided set of questions", "  /review        start the review of a PR in a new tab: /review <PR>", "› /▏"]);
  setup.mockInput.pressBackspace();

  await send("/review https://github.com/tc39/proposal-temporal/pull/2894");
  const checking = await waitFor((lines) => lines.includes("  checking the PR on GitHub…"));
  expect(checking.slice(9, 12)).toEqual([rule, "› /review https://github.com/tc39/proposal-temporal/pull/2894", "  checking the PR on GitHub…"]);
  // The keys of the board do not wait for GitHub.
  setup.mockInput.pressTab();
  setup.mockInput.pressKey("j");
  expect((await waitFor((lines) => lines[2]?.startsWith("▸") === true))[2]).toBe("▸ data 1");
  setup.mockInput.pressKey("k");
  await release();
  const started = await waitFor((lines) => lines[2]?.endsWith("idle") === true);
  expect(started.slice(1, 4)).toEqual([queueIdle, handIdle, "  data 1"]);
  expect(started.slice(9, 11)).toEqual([rule, "› /review https://github.com/tc39/proposal-temporal/pull/2894"]);
  expect(started[11]).toBe("  Mission 2 reviews tc39/proposal-temporal#2894 in a new tab.");
  // Both tabs run: the review of the queue and the review by hand, and no tab closed.
  const [, byHand] = missions();
  if (byHand === undefined) throw new Error("No review by hand.");
  expect(byHand.block).not.toBe(queued.block);
  expect(closed).toEqual([]);
  const [prompt = ""] = fake.prompts(withSession(byHand).session);
  expect(prompt).toStartWith("Your review is the PR tc39/proposal-temporal#2894 of ptomato: WIP: Cookbook example showing how to handle icalendar time zones\n");
  expect(prompt).toContain("Post nothing to GitHub before the yes of the user.");

  // A number names a PR of the GitHub repository of the selected line, here the review queue.
  setup.mockInput.pressTab();
  await send("/review 3333");
  await release();
  const refused = await waitFor((lines) => lines.some((line) => line.includes("merged")));
  expect(refused.slice(9, 12)).toEqual([rule, "› /review 3333", "  tc39/proposal-temporal#3333 is merged. Lander reviews only an open PR."]);

  await send("/review 3344");
  const running = await waitFor((lines) => lines.some((line) => line.includes("already")));
  expect(running.slice(9, 12)).toEqual([rule, "› /review 3344", "  tc39/proposal-temporal#3344 has the review mission 1 already, so Lander goes to its tab."]);
  expect(focused).toEqual([queued.block]);
  expect(starts).toHaveLength(2);

  // On the line of the review by hand, y gives the yes, and s ends the review and closes its tab.
  setup.mockInput.pressTab();
  setup.mockInput.pressKey("j");
  expect((await waitFor((lines) => lines[15]?.startsWith("t tab") === true))[15]).toBe("t tab · y post · s end · ? all keys · q quit");
  setup.mockInput.pressKey("y");
  await waitFor((lines) => lines[15]?.includes("posts") === true);
  expect(fake.prompts(withSession(byHand).session).slice(1)).toEqual(["The user says yes to your draft review of tc39/proposal-temporal#2894. Post it on GitHub now."]);
  setup.mockInput.pressKey("s");
  const ended = await waitFor((lines) => lines[15]?.startsWith("Ended") === true);
  expect(ended[15]).toBe("Ended the review of tc39/proposal-temporal#2894.");
  expect(ended.slice(1, 3)).toEqual([queueIdle.replace("▸", " "), "▸ data 1"]);
  expect(closed).toEqual([byHand.block]);
  expect(missions().map(({ id }) => id)).toEqual([queued.id]);
  setup.renderer.destroy();
}, 20_000);

test("with enabled = false, /review on a Repo line starts reviews by hand of the GitHub repository of the Repo, each on its own line", async () => {
  const { setup, waitFor, send, release } = await board("[review_queue]\nenabled = false\n");
  expect((await waitFor((lines) => lines[3]?.includes("#14") === true))[1]).toBe("▸ data 1");
  setup.mockInput.pressTab();
  await send("/review 2894");
  await release();
  await waitFor((lines) => lines[1]?.includes("#2894") === true);
  await send("/review 3317");
  await release();
  const both = await waitFor((lines) => lines[2]?.includes("#3317") === true);
  expect(both.slice(1, 4).map((line) => line.slice(0, 37))).toEqual(["▸ Review  tc39/proposal-temporal#2894", "  Review  tc39/proposal-temporal#3317", "  data 1"]);
  setup.renderer.destroy();
});

test("two /review of one PR with no wait start one mission in one tab", async () => {
  const { setup, starts, waitFor, send, release, missions } = await board("[review_queue]\nenabled = false\n");
  await waitFor((lines) => lines[3]?.includes("#14") === true);
  setup.mockInput.pressTab();
  await send("/review 2894");
  await send("/review 2894");
  await release();
  await release();
  const answered = await waitFor((lines) => lines.some((line) => /starts already|already, so Lander goes to its tab/.test(line)) && lines[1]?.endsWith("idle") === true);
  expect(answered.filter((line) => line.includes("Review  tc39/proposal-temporal#2894"))).toHaveLength(1);
  expect(starts).toHaveLength(1);
  expect(missions()).toHaveLength(1);
  setup.renderer.destroy();
});
