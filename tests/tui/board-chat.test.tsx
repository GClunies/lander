import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { join } from "node:path";
import { Board } from "../../src/board/board.tsx";
import type { HarnessName } from "../../src/core/config/user-file.ts";
import { readMissions } from "../../src/core/mission.ts";
import type { HarnessAdapter, Launch } from "../../src/harness/contract.ts";
import type { Control } from "../../src/telemetry/mission.ts";
import { scene } from "../telemetry/scene.ts";

const width = 100;
const listFooter = "enter open · / filter · d show landed · ? all keys · q quit";
const chatFooter = "enter ask · tab back to the board";

/**
 * The board of a scene with the TOML of the test, drawn in this process with the fake harness. Each `ask` waits until the test settles it.
 * `calls` holds each operation of the contract that reached the harness, and `harnesses` each harness name that the board asked for.
 */
async function board(toml: string, height: number) {
  const world = await scene(toml);
  const calls: string[] = [];
  const harnesses: HarnessName[] = [];
  const asks: { launch: Launch; question: string; signal: AbortSignal | undefined; answer: PromiseWithResolvers<string> }[] = [];
  const adapter: HarnessAdapter = {
    start: (request) => {
      calls.push("start");
      return world.fake.start(request);
    },
    resume: (session, launch) => {
      calls.push("resume");
      return world.fake.resume(session, launch);
    },
    deliver: (mission, fact) => {
      calls.push("deliver");
      return world.fake.deliver(mission, fact);
    },
    status: (mission) => {
      calls.push("status");
      return world.fake.status(mission);
    },
    ask: (launch, question, signal) => {
      calls.push("ask");
      const answer = Promise.withResolvers<string>();
      asks.push({ launch, question, signal, answer });
      return answer.promise;
    },
    probes: () => world.fake.probes(),
  };
  const control: Control = {
    ...world.control,
    adapterFor: (harness) => {
      harnesses.push(harness);
      return adapter;
    },
  };
  const configFile = join(world.home, ".config", "lander", "config.toml");
  const setup = await testRender(() => <Board configFile={configFile} control={control} focus={async () => undefined} close={async () => undefined} />, { width, height, kittyKeyboard: true });
  const frame = () => setup.captureCharFrame().split("\n").slice(0, height).map((line) => line.trimEnd());
  const waitFor = async (done: (lines: string[]) => boolean): Promise<string[]> => {
    for (const deadline = Date.now() + 5_000; Date.now() < deadline; await Bun.sleep(10)) {
      await setup.renderOnce();
      if (done(frame())) return frame();
    }
    throw new Error(`The board did not match:\n${frame().join("\n")}`);
  };
  const askedAt = async (count: number) => {
    await waitFor(() => asks.length === count);
    const asked = asks[count - 1];
    if (asked === undefined) throw new Error(`The harness got ${asks.length} questions.`);
    return asked;
  };
  return { ...world, setup, calls, harnesses, askedAt, frame, waitFor };
}

const rule = `── Chat ${"─".repeat(width - 8)}`;

test("a question goes to ask of the chat harness with the rows and stages, the board works while the answer loads, and the answer shows", async () => {
  const toml = '[chat]\nharness = "claude"\ncommand = "claude --permission-mode plan"\nheight_percent = 50\n';
  const { setup, db, control, repo, starts, calls, harnesses, askedAt, waitFor } = await board(toml, 16);
  const first = await waitFor((lines) => lines[3]?.includes("#14") === true);
  // 50 percent of 16 lines: the rule, six lines for the answer, and the input line, above the footer.
  expect(first.slice(7)).toEqual([rule, "", "", "", "", "", "", "  tab ask about the planned work", listFooter]);

  setup.mockInput.pressTab();
  expect((await waitFor((lines) => lines[15] === chatFooter)).slice(14)).toEqual(["› ▏", chatFooter]);
  await setup.mockInput.typeText("What blocks #14?");
  setup.mockInput.pressEnter();
  const loading = await waitFor((lines) => lines[9]?.includes("waiting") === true);
  expect(loading.slice(7, 10)).toEqual([rule, "› What blocks #14?", "  waiting for the answer…"]);
  expect(loading[14]).toBe("› ▏");

  const asked = await askedAt(1);
  expect(harnesses).toEqual(["claude"]);
  expect<unknown>(asked.launch).toEqual({ command: "claude --permission-mode plan", folder: repo });
  expect(asked.question).toContain("data · 1 Issue\n  No Project · 0/1 landed\n    #14 Mission for one payload · planned · no mission yet\n");
  expect(asked.question.endsWith("The question: What blocks #14?")).toBe(true);

  // The board takes its keys while the answer loads.
  setup.mockInput.pressTab();
  setup.mockInput.pressKey("j");
  setup.mockInput.pressKey("j");
  const moved = await waitFor((lines) => lines[3]?.startsWith("▸") === true);
  expect(moved.slice(1, 4).map((line) => line.slice(0, 20))).toEqual(["  data 1", "    No Project · 0/1", "▸     #14  Mission f"]);
  expect(moved[9]).toBe("  waiting for the answer…");
  expect(moved[15]).toBe(listFooter);

  asked.answer.resolve("Nothing blocks #14. It has no mission yet.");
  const answered = await waitFor((lines) => lines[9]?.includes("Nothing") === true);
  expect(answered.slice(7, 11)).toEqual([rule, "› What blocks #14?", "  Nothing blocks #14. It has no mission yet.", ""]);

  // The chat only answers: no other operation reached the harness, and no mission started.
  expect(calls).toEqual(["ask"]);
  expect(starts).toEqual([]);
  expect(readMissions(db, control.config)).toEqual([]);
  setup.renderer.destroy();
});

