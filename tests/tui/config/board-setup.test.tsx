import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { Board } from "../../../src/board/board.tsx";
import type { HarnessName } from "../../../src/core/config/user-file.ts";
import type { HarnessAdapter, Launch } from "../../../src/harness/contract.ts";
import type { Control } from "../../../src/telemetry/mission.ts";
import type { SetupSources } from "../../../src/telemetry/setup.ts";
import { noTelemetry, scene } from "../../telemetry/scene.ts";

const width = 100;
const height = 30;
/** A line inside the chat box, between its two borders, as the board draws it with no spaces at its end. */
const boxed = (text: string) => ` │ ${text.padEnd(width - 6)} │`;
/** The texts of the lines inside the chat box. */
const inside = (lines: string[]) => lines.map((line) => line.slice(3, -1).trimEnd());
/** A border of the chat box with its left and right texts, as the board draws it with no spaces at its end. */
const border = (open: string, left: string, right: string, close: string) => {
  const head = ` ${open}${left === "" ? "" : ` ${left} `}`;
  const end = ` ${right} ─${close}`;
  return `${head}${"─".repeat(width - 1 - head.length - end.length)}${end}`;
};

/**
 * The board of a scene, drawn in this process. Each operation of the harness contract that reaches the harness goes to `calls`, and each
 * read of the setup goes to `reads`. The sources give made-up values: one git remote, two labels, two Linear teams, one fault, and one note.
 */
async function board() {
  const world = await scene("# My settings\n");
  const calls: string[] = [];
  const harnesses: HarnessName[] = [];
  const asks: { launch: Launch; answer: PromiseWithResolvers<string> }[] = [];
  const record = <A extends unknown[], R>(name: string, call: (...args: A) => R) => (...args: A): R => {
    calls.push(name);
    return call(...args);
  };
  const adapter: HarnessAdapter = {
    start: record("start", world.fake.start),
    resume: record("resume", world.fake.resume),
    deliver: record("deliver", world.fake.deliver),
    status: record("status", world.fake.status),
    ask: record("ask", (launch: Launch) => {
      const answer = Promise.withResolvers<string>();
      asks.push({ launch, answer });
      return answer.promise;
    }),
    probes: record("probes", world.fake.probes),
  };
  const control: Control = {
    ...world.control,
    adapterFor: (harness) => {
      harnesses.push(harness);
      return adapter;
    },
  };
  const reads: string[] = [];
  const sources: SetupSources = {
    skills: async () => (reads.push("skills"), []),
    remotes: async (folder) => (reads.push(`remotes ${folder}`), ["acme/data"]),
    labels: async (repositories) => (reads.push(`labels ${repositories.join(" ")}`), ["bug", "lander"]),
    teams: async () => (reads.push("teams"), ["DATA", "WEB"]),
    doctor: async () => (reads.push("doctor"), { faults: [{ fault: "Rex does not run.", repair: "rex server start" }], notes: [{ note: "A made-up note.", check: "ls -ld x", repair: "ln -s y x" }] }),
  };
  const setup = await testRender(() => <Board configFile={world.configFile} control={control} focus={async () => undefined} close={async () => undefined} sources={sources} telemetry={noTelemetry} />, {
    width,
    height,
    kittyKeyboard: true,
  });
  const frame = () => setup.captureCharFrame().split("\n").slice(0, height).map((line) => line.trimEnd());
  const waitFor = async (done: (lines: string[]) => boolean): Promise<string[]> => {
    for (const deadline = Date.now() + 5_000; Date.now() < deadline; await Bun.sleep(10)) {
      await setup.renderOnce();
      if (done(frame())) return frame();
    }
    throw new Error(`The board did not match:\n${frame().join("\n")}`);
  };
  const titleOf = (lines: string[]) => /^ ╭ Setup · (?:\d+ of \d+ · )?(.+?) ─/.exec(lines.find((line) => line.startsWith(" ╭ Setup · ")) ?? "")?.[1];
  /** Presses the keys, then waits for the next question. A key is a letter, enter, or left. */
  const answer = async (keys: string[], next: string) => {
    for (const key of keys) {
      if (key === "enter") setup.mockInput.pressEnter();
      else if (key === "left") setup.mockInput.pressArrow("left");
      else setup.mockInput.pressKey(key);
    }
    return waitFor((lines) => titleOf(lines) === next);
  };
  return { world, setup, calls, harnesses, asks, reads, waitFor, answer };
}

