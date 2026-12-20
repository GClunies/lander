import { expect, test } from "bun:test";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { connectDatabase, openDatabase, userDatabaseFile } from "../../src/core/database.ts";
import schema from "../../src/core/schema.sql" with { type: "text" };
import { connectTelemetry } from "../../src/telemetry/process/socket.ts";
import { buildBinary, buildOf, copyOfSources, openScreen, telemetryOf } from "./screen.ts";
import { scratchFolder } from "../scratch.ts";

const lander = join(import.meta.dir, "..", "..", "dist", "lander");

/** A scratch home folder that the test removes at its end. */
function home(): string {
  return scratchFolder("lander-home-");
}

/** A copy of the sources that the test removes at its end. `change` edits the copy. */
async function copy(change?: (folder: string) => void): Promise<string> {
  const folder = await copyOfSources();
  change?.(folder);
  return folder;
}

/** Adds a comment to one source file of a copy, so its binary has the code of this repo and another build. */
const changeOneSource = (folder: string) => appendFileSync(join(folder, "src", "cli", "main.ts"), "\n// A change of one source file.\n");

const dataOf = (folder: string) => join(folder, ".local", "share", "lander");
const logOf = (folder: string) => join(dataOf(folder), "telemetry.log");
const started = "Telemetry runs. It polls GitHub and Linear every 60 seconds.";
/** True when the board shows no Repo, and its header has no line of telemetry. */
const emptyBoard = (lines: string[]) => lines[3]?.includes("No Repos yet.") === true;
/** The first line of the header on a screen of 80 columns, with the status of telemetry at its right, with no spaces at its end. */
const headerOf = (status: string) => {
  const right = `${status}  read now`;
  return ` ◆ Lander${" ".repeat(79 - " ◆ Lander".length - right.length)}${right}`;
};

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

