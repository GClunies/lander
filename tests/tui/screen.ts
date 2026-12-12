import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Terminal } from "@xterm/headless";
import { scratchFolder } from "../scratch.ts";

const repo = join(import.meta.dir, "..", "..");
const lander = join(repo, "dist", "lander");

/** Runs `lander telemetry status` or `lander telemetry stop` of the binary in the home folder. */
export function telemetryOf(home: string, verb: "status" | "stop", binary = lander) {
  const run = Bun.spawnSync([binary, "telemetry", verb], { env: { ...process.env, HOME: home } });
  return { exitCode: run.exitCode, stdout: run.stdout.toString() };
}

/** The socket of telemetry in the home folder. */
const socketOf = (home: string) => join(home, ".local", "share", "lander", "telemetry.sock");

/** The first line that the socket of telemetry in the home folder gives. */
async function identityOf(home: string): Promise<string> {
  const line = Promise.withResolvers<string>();
  const socket = await Bun.connect({ unix: socketOf(home), socket: { data: (_, data) => line.resolve(data.toString().trim()) } });
  const text = await line.promise;
  socket.end();
  return text;
}

const builds = new Map<string, Promise<string>>();

/** The files of the repo that the build and the type check read. */
const sources = ["src", "scripts", "skills", "GLOSSARY.md", "docs", "bun.lock", "package.json", "tsconfig.json"];

/** A copy of the sources of the repo in a new folder, with the packages of the repo, so a test can change a source file and build another binary. */
export async function copyOfSources(): Promise<string> {
  const copy = scratchFolder("lander-copy-");
  await Bun.$`cp -R ${sources} ${copy}`.cwd(repo);
  await Bun.$`ln -s ${join(repo, "node_modules")} ${join(copy, "node_modules")}`;
  return copy;
}

/** Builds the binary of a copy with `scripts/build.ts`. Gives the exit code and the errors of the build, and the path of the binary. */
export async function buildBinary(copy: string) {
  const build = Bun.spawn([process.execPath, "scripts/build.ts"], { cwd: copy, stdout: "ignore", stderr: "pipe" });
  return { exitCode: await build.exited, errors: await new Response(build.stderr).text(), binary: join(copy, "dist", "lander") };
}

/** The build of the binary, from the identity line of its telemetry in a new home folder. */
export function buildOf(binary: string): Promise<string> {
  const known = builds.get(binary);
  if (known !== undefined) return known;
  const build = (async () => {
    const home = scratchFolder("lander-build-");
    const telemetry = Bun.spawn([binary, "telemetry"], { env: { ...process.env, HOME: home }, stdout: "pipe" });
    await telemetry.stdout.getReader().read();
    const identity = JSON.parse(await identityOf(home));
    telemetry.kill();
    await telemetry.exited;
    return identity.build;
  })();
  builds.set(binary, build);
  return build;
}

/**
 * Listens on the socket of telemetry in the home folder with the build of the binary, as its telemetry does, but polls nothing. So the
 * board starts no telemetry, and no process writes to the database while a test reads the board. It makes the data folder of the home
 * folder first, because the socket is in that folder.
 */
async function quietTelemetry(home: string, binary: string) {
  await mkdir(dirname(socketOf(home)), { recursive: true });
  const listen = `const line = JSON.stringify({ pid: process.pid, build: ${JSON.stringify(await buildOf(binary))} }) + "\\n";
Bun.listen({ unix: ${JSON.stringify(socketOf(home))}, socket: { open: (client) => client.write(line), data() {} } });
console.log("listens");`;
  const quiet = Bun.spawn([process.execPath, "-e", listen], { stdout: "pipe" });
  await quiet.stdout.getReader().read();
  return quiet;
}

/**
 * Stops the telemetry that the board started in the home folder. A start of the board can still run after the board ends, so this
 * waits up to 2 seconds for telemetry to answer.
 */
async function stopTelemetry(home: string, binary: string): Promise<void> {
  for (const end = Date.now() + 2000; telemetryOf(home, "status", binary).exitCode !== 0 && Date.now() < end; ) await Bun.sleep(100);
  telemetryOf(home, "stop", binary);
}

/**
 * How a screen opens. `wrapper` is a command that runs the binary, for example a sandbox. `telemetry` is "quiet" by default: a process
 * that polls nothing answers on the socket of telemetry before the board opens, so no process writes rows while the test reads the board.
 * With "board", the board starts its own telemetry, for a test of that start. `temp` is the temp folder of the board.
 */
type ScreenOptions = { cols?: number; rows?: number; wrapper?: string[]; binary?: string; telemetry?: "quiet" | "board"; temp?: string };

/** The binary in a headless terminal, with `home` as its home folder. The end of the screen stops its telemetry. */
export async function openScreen(home: string, { cols = 80, rows = 24, wrapper = [], binary = lander, telemetry = "quiet", temp = process.env.TMPDIR }: ScreenOptions = {}) {
  const quiet = telemetry === "quiet" ? await quietTelemetry(home, binary) : undefined;
  const screen = new Terminal({ cols, rows, allowProposedApi: true });
  const read = () => Array.from({ length: rows }, (_, y) => screen.buffer.active.getLine(y)?.translateToString(true) ?? "");
  // The board wraps each frame in synchronized output (DEC mode 2026), and a frame reaches the terminal in parts.
  // The lines change only when the terminal is outside that mode, so a test sees full frames only, as a person does.
  let frame = read();
  const terminal = new Bun.Terminal({
    cols,
    rows,
    data: (_, data) =>
      screen.write(data, () => {
        if (!screen.modes.synchronizedOutputMode) frame = read();
      }),
  });
  screen.onData((reply) => terminal.write(reply));
  const board = Bun.spawn([...wrapper, binary], { terminal, env: { ...process.env, HOME: home, TMPDIR: temp } });
  const lines = () => frame;
  return {
    board,
    lines,
    press: (keys: string) => terminal.write(keys),
    /** Waits until the last full frame matches, and gives its lines. */
    async waitFor(done: (lines: string[]) => boolean): Promise<string[]> {
      const deadline = Date.now() + 10_000;
      while (!done(lines())) {
        if (Date.now() > deadline) throw new Error(`The screen did not match:\n${lines().join("\n")}`);
        await Bun.sleep(25);
      }
      return lines();
    },
    /** True when the board gave the terminal back: the screen is the normal buffer again. */
    left: () => screen.buffer.active.type === "normal",
    async [Symbol.asyncDispose]() {
      board.kill();
      await board.exited;
      await terminal[Symbol.asyncDispose]();
      if (quiet === undefined) return stopTelemetry(home, binary);
      quiet.kill();
      await quiet.exited;
    },
  };
}
