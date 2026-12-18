import { expect, test } from "bun:test";
import { chmod } from "node:fs/promises";
import { join } from "node:path";
import { isQuiet } from "../../src/telemetry/notify.ts";
import { pollWarnings } from "../../src/telemetry/process/background.ts";
import { scratchFolder } from "../scratch.ts";

const time = (hour: number, minute: number) => new Date(2026, 11, 10, hour, minute).getTime();

test.each([
  { quiet: undefined, hour: 3, minute: 0, expected: false },
  { quiet: { from: 9 * 60, to: 17 * 60 }, hour: 12, minute: 0, expected: true },
  { quiet: { from: 9 * 60, to: 17 * 60 }, hour: 17, minute: 0, expected: false },
  { quiet: { from: 22 * 60, to: 7 * 60 }, hour: 23, minute: 30, expected: true },
  { quiet: { from: 22 * 60, to: 7 * 60 }, hour: 6, minute: 59, expected: true },
  { quiet: { from: 22 * 60, to: 7 * 60 }, hour: 7, minute: 0, expected: false },
  { quiet: { from: 22 * 60, to: 7 * 60 }, hour: 12, minute: 0, expected: false },
])("the quiet time $quiet holds $hour:$minute: $expected", ({ quiet, hour, minute, expected }) => {
  expect(isQuiet(quiet, time(hour, minute))).toBe(expected);
});

test("a macOS notification runs osascript with the title and the message as arguments, so no text runs as AppleScript", async () => {
  // The notification runs in a process that finds a fake osascript first on its PATH. The fake writes its arguments to a file, so the test sends no notification.
  const bin = scratchFolder("lander-bin-");
  const args = join(bin, "args.txt");
  await Bun.write(join(bin, "osascript"), `#!/bin/sh\nprintf '%s\\n' "$@" > ${args}\n`);
  await chmod(join(bin, "osascript"), 0o755);
  const notify = `${import.meta.dir}/../../src/telemetry/notify.ts`;
  const script = `import { notifyMacOS } from ${JSON.stringify(notify)};
    await notifyMacOS({ title: "Lander: agent 1 needs you", message: '#14 "quoted" & end tell. The harness reports: permission.' });`;
  const run = Bun.spawn([process.execPath, "-e", script], { env: { ...Bun.env, PATH: `${bin}:${Bun.env.PATH}` }, stdout: "ignore", stderr: "inherit" });
  expect(await run.exited).toBe(0);
  expect((await Bun.file(args).text()).split("\n")).toEqual([
    "-e",
    "on run argv",
    "-e",
    "display notification (item 2 of argv) with title (item 1 of argv)",
    "-e",
    "end run",
    "Lander: agent 1 needs you",
    '#14 "quoted" & end tell. The harness reports: permission.',
    "",
  ]);
});

/** Runs one poll for each list of messages, and gives each line that the polls write. */
function linesOf(polls: readonly (readonly string[])[]): string[] {
  const lines: string[] = [];
  const warnings = pollWarnings((line) => lines.push(line));
  for (const messages of polls) {
    for (const message of messages) warnings.warn(message);
    warnings.endPoll();
  }
  return lines;
}

test("a warning that each poll repeats is written once, at its first poll", () => {
  expect(linesOf([["GitHub is down."], ["GitHub is down."], ["GitHub is down.", "GitHub is down."]])).toEqual(["GitHub is down."]);
});

test("a new warning is written at once, while an older warning repeats", () => {
  expect(linesOf([["GitHub is down."], ["GitHub is down.", "Linear is down."]])).toEqual(["GitHub is down.", "Linear is down."]);
});

test("a repeated warning that a poll does not give gets one line with the number of polls that repeated it", () => {
  expect(linesOf([["GitHub is down."], ["GitHub is down."], ["GitHub is down."], [], [], ["GitHub is down."], ["GitHub is down."], []])).toEqual([
    "GitHub is down.",
    "stopped after 2 more polls: GitHub is down.",
    "GitHub is down.",
    "stopped after 1 more poll: GitHub is down.",
  ]);
});

test("a warning of one poll only gets no stop line", () => {
  expect(linesOf([["GitHub is down."], [], []])).toEqual(["GitHub is down."]);
});