test("tab moves the focus to the chat box and back, + and - change its height, and c hides it and shows it", async () => {
  const { setup, waitFor } = await board("", 20);
  // The default of chat.height_percent is 30: 6 of 20 lines.
  const ruleAt = (lines: string[]) => lines.indexOf(rule);
  expect(ruleAt(await waitFor((lines) => lines[3]?.includes("#14") === true))).toBe(13);
  setup.mockInput.pressKey("+");
  expect(ruleAt(await waitFor((lines) => ruleAt(lines) !== 13))).toBe(11);
  setup.mockInput.pressKey("-");
  setup.mockInput.pressKey("-");
  expect(ruleAt(await waitFor((lines) => ruleAt(lines) !== 11 && ruleAt(lines) !== 13))).toBe(15);
  for (const _ of Array.from({ length: 5 })) setup.mockInput.pressKey("-");
  // The least is 10 percent, and the chat box keeps its rule, one line, and the input line.
  expect(ruleAt(await waitFor((lines) => ruleAt(lines) === 16))).toBe(16);

  setup.mockInput.pressKey("c");
  expect(ruleAt(await waitFor((lines) => ruleAt(lines) === -1))).toBe(-1);
  setup.mockInput.pressKey("c");
  expect(ruleAt(await waitFor((lines) => ruleAt(lines) !== -1))).toBe(16);

  setup.mockInput.pressKey("c");
  await waitFor((lines) => ruleAt(lines) === -1);
  setup.mockInput.pressTab();
  const focused = await waitFor((lines) => lines[19] === chatFooter);
  expect(focused.slice(16)).toEqual([rule, "", "› ▏", chatFooter]);
  await setup.mockInput.typeText("j");
  setup.mockInput.pressTab();
  const back = await waitFor((lines) => lines[19] === listFooter);
  expect(back.slice(16)).toEqual([rule, "", "  j", listFooter]);
  setup.renderer.destroy();
});

test("a new question stops and replaces the last one, an error of the harness shows in the chat box, and q stops a question that loads", async () => {
  const { setup, askedAt, frame, waitFor } = await board("", 16);
  await waitFor((lines) => lines[3]?.includes("#14") === true);
  setup.mockInput.pressTab();
  await setup.mockInput.typeText("first");
  setup.mockInput.pressEnter();
  const first = await askedAt(1);
  await setup.mockInput.typeText("second");
  setup.mockInput.pressEnter();
  const second = await askedAt(2);
  expect([first.signal?.aborted, second.signal?.aborted]).toEqual([true, false]);

  second.answer.reject(new Error('"claude" in /tmp exited with code 1: Not logged in'));
  const failed = await waitFor((lines) => lines.some((line) => line.includes("Not logged in")));
  first.answer.resolve("The answer to the first question.");
  await Bun.sleep(50);
  await setup.renderOnce();
  expect(frame()).toEqual(failed);
  // 30 percent of 16 lines is 5 lines, so the rule is on line 10.
  expect(failed.slice(10, 13)).toEqual([rule, "› second", '  "claude" in /tmp exited with code 1: Not logged in']);

  await setup.mockInput.typeText("third");
  setup.mockInput.pressEnter();
  const third = await askedAt(3);
  setup.mockInput.pressTab();
  setup.mockInput.pressKey("q");
  // q quits the board, so the test waits for the abort with no frame.
  for (const deadline = Date.now() + 5_000; third.signal?.aborted !== true && Date.now() < deadline; ) await Bun.sleep(10);
  expect(third.signal?.aborted).toBe(true);
});
