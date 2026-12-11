import { afterEach, expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildBinary, buildOf, copyOfSources, openScreen, telemetryOf } from "./screen.ts";

const lander = join(import.meta.dir, "..", "..", "dist", "lander");
const folders: string[] = [];

afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/** A scratch home folder that the test removes at its end. */
function home(): string {
  const folder = mkdtempSync(join(tmpdir(), "lander-home-"));
  folders.push(folder);
  return folder;
}

/** A copy of the sources that the test removes at its end. `change` edits the copy. */
async function copy(change?: (folder: string) => void): Promise<string> {
  const folder = await copyOfSources();
  folders.push(folder);
  change?.(folder);
  return folder;
}

/** Adds a comment to one source file of a copy, so its binary has the code of this repo and another build. */
const changeOneSource = (folder: string) => appendFileSync(join(folder, "src", "cli", "main.ts"), "\n// A change of one source file.\n");

const dataOf = (folder: string) => join(folder, ".local", "share", "lander");
const logOf = (folder: string) => join(dataOf(folder), "telemetry.log");
const started = "Telemetry runs. It polls GitHub and Linear every 60 seconds.";
const emptyBoard = (lines: string[]) => lines[1]?.includes("No Repos yet.") === true;

/** The process ID of each `lander telemetry` process of the built binary. */
function telemetryProcesses(): number[] {
  const run = Bun.spawnSync(["pgrep", "-f", `^${lander} telemetry$`]);
  return run.stdout.toString().split("\n").filter((line) => line !== "").map(Number);
}

/** The process ID that `lander telemetry status` gives for the home folder, or undefined when telemetry does not run. */
function pidOf(folder: string): number | undefined {
  const { exitCode, stdout } = telemetryOf(folder, "status");
  return exitCode === 0 ? Number(/process ID (\d+)/.exec(stdout)?.[1]) : undefined;
}

/** Waits until `check` gives a value, and gives the value. */
async function until<T>(check: () => T | undefined, what: string): Promise<T> {
  const deadline = Date.now() + 10_000;
  for (let value = check(); ; value = check()) {
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`Timed out: ${what}`);
    await Bun.sleep(50);
  }
}

/** Starts `lander telemetry` from the built binary with its own home folder, and gives its first line of output. */
async function start(folder: string, binary = lander) {
  const telemetry = Bun.spawn([binary, "telemetry"], { env: { ...process.env, HOME: folder }, stdout: "pipe", stderr: "inherit" });
  const reader = telemetry.stdout.getReader();
  const { value } = await reader.read();
  reader.releaseLock();
  return { telemetry, line: new TextDecoder().decode(value).trim() };
}

test("lander telemetry runs one process in the foreground, and a second start says that telemetry runs", async () => {
  const folder = home();
  const first = await start(folder);
  try {
    expect(first.line).toBe(started);
    const second = await start(folder);
    expect(second.line).toBe("Telemetry runs already.");
    expect(await second.telemetry.exited).toBe(0);
  } finally {
    first.telemetry.kill("SIGKILL");
    await first.telemetry.exited;
  }
  const third = await start(folder);
  third.telemetry.kill("SIGKILL");
  expect(third.line).toBe(started);
}, { timeout: 20_000 });

test(
  "lander starts telemetry in the background with no terminal, and telemetry keeps running after q and after SIGHUP to the board",
  async () => {
    const folder = home();
    const log = logOf(folder);
    // The log of an older run is over the limit of 1,000,000 bytes, so telemetry keeps its newer half.
    mkdirSync(dataOf(folder), { recursive: true });
    writeFileSync(log, "An older line.\n".repeat(100_000));
    const before = telemetryProcesses();
    const ours = () => telemetryProcesses().filter((pid) => !before.includes(pid));
    expect(ours()).toEqual([]);

    await using first = await openScreen(folder, { telemetry: "board" });
    const frame = await first.waitFor(emptyBoard);
    expect(frame.slice(0, 2).map((line) => line.trimEnd())).toEqual(["Lander  0 Issues", "  No Repos yet."]);
    const pid = await until(() => pidOf(folder), "telemetry runs");
    expect(ours()).toEqual([pid]);
    expect(Bun.spawnSync(["ps", "-o", "tty=", "-p", String(pid)]).stdout.toString().trim()).toBe("??");
    await until(() => (statSync(log).size <= 1_000_000 ? true : undefined), "the log is under its limit");
    expect(readFileSync(log, "utf8")).toEndWith(`An older line.\n${started}\n`);

    first.press("q");
    expect(await first.board.exited).toBe(0);
    expect(ours()).toEqual([pid]);

    // A second board starts no second process. It gets SIGHUP, as when its Rex tab closes.
    await using second = await openScreen(folder, { telemetry: "board" });
    await second.waitFor(emptyBoard);
    second.board.kill("SIGHUP");
    expect(await second.board.exited).toBe(0);
    expect(ours()).toEqual([pid]);
    expect(pidOf(folder)).toBe(pid);

    expect(telemetryOf(folder, "stop")).toEqual({ exitCode: 0, stdout: "Telemetry stopped.\n" });
    expect(telemetryOf(folder, "status")).toEqual({ exitCode: 1, stdout: `Telemetry does not run. Its log is ${log}.\n` });
    expect(telemetryOf(folder, "stop")).toEqual({ exitCode: 0, stdout: "Telemetry does not run.\n" });
    expect(ours()).toEqual([]);
  },
  { timeout: 30_000 },
);

