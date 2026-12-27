import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { openDatabase, userDatabaseFile } from "../../src/core/database.ts";
import { openScreen, telemetryOf } from "./screen.ts";
import { agentHome, appRex, delivered, fakeRex, flywheel, headerOf, logOf, signalLine, until } from "./telemetry-home.ts";
import { rexAppHere } from "../harness/rex-app.ts";
import { scratchFolder } from "../scratch.ts";

const noRex = " Telemetry cannot find rex, so it cannot start or resume agents.";
/** The folders of a PATH with no rex: the system folders, and the folder of bun, which the recorded Flywheel runs with. */
const system = `/usr/bin:/bin:${dirname(process.execPath)}`;
/** A command that runs the binary with the variables, with no REX_BIN_DIR, so telemetry looks for rex only where the test says. */
const withOnly = (variables: Record<string, string>) => ["env", "-u", "REX_BIN_DIR", ...Object.entries(variables).map(([name, value]) => `${name}=${value}`)];
// Each Lander process always looks for rex in /Applications, and CI has no Rex.
test.skipIf(rexAppHere)("telemetry that finds no rex shows that on the board, writes one line about it and none for each agent, resumes no agent, and after a stop, telemetry that finds rex shows no notice", async () => {
  const world = await agentHome();
  world.release();
  rmSync(appRex(world.folder));
  const db = openDatabase(userDatabaseFile(world.folder));
  db.exec(`
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES
      (2, 1, 'github', 'acme/data', 'i15', '#15', 'A second agent', '', 'https://github.com/acme/data/issues/15', 'closed'),
      (3, 1, 'github', 'acme/data', 'i16', '#16', 'A third agent', '', 'https://github.com/acme/data/issues/16', 'closed');
    INSERT INTO agent (id, repo_id, harness, session, block, folder, started_at) VALUES
      (2, 1, 'flywheel', '15f6829ec2fe', 'block-15', '${join(world.folder, "data")}', 1000),
      (3, 1, 'flywheel', '16f6829ec2fe', 'block-16', '${join(world.folder, "data")}', 1000);
    INSERT INTO work (agent_id, issue_id) VALUES (2, 2), (3, 3);
  `);
  const agents = () => db.query("SELECT id, session, block FROM agent ORDER BY id").all();
  const before = agents();
  try {
    {
      await using screen = await openScreen(world.folder, { telemetry: "board", wrapper: withOnly({ ...world.variables, PATH: system }) });
      const frame = await screen.waitFor((lines) => lines[2]?.trimEnd() === noRex);
      expect(frame[0]?.trimEnd()).toBe(headerOf("● telemetry live"));
      expect(frame[3]?.trimEnd()).toBe("");
      // A watch or a resume of each agent runs at the start of telemetry and after each commit, so each line of an agent would be in the log by now.
      await Bun.sleep(2000);
      const log = readFileSync(logOf(world.folder), "utf8").split("\n");
      expect(log.filter((line) => /rex/i.test(line))).toEqual([
        "warning: Telemetry cannot find rex, so it cannot start or resume agents. It looks on the PATH, in $REX_BIN_DIR, in the folder where the Rex app installs rex, and in Rex.app.",
      ]);
      expect(log.filter((line) => /agent \d/.test(line))).toEqual([]);
      expect(agents()).toEqual(before);
      expect(world.prompts()).toEqual([]);
    }
    expect(telemetryOf(world.folder, "status").exitCode).toBe(1);

    await using screen = await openScreen(world.folder, { telemetry: "board", wrapper: withOnly({ ...world.variables, PATH: `${join(world.folder, "bin")}:${join(flywheel, "bin")}:${system}` }) });
    const frame = await screen.waitFor((lines) => lines[0]?.trimEnd() === headerOf("● telemetry live") && lines[4]?.includes("data") === true);
    expect(frame[2]?.trimEnd()).toBe("");
    await until(() => (world.prompts().length === 1 ? true : undefined), "the agent that telemetry finds gets its signal");
  } finally {
    db.close();
  }
}, { timeout: 60_000 });

test("telemetry of a shell with no rex on the PATH and no REX_BIN_DIR finds the rex of the Rex app in the home folder, and each of its Rex calls reaches it", async () => {
  const world = await agentHome();
  world.release();
  const calls = join(world.folder, "rex-calls");
  fakeRex(appRex(world.folder), calls);
  await using screen = await openScreen(world.folder, { telemetry: "board", wrapper: withOnly({ ...world.variables, PATH: `${join(flywheel, "bin")}:${system}` }) });
  const frame = await screen.waitFor((lines) => lines[0]?.trimEnd() === headerOf("● telemetry live") && lines[4]?.includes("data") === true);
  expect(frame[2]?.trimEnd()).toBe("");
  // The status of the agent comes from the fake rex, and only an idle status lets the signal reach the agent.
  await until(() => (Bun.deepEquals(world.deliveries(), delivered) ? true : undefined), "the delivery finishes");
  expect(world.prompts()).toEqual([signalLine]);
  expect(readFileSync(calls, "utf8")).toContain("block-14");
  const log = readFileSync(logOf(world.folder), "utf8");
  expect(log).not.toContain("Executable not found");
  expect(log).not.toContain("cannot find rex");
}, { timeout: 30_000 });

