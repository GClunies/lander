import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { Board } from "../../src/board/board.tsx";
import type { HarnessName } from "../../src/core/config/user-file.ts";
import { readMissions } from "../../src/core/mission.ts";
import type { HarnessAdapter, Launch } from "../../src/harness/contract.ts";
import type { Control } from "../../src/telemetry/mission.ts";
import type { TelemetryWatch } from "../../src/telemetry/process/background.ts";
import { scene, noSources, noTelemetry } from "../telemetry/scene.ts";

const width = 100;
const listKeys = "enter open  / filter  d show landed  ? all keys  q quit";
const chatKeys = "enter ask  tab back to the board";

/** A border line of the chat box, with its texts at the left and the right, and one cell of margin at each side. */
const border = (left: string, right: string) => ` ${left}${"─".repeat(width - 2 - left.length - right.length)}${right}`;
const top = (harness: string) => border("╭ Chat ", ` ${harness} · ask only ─╮`);
const bottom = (status: string, keys: string) => border(`╰ ${status} `, ` ${keys} ─╯`);
/** A line inside the chat box. */
const inside = (text: string) => ` │ ${text.padEnd(width - 6)} │`;
const placeholder = inside("› Ask about the planned work…");

/**
 * The board of a scene with the TOML of the test, drawn in this process with the fake harness. Each `ask` waits until the test settles it.
 * `calls` holds each operation of the contract that reached the harness, and `harnesses` each harness name that the board asked for.
 */
