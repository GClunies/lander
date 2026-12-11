import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Terminal } from "@xterm/headless";

const lander = `${import.meta.dir}/../../dist/lander`;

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

let builds: Promise<string> | undefined;

/** The build of the built binary, from the identity line of its telemetry in a new home folder. */
function buildOf(): Promise<string> {
  builds ??= (async () => {
    const home = await mkdtemp(join(tmpdir(), "lander-build-"));
    const telemetry = Bun.spawn([lander, "telemetry"], { env: { ...process.env, HOME: home }, stdout: "pipe" });
    await telemetry.stdout.getReader().read();
    const { build } = JSON.parse(await identityOf(home));
    telemetry.kill();
    await telemetry.exited;
    await rm(home, { recursive: true, force: true });
    return build;
  })();
  return builds;
}

/**
 * Listens on the socket of telemetry in the home folder with the build of the built binary, as its telemetry does, but polls nothing.
 * So the board starts no telemetry, and no process writes to the database while a test reads the board. The end of the screen stops it.
 * It makes the data folder of the home folder first, because the socket is in that folder.
 */
export async function quietTelemetry(home: string): Promise<void> {
  await mkdir(dirname(socketOf(home)), { recursive: true });
  const listen = `const line = JSON.stringify({ pid: process.pid, build: ${JSON.stringify(await buildOf())} }) + "\\n";
Bun.listen({ unix: ${JSON.stringify(socketOf(home))}, socket: { open: (client) => client.write(line), data() {} } });
console.log("listens");`;
  const quiet = Bun.spawn([process.execPath, "-e", listen], { stdout: "pipe" });
  await quiet.stdout.getReader().read();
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
 * The built binary in a headless terminal, with `home` as its home folder. `wrapper` is a command that runs the binary, for example a
 * sandbox. The board starts telemetry in the home folder, and the end of the screen stops it.
 */
export function openScreen(home: string, cols = 80, rows = 24, wrapper: string[] = [], binary = lander) {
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
  const board = Bun.spawn([...wrapper, binary], { terminal, env: { ...process.env, HOME: home } });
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
      await stopTelemetry(home, binary);
    },
  };
}