const lander = join(import.meta.dir, "..", "..", "dist", "lander");

/**
 * A home folder with the Repos `data` and `docs` in its config, where telemetry runs the fake rex of `tests/harness/bin` with the Rex
 * sessions: `calls` gives the arguments of each Rex call, and `warnings` the warnings of telemetry. A home with no sessions gives a rex
 * whose `session.list` fails, as when the Rex server does not run.
 */
async function sessionHome(sessions?: readonly { session_id: string; label: string; windows: boolean }[]) {
  const folder = scratchFolder("lander-sessions-");
  const rexFolder = join(folder, "rex");
  const bin = join(folder, "bin");
  for (const each of [rexFolder, bin, join(folder, ".config", "lander"), join(folder, "data"), join(folder, "docs")]) mkdirSync(each, { recursive: true });
  for (const repo of ["data", "docs"]) writeFileSync(join(folder, repo, ".lander.toml"), "rungs = []\n");
  writeFileSync(join(folder, ".config", "lander", "config.toml"), `[[repos]]\npath = "${join(folder, "data")}"\n\n[[repos]]\npath = "${join(folder, "docs")}"\n`);
  const fake = join(import.meta.dir, "..", "harness", "bin", "rex");
  writeFileSync(join(bin, "rex"), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(fake)} "$@"\n`, { mode: 0o755 });
  if (sessions !== undefined) {
    writeFileSync(join(rexFolder, "sessions.json"), JSON.stringify({ sessions: sessions.map(({ session_id, label }) => ({ session_id, label })) }));
    const views = sessions.map(({ session_id, label, windows }) => [session_id, { session_id, label, revision: 1, ...(windows ? { windows: [{ window_id: `window:${label}` }] } : {}) }]);
    writeFileSync(join(rexFolder, "views.json"), JSON.stringify(Object.fromEntries(views)));
  }
  const telemetry = Bun.spawn([...withOnly({ HOME: folder, PATH: `${bin}:${system}`, LANDER_FAKE_REX: rexFolder }), lander, "telemetry"], { stdout: "ignore", stderr: "pipe" });
  let errors = "";
  void telemetry.stderr.pipeTo(new WritableStream({ write: (chunk) => void (errors += new TextDecoder().decode(chunk)) }));
  const calls = (): string[][] => {
    try {
      return readFileSync(join(rexFolder, "calls"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
    } catch {
      return [];
    }
  };
  return {
    folder,
    telemetry,
    calls,
    warnings: () => errors.split("\n").filter((line) => line.startsWith("warning:")),
    [Symbol.asyncDispose]: async () => {
      telemetry.kill("SIGKILL");
      await telemetry.exited;
    },
  };
}

test("telemetry closes each empty Rex session of a Repo at its first poll, and keeps a Repo session with a tab, the board session, and a session of no Repo", async () => {
  await using home = await sessionHome([
    { session_id: "session:lander", label: "◆ Lander", windows: false },
    { session_id: "session:data", label: "DATA", windows: false },
    { session_id: "session:docs", label: "docs", windows: true },
    { session_id: "session:other", label: "scratch", windows: false },
  ]);
  const kills = () => home.calls().filter((call) => call[1] === "session" && call[2] === "kill");
  const lists = () => home.calls().filter((call) => call.includes("session.list")).length;
  await until(() => (kills().length > 0 ? true : undefined), "telemetry closes the empty Rex session of data");
  // A commit of another process runs the check again.
  const before = lists();
  const db = openDatabase(userDatabaseFile(home.folder));
  db.exec("INSERT INTO repo (id, name) VALUES (9, 'another')");
  db.close();
  await until(() => (lists() > before ? true : undefined), "a commit of another process runs the check again");
  expect(new Set(kills().map((call) => call[3]))).toEqual(new Set(["session:data"]));
  expect(home.warnings()).toEqual([]);
}, { timeout: 30_000 });

test("a check of the Rex sessions that fails gives one warning, also when it fails again, and telemetry keeps running", async () => {
  await using home = await sessionHome();
  const lists = () => home.calls().filter((call) => call.includes("session.list")).length;
  await until(() => (home.warnings().length > 0 ? true : undefined), "the failed check gives a warning");
  const before = lists();
  const db = openDatabase(userDatabaseFile(home.folder));
  db.exec("INSERT INTO repo (id, name) VALUES (9, 'another')");
  db.close();
  await until(() => (lists() > before ? true : undefined), "a commit of another process runs the check again");
  // The second check writes its warning after its call to rex, so the wait gives a second warning the time to show.
  await Bun.sleep(1000);
  expect(home.warnings()).toEqual([expect.stringMatching(/^warning: Lander could not close the empty Rex sessions of the Repos\. Error: Rex listed no sessions: /)]);
  expect(home.telemetry.exitCode).toBeNull();
}, { timeout: 30_000 });
