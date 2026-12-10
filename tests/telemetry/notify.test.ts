import { expect, test } from "bun:test";
import { chmod, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isQuiet } from "../../src/telemetry/notify.ts";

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
  const bin = await mkdtemp(join(tmpdir(), "lander-bin-"));
  const args = join(bin, "args.txt");
  await Bun.write(join(bin, "osascript"), `#!/bin/sh\nprintf '%s\\n' "$@" > ${args}\n`);
  await chmod(join(bin, "osascript"), 0o755);
  const notify = `${import.meta.dir}/../../src/telemetry/notify.ts`;
  const script = `import { notifyMacOS } from ${JSON.stringify(notify)};
    await notifyMacOS({ title: "Lander: mission 1 needs you", message: '#14 "quoted" & end tell. The harness reports: permission.' });`;
  const run = Bun.spawn([process.execPath, "-e", script], { env: { ...Bun.env, PATH: `${bin}:${Bun.env.PATH}` }, stdout: "ignore", stderr: "inherit" });
  expect(await run.exited).toBe(0);
  expect((await Bun.file(args).text()).split("\n")).toEqual([
    "-e",
    "on run argv",
    "-e",
    "display notification (item 2 of argv) with title (item 1 of argv)",
    "-e",
    "end run",
    "Lander: mission 1 needs you",
    '#14 "quoted" & end tell. The harness reports: permission.',
    "",
  ]);
});