test("a full setup reads its options, calls no harness, writes config.toml one time, and the board uses the new values with no restart", async () => {
  const { world, setup, calls, harnesses, asks, reads, waitFor, answer } = await board();
  await waitFor((lines) => lines[5]?.includes("#14") === true);
  // The board watches no mission, so each call that reaches the harness comes from the setup or the chat.
  expect(calls).toEqual([]);

  setup.mockInput.pressTab();
  await setup.mockInput.typeText("/lander-setup");
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines.some((line) => line.startsWith(" ╭ Setup · 1 of ")));

  await answer(["enter"], "harness.flywheel.command");
  await answer(["enter"], "chat.harness");
  await answer(["k", "enter"], "chat.command");
  await answer(["enter"], "chat.command · model");
  await answer(["enter"], "chat.command · permission mode");
  await answer(["j", "enter"], "chat.height_percent");
  await answer(["j", "enter"], "harness.flywheel.plan_skill");
  for (const skill of ["work", "qa", "review", "writing"]) await answer(["enter"], `harness.flywheel.${skill}_skill`);
  await answer(["enter"], "repos[0].path");
  await answer(["enter"], "repos[0].github");
  const github = await waitFor((lines) => lines.some((line) => line.includes("acme/data")));
  expect(github.slice(18, 20)).toEqual(["    acme/data", "› ● no GitHub repository"].map(boxed));
  await answer(["k", "enter"], "repos[0].linear");
  await answer(["j", "enter"], "repos[0].linear");
  const teams = await waitFor((lines) => lines.some((line) => line.includes("WEB")));
  expect(teams.slice(18, 22)).toEqual(["    DATA", "    WEB", "    DATA, WEB", "› ● no Linear team"].map(boxed));
  await answer(["k", "k", "k", "enter"], "repos");
  await answer(["enter"], "gates.merge");
  for (const gate of ["promote_prod", "start_project", "post_review"]) await answer(["enter"], `gates.${gate}`);
  await answer(["enter"], "notifications.channel");
  await answer(["j", "enter"], "mission.auto_resume");
  await answer(["enter"], "mission.auto_start_label");
  const labels = await waitFor((lines) => lines.some((line) => line.includes("lander")));
  expect(labels.slice(17, 21)).toEqual(["The label that starts an auto mission for an Issue.", "› ● no label", "    bug", "    lander"].map(boxed));
  await answer(["j", "j", "enter"], "mission.max_auto_missions");
  await answer(["j", "j", "enter"], "review_queue.enabled");
  await answer(["enter"], "review_queue.only_matching");
  await answer(["enter"], "review_queue.rules");
  const changes = await answer(["enter"], "the changes");
  // A long change goes on more than one line, broken at its spaces.
  expect(inside(changes.slice(17, -1)).filter((line) => line !== "").join(" ")).toBe(
    [
      "chat.harness: default -> openai",
      "chat.command: default -> codex --sandbox read-only",
      "chat.height_percent: 30 (default) -> 40",
      `repos: [{ path = "${world.repo}" }] -> [{ path = "${world.repo}", github = ["acme/data"], linear = ["DATA"] }]`,
      "notifications.channel: macos (default) -> none",
      "mission.auto_start_label: default -> lander",
      "mission.max_auto_missions: default -> 3",
    ].join(" "),
  );
  expect(await Bun.file(world.configFile).text()).toBe(`# My settings\n\n[[repos]]\npath = "${world.repo}"\n`);

  setup.mockInput.pressKey("y");
  const done = await waitFor((lines) => lines.some((line) => line.includes("Rex does not run.")));
  expect(done[16]).toBe(border("╭", "Setup · done", "openai · ask only", "╮"));
  expect(inside(done.slice(17, -1)).filter((line) => line !== "").join(" ")).toBe(`Lander wrote ${world.configFile}. The board and telemetry use the new values. Rex does not run. Repair: rex server start Note: A made-up note. Check: ls -ld x Repair: ln -s y x`);
  expect(await Bun.file(world.configFile).text()).toBe(
    `# My settings\n\n[[repos]]\npath = "${world.repo}"\ngithub = [ "acme/data" ]\nlinear = [ "DATA" ]\n\n[chat]\nharness = "openai"\ncommand = "codex --sandbox read-only"\nheight_percent = 40\n\n[notifications]\nchannel = "none"\n\n[mission]\nauto_start_label = "lander"\nmax_auto_missions = 3\n`,
  );
  expect(reads).toEqual(["skills", `remotes ${world.repo}`, "teams", "labels acme/data", "doctor"]);
  expect(calls).toEqual([]);

  // The board uses the new values: the chat asks the new chat harness with the new command, and a long answer grows the chat box to 40
  // percent of the height, 12 of 30 lines.
  setup.mockInput.pressKey("x");
  await waitFor((lines) => !lines.some((line) => line.startsWith(" ╭ Setup")));
  await setup.mockInput.typeText("What blocks #14?");
  setup.mockInput.pressEnter();
  await waitFor(() => asks.length === 1);
  expect(harnesses).toEqual(["openai"]);
  expect<unknown>(asks[0]?.launch).toEqual({ command: "codex --sandbox read-only", folder: world.repo });
  expect(calls).toEqual(["ask"]);
  asks[0]?.answer.resolve("#7 and #9 block #14. ".repeat(60));
  const answered = await waitFor((lines) => lines.some((line) => line.includes("#7 and #9 block #14.")));
  expect(answered.findIndex((line) => line.startsWith(" ╭ Chat"))).toBe(height - 12);
  setup.renderer.destroy();
}, 30_000);

test("left goes back to the question before with its answer, and esc stops the setup with no write", async () => {
  const { world, setup, calls, waitFor, answer } = await board();
  await waitFor((lines) => lines[5]?.includes("#14") === true);
  setup.mockInput.pressTab();
  await setup.mockInput.typeText("/lander-setup");
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines.some((line) => line.startsWith(" ╭ Setup · 1 of ")));
  await answer(["j", "enter"], "harness.claude.command");
  const back = await answer(["left"], "mission.harness");
  expect(back.slice(17, 21)).toEqual(["The harness that runs each mission in its Rex tab.", "  ● flywheel", "›   claude", "    openai"].map(boxed));
  setup.mockInput.pressEscape();
  const closed = await waitFor((lines) => !lines.some((line) => line.startsWith(" ╭ Setup")));
  expect(closed.at(-1)).toBe(border("╰", "○ idle", "enter ask  tab back to the board", "╯"));
  expect(await Bun.file(world.configFile).text()).toBe(`# My settings\n\n[[repos]]\npath = "${world.repo}"\n`);
  expect(calls).toEqual([]);
  setup.renderer.destroy();
}, 30_000);