test("two boards that start at the same time give one telemetry process, also when a stopped telemetry left its socket", async () => {
  const folder = home();
  const before = telemetryProcesses();
  const ours = () => telemetryProcesses().filter((pid) => !before.includes(pid));
  const killed = await start(folder);
  killed.telemetry.kill("SIGKILL");
  await killed.telemetry.exited;
  expect(existsSync(join(dataOf(folder), "telemetry.sock"))).toBe(true);

  await using left = await openScreen(folder, { telemetry: "board" });
  await using right = await openScreen(folder, { telemetry: "board" });
  await Promise.all([left.waitFor(emptyBoard), right.waitFor(emptyBoard)]);
  const pid = await until(() => pidOf(folder), "telemetry runs");
  // The start that loses the claim prints "Telemetry runs already." and exits.
  await until(() => (ours().length === 1 ? true : undefined), "one telemetry process");
  expect(ours()).toEqual([pid]);
}, { timeout: 30_000 });

test("when telemetry cannot start, the board shows the reason and the log, and it still opens", async () => {
  // A folder has the path of the socket, so telemetry cannot listen, and it exits with 1.
  const folder = home();
  mkdirSync(join(dataOf(folder), "telemetry.sock"), { recursive: true });
  await using screen = await openScreen(folder, { telemetry: "board" });
  const frame = await screen.waitFor((lines) => lines[1]?.startsWith("Telemetry does not run") === true);
  expect(frame.slice(0, 3).map((line) => line.trimEnd())).toEqual([
    "Lander  0 Issues",
    "Telemetry does not run: exit code 1. Log: ~/.local/share/lander/telemetry.log",
    "  No Repos yet.",
  ]);
  expect(readFileSync(logOf(folder), "utf8")).toContain("telemetry.sock");
}, { timeout: 30_000 });

test("two builds of the same sources in two folders have the same build, and a change of one source file gives another build", async () => {
  const copies = await Promise.all([copy(), copy(), copy(changeOneSource)]);
  const builds = await Promise.all(copies.map(buildBinary));
  expect(builds.map(({ exitCode, errors }) => ({ exitCode, errors }))).toEqual(Array(3).fill({ exitCode: 0, errors: "" }));
  const [left, right, changed] = await Promise.all(builds.map(({ binary }) => buildOf(binary)));
  expect(left).toMatch(/^[0-9a-f]{12}$/);
  expect(right).toBe(left);
  expect(changed).not.toBe(left);
}, { timeout: 60_000 });

test("the build stops with an error, and makes no binary, when a file that the build ID needs is missing", async () => {
  const { exitCode, errors, binary } = await buildBinary(await copy((folder) => rmSync(join(folder, "bun.lock"))));
  expect(exitCode).toBe(1);
  expect(errors).toContain("The build found no file for the pattern bun.lock");
  expect(existsSync(binary)).toBe(false);
}, { timeout: 30_000 });

test("when telemetry of another build runs, the board gives the command that restarts it", async () => {
  const folder = home();
  const { binary } = await buildBinary(await copy(changeOneSource));
  const [ours, theirs] = await Promise.all([buildOf(lander), buildOf(binary)]);
  expect(theirs).not.toBe(ours);
  const other = await start(folder, binary);
  try {
    expect(other.line).toBe(started);
    await using screen = await openScreen(folder, { telemetry: "board" });
    const frame = await screen.waitFor((lines) => lines[1]?.startsWith("Telemetry of another build") === true);
    expect(frame[1]?.trimEnd()).toBe("Telemetry of another build runs. To restart it, run: lander telemetry stop");
    expect(telemetryOf(folder, "status")).toEqual({
      exitCode: 0,
      stdout: `Telemetry of another build runs with the process ID ${other.telemetry.pid} and the build ${theirs}. This binary has the build ${ours}. Its log is ${logOf(folder)}.\n`,
    });

    // The command of the line stops the other build, and the board starts telemetry of its own build.
    expect(telemetryOf(folder, "stop")).toEqual({ exitCode: 0, stdout: "Telemetry stopped.\n" });
    await other.telemetry.exited;
    await screen.waitFor(emptyBoard);
    const pid = await until(() => pidOf(folder), "telemetry of this build runs");
    expect(telemetryOf(folder, "status").stdout).toBe(`Telemetry runs with the process ID ${pid} and the build ${ours}. Its log is ${logOf(folder)}.\n`);
  } finally {
    other.telemetry.kill("SIGKILL");
    await other.telemetry.exited;
  }
}, { timeout: 60_000 });

test("when telemetry stops, the board starts it again one time, and then shows that it does not run", async () => {
  const folder = home();
  await using screen = await openScreen(folder, { telemetry: "board" });
  await screen.waitFor(emptyBoard);
  const first = await until(() => pidOf(folder), "telemetry runs");
  process.kill(first, "SIGTERM");
  const second = await until(() => {
    const pid = pidOf(folder);
    return pid !== first ? pid : undefined;
  }, "the board starts telemetry again");
  expect(screen.lines()[1]?.trimEnd()).toBe("  No Repos yet.");

  process.kill(second, "SIGTERM");
  const frame = await screen.waitFor((lines) => lines[1]?.startsWith("Telemetry does not run") === true);
  expect(frame[1]?.trimEnd()).toBe("Telemetry does not run: signal SIGTERM. Log: ~/.local/share/lander/telemetry.log");
  await Bun.sleep(1000);
  expect(pidOf(folder)).toBeUndefined();
}, { timeout: 30_000 });