/** Starts `lander telemetry` from the built binary with its own home folder and the variables, and gives its first line of output. */
async function start(folder: string, binary = lander, variables: Record<string, string> = {}) {
  const telemetry = Bun.spawn([binary, "telemetry"], { env: { ...process.env, ...variables, HOME: folder }, stdout: "pipe", stderr: "inherit" });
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
    const frame = await first.waitFor((lines) => emptyBoard(lines) && lines[0]?.includes("● telemetry live") === true);
    expect(frame.slice(0, 4).map((line) => line.trimEnd())).toEqual([headerOf("● telemetry live"), " 0 Issues", "", "   No Repos yet."]);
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
  const frame = await screen.waitFor((lines) => lines[2]?.startsWith(" Telemetry does not run") === true);
  expect(frame.slice(0, 5).map((line) => line.trimEnd())).toEqual([
    headerOf("✕ telemetry stopped"),
    " 0 Issues",
    " Telemetry does not run: exit code 1. Log: ~/.local/share/lander/telemetry.log",
    "",
    "   No Repos yet.",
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

const flywheel = join(import.meta.dir, "..", "harness", "flywheel");
/** The line of the signal of #14, as the agent gets it, and the same line with the mark of a fact that can be a repeat. */
const signalLine = "[signal 1] check `test` failed on PR 12: https://github.com/acme/data/pull/12";
const markedLine = `${signalLine} (can be a repeat: telemetry stopped during its delivery)`;
/** The delivery row of the signal of #14 while its send runs, and after the harness has the fact. */
const sending = [{ signal_id: 1, agent_id: 1, finished: 0 }];
const delivered = [{ signal_id: 1, agent_id: 1, finished: 1 }];

/**
 * A home folder with the Repo `data`, and a Flywheel agent for #14 with one signal that the agent did not get. `variables` give a
 * PATH with a fake rex, whose tabs run until the process that asks exits and whose OSC 7501 root record of each tab is idle, and the
 * recorded Flywheel. Its ACP agent writes each prompt to a file, and it holds its answer until `release`, so the delivery of the signal
 * runs until then.
 */
async function agentHome() {
  const folder = home();
  const repo = join(folder, "data");
  await Bun.$`git init -q ${repo}`;
  writeFileSync(join(repo, ".lander.toml"), "rungs = []\n");
  mkdirSync(join(folder, ".config", "lander"), { recursive: true });
  writeFileSync(join(folder, ".config", "lander", "config.toml"), `[agent]\nharness = "flywheel"\n\n[[repos]]\npath = "${repo}"\n`);
  const bin = join(folder, "bin");
  mkdirSync(bin);
  const rex = [
    "#!/bin/sh",
    'case "$1 $5" in',
    `  "api com.superlogical.terminal.process") echo '{"child":{"pid":1}}' ;;`,
    `  "api com.superlogical.terminal.program_status") echo '{"records":[{"state":"idle","updated_at":"2026-12-11T00:00:00Z"}]}' ;;`,
    '  "wait "*) while kill -0 "$PPID" 2>/dev/null; do sleep 0.1; done ;;',
    `  "events "*) echo '{"connected":true}'; while kill -0 "$PPID" 2>/dev/null; do sleep 0.1; done ;;`,
    "  *) exit 1 ;;",
    "esac",
    "",
  ];
  writeFileSync(join(bin, "rex"), rex.join("\n"));
  chmodSync(join(bin, "rex"), 0o755);
  mkdirSync(dataOf(folder), { recursive: true });
  const db = openDatabase(userDatabaseFile(folder));
  // #14 is closed: the Repo names no GitHub repository, so telemetry would close an open #14 and deliver that signal too.
  db.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES (1, 1, 'github', 'acme/data', 'i14', '#14', 'One agent for one Issue', '', 'https://github.com/acme/data/issues/14', 'closed');
    INSERT INTO agent (id, repo_id, harness, start, session, block, folder, started_at) VALUES (1, 1, 'flywheel', 'manual', '04f6829ec2fe', 'block-14', '${repo}', 1000);
    INSERT INTO work (agent_id, issue_id) VALUES (1, 1);
    INSERT INTO signal (source_id, observed_at, issue_id, fact, url) VALUES ('check', 2000, 1, 'check \`test\` failed on PR 12', 'https://github.com/acme/data/pull/12');
  `);
  db.close();
  const prompts = join(folder, "prompts");
  const release = join(folder, "release");
  const variables = {
    PATH: `${bin}:${join(flywheel, "bin")}:${process.env.PATH}`,
    LANDER_ACP_TRANSCRIPT: join(flywheel, "fixtures", "acp-prompt.jsonl"),
    LANDER_ACP_PROMPTS: prompts,
    LANDER_ACP_HOLD: release,
  };
  const deliveries = () => {
    const read = openDatabase(userDatabaseFile(folder));
    try {
      return read.query("SELECT signal_id, agent_id, finished FROM delivery").all();
    } finally {
      read.close();
    }
  };
  return {
    folder,
    variables,
    /** The prompt of each delivery that reached Flywheel, in order. */
    prompts: (): string[] => (existsSync(prompts) ? readFileSync(prompts, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []),
    release: () => writeFileSync(release, ""),
    deliveries,
  };
}

/** The lines of the output of a process, one at a time. */
function linesOf(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader();
  let text = "";
  return async (): Promise<string | undefined> => {
    while (!text.includes("\n")) {
      const { done, value } = await reader.read();
      if (done) return undefined;
      text += new TextDecoder().decode(value);
    }
    const line = text.slice(0, text.indexOf("\n"));
    text = text.slice(text.indexOf("\n") + 1);
    return line;
  };
}

test("on SIGTERM and on SIGINT with no delivery, telemetry exits with 0", async () => {
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    const { telemetry, line } = await start(home());
    expect(line).toBe(started);
    telemetry.kill(signal);
    expect(await telemetry.exited).toBe(0);
  }
}, { timeout: 20_000 });

test("lander telemetry stop prints the delivery that the stop waits for, and telemetry exits with 0 after the delivery finishes, so no delivery stays in the middle", async () => {
  const world = await agentHome();
  const { telemetry, line } = await start(world.folder, lander, world.variables);
  try {
    expect(line).toBe(started);
    await until(() => (world.prompts().length === 1 ? true : undefined), "the delivery runs");
    const stop = Bun.spawn([lander, "telemetry", "stop"], { env: { ...process.env, HOME: world.folder }, stdout: "pipe" });
    const next = linesOf(stop.stdout);
    expect(await next()).toBe("Telemetry waits for the delivery to agent 1.");
    expect(telemetry.exitCode).toBeNull();
    expect(world.deliveries()).toEqual(sending);

    world.release();
    expect(await next()).toBe("Telemetry stopped.");
    expect(await stop.exited).toBe(0);
    expect(await telemetry.exited).toBe(0);
    expect(world.deliveries()).toEqual(delivered);
    expect(world.prompts()).toEqual([signalLine]);
  } finally {
    world.release();
    telemetry.kill("SIGKILL");
    await telemetry.exited;
  }
}, { timeout: 30_000 });

test("a second SIGTERM during a delivery stops telemetry at once with 1, and the next telemetry delivers the signal again with the mark of a repeat", async () => {
  const world = await agentHome();
  const first = await start(world.folder, lander, world.variables);
  try {
    await until(() => (world.prompts().length === 1 ? true : undefined), "the delivery runs");
    const connection = await connectTelemetry(userDatabaseFile(world.folder));
    first.telemetry.kill("SIGTERM");
    expect(await connection?.waits).toEqual([{ kind: "delivery", agent: 1 }]);
    first.telemetry.kill("SIGTERM");
    expect(await first.telemetry.exited).toBe(1);
    expect(world.deliveries()).toEqual(sending);
  } finally {
    first.telemetry.kill("SIGKILL");
    await first.telemetry.exited;
  }

  // Flywheel had the fact of the delivery that the stop ended, so the agent gets it one more time, with the mark.
  world.release();
  const second = await start(world.folder, lander, world.variables);
  try {
    await until(() => (Bun.deepEquals(world.deliveries(), delivered) ? true : undefined), "the next telemetry delivers the signal");
    expect(world.prompts()).toEqual([signalLine, markedLine]);
    second.telemetry.kill("SIGTERM");
    expect(await second.telemetry.exited).toBe(0);
  } finally {
    second.telemetry.kill("SIGKILL");
    await second.telemetry.exited;
  }
}, { timeout: 30_000 });

test("a board beside telemetry of another build stops it cleanly, ends with telemetry of its own build, and the signal in delivery at the stop arrives one time", async () => {
  const world = await agentHome();
  const { binary } = await buildBinary(await copy(changeOneSource));
  const [ours, theirs] = await Promise.all([buildOf(lander), buildOf(binary)]);
  expect(theirs).not.toBe(ours);
  const other = await start(world.folder, binary, world.variables);
  try {
    expect(other.line).toBe(started);
    await until(() => (world.prompts().length === 1 ? true : undefined), "the delivery runs");
    expect(telemetryOf(world.folder, "status")).toEqual({
      exitCode: 0,
      stdout: `Telemetry of another build runs with the process ID ${other.telemetry.pid} and the build ${theirs}. This binary has the build ${ours}. Its log is ${logOf(world.folder)}.\n`,
    });

    const variables = Object.entries(world.variables).map(([name, value]) => `${name}=${value}`);
    await using screen = await openScreen(world.folder, { telemetry: "board", wrapper: ["env", ...variables] });
    const frame = await screen.waitFor((lines) => lines[2]?.startsWith(" Telemetry of another build") === true);
    expect(frame[0]?.trimEnd()).toBe(headerOf("◌ telemetry restarts"));
    expect(frame[2]?.trimEnd()).toBe(" Telemetry of another build stops. Then telemetry of this build starts.");
    // The other build waits for the delivery that runs.
    expect(other.telemetry.exitCode).toBeNull();

    world.release();
    expect(await other.telemetry.exited).toBe(0);
    const status = await until(() => {
      const { stdout } = telemetryOf(world.folder, "status");
      return stdout.startsWith("Telemetry runs with") ? stdout : undefined;
    }, "telemetry of this build runs");
    expect(status).toBe(`Telemetry runs with the process ID ${pidOf(world.folder)} and the build ${ours}. Its log is ${logOf(world.folder)}.\n`);
    // Between the restart and the run, the header can show that telemetry starts, so the wait is for the status of the run.
    const after = await screen.waitFor((lines) => lines[2]?.startsWith(" Telemetry") === false && lines[0]?.trimEnd() === headerOf("● telemetry live"));
    expect(after[3]?.trimEnd()).toBe(` › data  1 Issue  ${"─".repeat(61)}`);
    // The new telemetry reads the delivery row, so it gives the fact no second time.
    await Bun.sleep(1000);
    expect(world.deliveries()).toEqual(delivered);
    expect(world.prompts()).toEqual([signalLine]);
    screen.board.kill("SIGTERM");
    expect(await screen.board.exited).toBe(0);
  } finally {
    world.release();
    other.telemetry.kill("SIGKILL");
    await other.telemetry.exited;
  }
}, { timeout: 60_000 });

test("when the board cannot stop telemetry of another build, the header keeps the command that restarts it", async () => {
  // Telemetry of an older build writes no identity line, so it gives no process ID that the board can stop.
  const folder = home();
  mkdirSync(dataOf(folder), { recursive: true });
  const listen = `Bun.listen({ unix: ${JSON.stringify(join(dataOf(folder), "telemetry.sock"))}, socket: { data() {} } }); console.log("listens");`;
  const older = Bun.spawn([process.execPath, "-e", listen], { stdout: "pipe" });
  try {
    await older.stdout.getReader().read();
    await using screen = await openScreen(folder, { telemetry: "board" });
    const frame = await screen.waitFor((lines) => lines[2]?.startsWith(" Telemetry of another build") === true);
    expect(frame[0]?.trimEnd()).toBe(headerOf("✕ telemetry of another build"));
    expect(frame[2]?.trimEnd()).toBe(" Telemetry of another build runs. To restart it, run: lander telemetry stop");
    expect(older.exitCode).toBeNull();
  } finally {
    older.kill();
    await older.exited;
  }
}, { timeout: 30_000 });

test("before a command migrates the database, it stops telemetry of another build cleanly, and with each migration done it leaves that telemetry running", async () => {
  const folder = home();
  mkdirSync(dataOf(folder), { recursive: true });
  const file = userDatabaseFile(folder);
  const version = () => {
    const db = connectDatabase(file);
    try {
      return db.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version;
    } finally {
      db.close();
    }
  };
  const fresh = openDatabase(":memory:");
  const latest = fresh.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version;
  fresh.close();
  const old = connectDatabase(file);
  old.exec(schema.slice(0, schema.indexOf("PRAGMA user_version = 13;\n") + "PRAGMA user_version = 13;\n".length));
  old.close();
  // Telemetry of another build gives its process ID. On SIGTERM, its last step reads the database a little later, as a delivery that finishes would.
  const seen = join(folder, "seen");
  const older = [
    'const { Database } = require("bun:sqlite");',
    `Bun.listen({ unix: ${JSON.stringify(join(dataOf(folder), "telemetry.sock"))}, socket: { open(client) { client.write(JSON.stringify({ pid: process.pid, build: "older" }) + "\\n"); }, data() {} } });`,
    `process.on("SIGTERM", () => setTimeout(() => { require("node:fs").writeFileSync(${JSON.stringify(seen)}, String(new Database(${JSON.stringify(file)}).query("PRAGMA user_version").get().user_version)); process.exit(0); }, 500));`,
    'console.log("listens");',
  ].join("\n");
  const startOlder = async () => {
    const child = Bun.spawn([process.execPath, "-e", older], { stdout: "pipe" });
    await child.stdout.getReader().read();
    return child;
  };
  const status = () => {
    const run = Bun.spawnSync([lander, "status"], { env: { ...process.env, HOME: folder } });
    return { exitCode: run.exitCode, stderr: run.stderr.toString() };
  };

  const first = await startOlder();
  try {
    expect(status()).toEqual({ exitCode: 0, stderr: "Telemetry of another build stops before the database migrates.\n" });
    expect(await first.exited).toBe(0);
    // The other build finished its last step on the schema of its own version, and only then the database migrated.
    expect(readFileSync(seen, "utf8")).toBe("13");
    expect(version()).toBe(latest);
  } finally {
    first.kill("SIGKILL");
    await first.exited;
  }

  const second = await startOlder();
  try {
    expect(status()).toEqual({ exitCode: 0, stderr: "" });
    expect(second.exitCode).toBeNull();
  } finally {
    second.kill("SIGKILL");
    await second.exited;
  }
}, { timeout: 30_000 });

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
  expect(screen.lines()[3]?.trimEnd()).toBe("   No Repos yet.");

  process.kill(second, "SIGTERM");
  const frame = await screen.waitFor((lines) => lines[2]?.startsWith(" Telemetry does not run") === true);
  expect(frame[0]?.trimEnd()).toBe(headerOf("✕ telemetry stopped"));
  expect(frame[2]?.trimEnd()).toBe(" Telemetry does not run: it stopped. Log: ~/.local/share/lander/telemetry.log");
  await Bun.sleep(1000);
  expect(pidOf(folder)).toBeUndefined();
}, { timeout: 30_000 });
