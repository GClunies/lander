import { mkdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Terminal } from "@xterm/headless";
import { userConfigFile } from "../../src/core/config/load.ts";
import type { Notification } from "../../src/telemetry/notify.ts";
import type { Release } from "../../src/telemetry/process/release.ts";
import { scratchFolder } from "../scratch.ts";

const repo = join(import.meta.dir, "..", "..");
const lander = join(repo, "dist", "lander");

/** The ends of the board: the key q, and the signals of a stop and of a closed tab. */
export type End = "q" | "SIGTERM" | "SIGHUP";
export const ends: End[] = ["q", "SIGTERM", "SIGHUP"];

/**
 * Writes the `config.toml` of the home folder with one Repo for each name of `repos`, in the folder `repos/<name>` of the home folder with
 * the text of its `.lander.toml`, so the board shows the rows of these Repos. `keys` gives more keys of the entry of a Repo in `config.toml`,
 * for example `linear = ["DATA"]`.
 */
export async function configureRepos(home: string, repos: Readonly<Record<string, string>>, keys: Readonly<Record<string, string>> = {}): Promise<void> {
  const folders = Object.entries(repos).map(([name, landerToml]) => ({ folder: join(home, "repos", name), landerToml, more: keys[name] ?? "" }));
  for (const { folder, landerToml } of folders) await Bun.write(join(folder, ".lander.toml"), landerToml);
  await Bun.write(userConfigFile(home), folders.map(({ folder, more }) => `[[repos]]\npath = "${folder}"\n${more}`).join("\n"));
}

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
  const socket = await Bun.connect({ unix: socketOf(home), socket: { data: (_, data) => line.resolve(data.toString().split("\n", 1).join("")) } });
  const text = await line.promise;
  socket.end();
  return text;
}

/**
 * The environment of each binary that a test runs with a home folder: a proxy for HTTPS on a closed port, so no binary reads GitHub, for
 * example the release check of telemetry of a release build. The fake release server, plain HTTP on localhost, still answers.
 */
const offline = { HTTPS_PROXY: "http://127.0.0.1:9", https_proxy: "http://127.0.0.1:9" };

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

/** Builds the binary of a copy with `scripts/build.ts` and its arguments. Gives the exit code and the errors of the build, and the path of the binary. */
export async function buildBinary(copy: string, args: string[] = []) {
  const build = Bun.spawn([process.execPath, "scripts/build.ts", ...args], { cwd: copy, stdout: "ignore", stderr: "pipe" });
  return { exitCode: await build.exited, errors: await new Response(build.stderr).text(), binary: join(copy, "dist", "lander") };
}