async function board(toml: string, height: number, telemetry = noTelemetry) {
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
  const { configFile } = world;
  const setup = await testRender(() => <Board sources={noSources} telemetry={telemetry} configFile={configFile} control={control} focus={async () => undefined} close={async () => undefined} />, { width, height, kittyKeyboard: true });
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

test("a question goes to ask of the chat harness with the rows and stages, the board works while the answer loads, and the answer shows", async () => {
  const toml = '[chat]\nharness = "claude"\ncommand = "claude --permission-mode plan"\nheight_percent = 50\n';
  const { setup, db, control, repo, starts, calls, harnesses, askedAt, waitFor } = await board(toml, 16);
  const first = await waitFor((lines) => lines[5]?.includes("#14") === true);
  // 50 percent of 16 lines allows 8 lines, but the chat box holds only its input line, so it takes 3 lines: the last line is its bottom border.
  expect(first.slice(13)).toEqual([top("claude"), placeholder, bottom("○ idle", listKeys)]);

  setup.mockInput.pressTab();
  expect((await waitFor((lines) => lines[15] === bottom("○ idle", chatKeys))).slice(13)).toEqual([top("claude"), inside("› ▏"), bottom("○ idle", chatKeys)]);
  await setup.mockInput.typeText("What blocks #14?");
  setup.mockInput.pressEnter();
  const loading = await waitFor((lines) => lines[15]?.includes("waiting") === true);
  expect(loading.slice(12)).toEqual([top("claude"), inside("› What blocks #14?"), inside("› ▏"), bottom("◌ waiting for the answer…", chatKeys)]);

  const asked = await askedAt(1);
  expect(harnesses).toEqual(["claude"]);
  expect<unknown>(asked.launch).toEqual({ command: "claude --permission-mode plan", folder: repo });
  expect(asked.question).toContain("data · 1 Issue\n  No Project · 0/1 landed\n    #14 Mission for one payload · planned · no mission yet\n");
  expect(asked.question.endsWith("The question: What blocks #14?")).toBe(true);

  // The board takes its keys while the answer loads.
  setup.mockInput.pressTab();
  setup.mockInput.pressKey("j");
  setup.mockInput.pressKey("j");
  const moved = await waitFor((lines) => lines[5]?.startsWith(" ›") === true);
  expect(moved.slice(3, 6).map((line) => line.slice(0, 20))).toEqual(["   data  1 Issue  ──", "     No Project  ━━━", " ›     #14  Mission "]);
  expect(moved.slice(13)).toEqual([inside("› What blocks #14?"), placeholder, bottom("◌ waiting for the answer…", listKeys)]);

  asked.answer.resolve("Nothing blocks #14. It has no mission yet.");
  const answered = await waitFor((lines) => lines.some((line) => line.includes("Nothing")));
  expect(answered.slice(11)).toEqual([top("claude"), inside("› What blocks #14?"), inside("  Nothing blocks #14. It has no mission yet."), placeholder, bottom("○ idle", listKeys)]);

  // The chat only answers: no other operation reached the harness, and no mission started.
  expect(calls).toEqual(["ask"]);
  expect(starts).toEqual([]);
  expect(readMissions(db, control.config)).toEqual([]);
  setup.renderer.destroy();
});

test("tab moves the focus to the chat box and back, + and - change its height, and c hides it and shows it", async () => {
  const { setup, askedAt, waitFor } = await board("", 20);
  const boxAt = (lines: string[]) => lines.indexOf(top("flywheel"));
  // With only its input line, the chat box takes 3 lines.
  const empty = await waitFor((lines) => lines[5]?.includes("#14") === true);
  expect(empty.slice(17)).toEqual([top("flywheel"), placeholder, bottom("○ idle", listKeys)]);

  setup.mockInput.pressTab();
  await setup.mockInput.typeText("Why?");
  setup.mockInput.pressEnter();
  (await askedAt(1)).answer.resolve(Array.from({ length: 20 }, (_, at) => `Line ${at + 1} of the answer.`).join("\n"));
  setup.mockInput.pressTab();
  // The answer has more lines than the chat box can hold, so the box grows to the default of chat.height_percent, 30 percent: 6 of 20 lines.
  const answer = (count: number) => [inside("› Why?"), ...Array.from({ length: count }, (_, at) => inside(`  Line ${at + 1} of the answer.`)), placeholder];
  const grown = await waitFor((lines) => boxAt(lines) === 14 && lines[19] === bottom("○ idle", listKeys));
  expect(grown.slice(15, 19)).toEqual(answer(2));
  setup.mockInput.pressKey("+");
  // 40 percent: 8 lines, so 2 more lines of the answer show.
  expect((await waitFor((lines) => boxAt(lines) !== 14)).slice(12)).toEqual([top("flywheel"), ...answer(4), bottom("○ idle", listKeys)]);
  setup.mockInput.pressKey("-");
  setup.mockInput.pressKey("-");
  // 20 percent: 4 lines, so the box shows no line of the answer.
  expect((await waitFor((lines) => boxAt(lines) !== 12 && boxAt(lines) !== 14)).slice(16)).toEqual([top("flywheel"), ...answer(0), bottom("○ idle", listKeys)]);
  for (const _ of Array.from({ length: 5 })) setup.mockInput.pressKey("-");
  // The least is 10 percent, and the chat box keeps its borders and the input line.
  expect((await waitFor((lines) => boxAt(lines) === 17)).slice(17)).toEqual([top("flywheel"), placeholder, bottom("○ idle", listKeys)]);

  setup.mockInput.pressKey("c");
  // With the chat box hidden, the keys sit at the right of the last line alone.
  const hidden = await waitFor((lines) => boxAt(lines) === -1);
  expect(hidden[19]).toBe(listKeys.padStart(width - 1));
  setup.mockInput.pressKey("c");
  expect(boxAt(await waitFor((lines) => boxAt(lines) !== -1))).toBe(17);

  setup.mockInput.pressKey("c");
  await waitFor((lines) => boxAt(lines) === -1);
  setup.mockInput.pressTab();
  const focused = await waitFor((lines) => lines[19] === bottom("○ idle", chatKeys));
  expect(focused.slice(17)).toEqual([top("flywheel"), inside("› ▏"), bottom("○ idle", chatKeys)]);
  await setup.mockInput.typeText("j");
  setup.mockInput.pressTab();
  const back = await waitFor((lines) => lines[19] === bottom("○ idle", listKeys));
  expect(back.slice(17)).toEqual([top("flywheel"), inside("› j"), bottom("○ idle", listKeys)]);
  setup.renderer.destroy();
});

test("a new question stops and replaces the last one, an error of the harness shows in the chat box, and q stops a question that loads", async () => {
  const { setup, askedAt, frame, waitFor } = await board("", 16);
  await waitFor((lines) => lines[5]?.includes("#14") === true);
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
  // 30 percent of 16 lines is 5 lines, so the chat box starts on line 11.
  expect(failed.slice(11)).toEqual([top("flywheel"), inside("› second"), inside('  "claude" in /tmp exited with code 1: Not logged in'), inside("› ▏"), bottom("○ idle", chatKeys)]);

  await setup.mockInput.typeText("third");
  setup.mockInput.pressEnter();
  const third = await askedAt(3);
  setup.mockInput.pressTab();
  setup.mockInput.pressKey("q");
  // q quits the board, so the test waits for the abort with no frame.
  for (const deadline = Date.now() + 5_000; third.signal?.aborted !== true && Date.now() < deadline; ) await Bun.sleep(10);
  expect(third.signal?.aborted).toBe(true);
});

test("at a cap of 90 percent on a short board, a full chat box leaves the header, one line of the list, and its bottom border, also with a line of telemetry", async () => {
  // Telemetry of another build that restarts gives the header a third line.
  const restarting: TelemetryWatch = (onState) => {
    onState({ kind: "restarting" });
    return () => undefined;
  };
  for (const [telemetry, list] of [[noTelemetry, 3], [restarting, 4]] as const) {
    const { setup, askedAt, waitFor } = await board("[chat]\nheight_percent = 90\n", 20, telemetry);
    await waitFor((lines) => lines[list + 2]?.includes("#14") === true);
    setup.mockInput.pressTab();
    await setup.mockInput.typeText("Why?");
    setup.mockInput.pressEnter();
    (await askedAt(1)).answer.resolve(Array.from({ length: 40 }, (_, at) => `Line ${at + 1} of the answer.`).join("\n"));
    setup.mockInput.pressTab();
    const full = await waitFor((lines) => lines[list + 1] === top("flywheel"));
    expect(full[list]).toStartWith(" › data  1 Issue  ─");
    expect(full[list + 2]).toBe(inside("› Why?"));
    expect(full[19]).toBe(bottom("○ idle", listKeys));
    setup.renderer.destroy();
  }
});