/** The build of the binary, from the identity line of its telemetry in a new home folder. */
export function buildOf(binary: string): Promise<string> {
  const known = builds.get(binary);
  if (known !== undefined) return known;
  const build = (async () => {
    const home = scratchFolder("lander-build-");
    const telemetry = Bun.spawn([binary, "telemetry"], { env: { ...process.env, ...offline, HOME: home }, stdout: "pipe" });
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
 * Listens on the socket of telemetry in the home folder with the build of the binary, as its telemetry does, with the newer release
 * `release` and no read that keeps failing, but polls nothing. So the board starts no telemetry, and no process writes to the database
 * while a test reads the board. It makes the data folder of the home folder first, because the socket is in that folder. Each line of
 * its input is an alert that it sends to the connection that wrote the board line, when that connection comes.
 */
export async function quietTelemetry(home: string, binary: string, release: Release | null = null) {
  await mkdir(dirname(socketOf(home)), { recursive: true });
  const build = JSON.stringify(await buildOf(binary));
  const listen = `const line = [{ pid: process.pid, build: ${build} }, { failing: [], rexFound: true, resumed: [], release: ${JSON.stringify(release)} }].map((line) => JSON.stringify(line) + "\\n").join("");
let board;
const alerts = [];
const send = () => board !== undefined && alerts.length > 0 && board.write(alerts.splice(0).join(""));
const said = (data) => data.toString().split("\\n").filter((text) => text !== "").map((text) => JSON.parse(text));
Bun.listen({ unix: ${JSON.stringify(socketOf(home))}, socket: { open: (client) => client.write(line), data(client, data) {
  if (said(data).some((told) => told.board === true)) board = client;
  send();
} } });
console.log("listens");
for await (const alert of console) {
  alerts.push(alert + "\\n");
  send();
}`;
  const quiet = Bun.spawn([process.execPath, "-e", listen], { stdin: "pipe", stdout: "pipe" });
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

/** The colors that a terminal reports when a program asks, each as `#rrggbb`: its background, its text color, and its ANSI colors from 0. */
export type TerminalTheme = { background: string; foreground: string; palette: string[] };

/** A color as the terminal reports it, with 16 bits for each channel, as Rex does: `#232136` is `rgb:2323/2121/3636`. */
const reported = (hex: string) => `rgb:${[1, 3, 5].map((at) => hex.slice(at, at + 2).repeat(2)).join("/")}`;

/**
 * Answers each query of the program for a color with the color of `theme()` at that time, as a terminal with color replies does. The
 * headless terminal answers no such query itself.
 */
function answerColors(screen: Terminal, theme: () => TerminalTheme, answer: (reply: string) => void) {
  const special = (code: number, color: (current: TerminalTheme) => string) =>
    screen.parser.registerOscHandler(code, (data) => {
      if (data === "?") answer(`\x1b]${code};${reported(color(theme()))}\x1b\\`);
      return true;
    });
  special(10, (current) => current.foreground);
  special(11, (current) => current.background);
  screen.parser.registerOscHandler(4, (data) => {
    const [index = "", query] = data.split(";");
    const color = theme().palette[Number(index)];
    if (query === "?" && color !== undefined) answer(`\x1b]4;${index};${reported(color)}\x1b\\`);
    return true;
  });
}

/**
 * How a screen opens. `wrapper` is a command that runs the binary, for example a sandbox. `telemetry` is "quiet" by default: a process
 * that polls nothing answers on the socket of telemetry before the board opens, so no process writes rows while the test reads the board.
 * With "board", the board starts its own telemetry, for a test of that start. With `release`, the quiet process tells that newer release
 * of Lander. `temp` is the temp folder of the board. With `theme`, the
 * terminal answers each query for a color with the colors that `theme` gives at that time, and with no `theme` it answers none.
 */
type ScreenOptions = { cols?: number; rows?: number; wrapper?: string[]; binary?: string; telemetry?: "quiet" | "board"; release?: Release; temp?: string; theme?: () => TerminalTheme };

/** The binary in a headless terminal, with `home` as its home folder. The end of the screen stops its telemetry. */
export async function openScreen(home: string, { cols = 80, rows = 24, wrapper = [], binary = lander, telemetry = "quiet", release, temp = process.env.TMPDIR, theme }: ScreenOptions = {}) {
  const quiet = telemetry === "quiet" ? await quietTelemetry(home, binary, release) : undefined;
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
  if (theme !== undefined) answerColors(screen, theme, (reply) => terminal.write(reply));
  /** The text of each OSC 777 that the board printed, for example `notify;<title>;<body>`. */
  const notifications: string[] = [];
  screen.parser.registerOscHandler(777, (data) => {
    notifications.push(data);
    return true;
  });
  // The data folder of OpenTUI, where its tree-sitter client makes its folders, is the default one in the home folder, also when the user sets XDG_DATA_HOME.
  const env = { ...process.env, ...offline, HOME: home, TMPDIR: temp, XDG_DATA_HOME: join(home, ".local", "share") };
  const board = Bun.spawn([...wrapper, binary], { terminal, env });
  const lines = () => frame;
  const end = async () => {
    board.kill();
    await board.exited;
  };
  return {
    board,
    lines,
    /**
     * Kills the board and waits for its exit. A test ends the board before it stops telemetry, because a board that runs starts
     * telemetry again after a stop.
     */
    end,
    press: (keys: string) => terminal.write(keys),
    /** Makes the quiet telemetry send the alert to the board. */
    alert(notification: Notification) {
      if (quiet === undefined) throw new Error("Only the quiet telemetry of a screen sends an alert.");
      quiet.stdin.write(`${JSON.stringify({ alert: notification })}\n`);
      quiet.stdin.flush();
    },
    /** The text of each OSC 777 that the board printed so far. */
    notifications: () => [...notifications],
    /** The text color and the background of the cell in column `x` of line `y`, each as `#rrggbb`, or "default" for the color of the terminal. */
    colorsAt(x: number, y: number) {
      const cell = screen.buffer.active.getLine(y)?.getCell(x);
      if (cell === undefined) throw new Error(`The screen has no cell at ${x}, ${y}.`);
      const hex = (rgb: boolean, color: number) => (rgb ? `#${color.toString(16).padStart(6, "0")}` : "default");
      return { fg: hex(cell.isFgRGB(), cell.getFgColor()), bg: hex(cell.isBgRGB(), cell.getBgColor()) };
    },
    /** Each text of line `y` of the screen that is underlined, from left to right. */
    underlined(y: number): string[] {
      const line = screen.buffer.active.getLine(y);
      const marked = Array.from({ length: cols }, (_, x) => (line?.getCell(x)?.isUnderline() ? (line.getCell(x)?.getChars() ?? "") : "\n"));
      return marked.join("").split("\n").filter((text) => text !== "");
    },
    /** Clears the headless screen only, as a terminal that loses the content of its pane does. The board gets no byte. */
    clear: () =>
      new Promise<void>((cleared) =>
        screen.write("\x1b[H\x1b[2J", () => {
          frame = read();
          cleared();
        }),
      ),
    /** Waits up to `wait` milliseconds until the last full frame matches, and gives its lines. */
    async waitFor(done: (lines: string[]) => boolean, wait = 10_000): Promise<string[]> {
      const deadline = Date.now() + wait;
      while (!done(lines())) {
        if (Date.now() > deadline) throw new Error(`The screen did not match:\n${lines().join("\n")}`);
        await Bun.sleep(25);
      }
      return lines();
    },
    /** True when the board gave the terminal back: the screen is the normal buffer again. */
    left: () => screen.buffer.active.type === "normal",
    async [Symbol.asyncDispose]() {
      await end();
      await terminal[Symbol.asyncDispose]();
      if (quiet === undefined) return stopTelemetry(home, binary);
      quiet.kill();
      await quiet.exited;
      // A killed listener leaves its socket, so a later screen in the same home folder can listen again.
      await rm(socketOf(home), { force: true });
    },
  };
}
