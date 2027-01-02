import { expect, test } from "bun:test";
import { existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { userConfigFile } from "../../src/core/config/load.ts";
import { openDatabase } from "../../src/core/database.ts";
import { fakeMac, scripts, snapshot } from "../telemetry/fake-mac.ts";
import { rexAppHere } from "../harness/rex-app.ts";

const lander = join(import.meta.dir, "..", "..", "dist", "lander");

type Mac = ReturnType<typeof fakeMac>;

/** Runs the built binary on the fake Mac, with its home folder, its PATH, and the temp folder of the test as the only environment. */
function run(mac: Mac, ...args: string[]) {
  return Bun.spawn([lander, ...args], { env: { HOME: mac.home, PATH: mac.bin, TMPDIR: tmpdir() }, stdout: "pipe", stderr: "inherit" });
}

/** Runs `lander doctor`, and gives its exit code and the lines of its output. */
async function doctor(mac: Mac) {
  const doctor = run(mac, "doctor");
  const [output, code] = await Promise.all([doctor.stdout.text(), doctor.exited]);
  return { code, lines: output.trimEnd().split("\n") };
}

/** The line of the note of `lander doctor` on the fake Mac while it has no worktree and no git on its PATH: a note with no repair. */
function noWorktree(mac: Mac): string {
  return `Note: ${mac.noWorktreeNote.note} Check: ${mac.noWorktreeNote.check}`;
}

/** Starts `lander telemetry`, and waits until it listens on its socket. */
async function startTelemetry(mac: Mac) {
  const telemetry = run(mac, "telemetry");
  const reader = telemetry.stdout.getReader();
  const { value } = await reader.read();
  reader.releaseLock();
  expect(new TextDecoder().decode(value)).toStartWith("Telemetry runs.");
  return {
    async [Symbol.asyncDispose]() {
      telemetry.kill("SIGKILL");
      await telemetry.exited;
    },
  };
}

test("lander doctor exits with 0 when it finds no fault", async () => {
  using mac = fakeMac();
  await using _telemetry = await startTelemetry(mac);
  expect(await doctor(mac)).toEqual({ code: 0, lines: ["Lander finds no fault.", noWorktree(mac)] });
}, { timeout: 30_000 });

// Each Lander process always looks for rex in /Applications, and CI has no Rex.
test.skipIf(rexAppHere)("lander doctor reports telemetry that did not find rex, with its restart as the repair, and exits with 1", async () => {
  using mac = fakeMac();
  rmSync(join(mac.bin, "rex"));
  await using _telemetry = await startTelemetry(mac);
  expect(await doctor(mac)).toEqual({
    code: 1,
    lines: ["Rex does not run. Repair: rex server start", "Telemetry cannot find rex, so it cannot start or resume agents. Repair: lander telemetry stop && lander", noWorktree(mac)],
  });
  const stop = run(mac, "telemetry", "stop");
  expect(await stop.exited).toBe(0);
}, { timeout: 30_000 });

test("lander doctor checks the sign-in of Linear for a Repo with a Linear team, and prints no API key", async () => {
  using mac = fakeMac();
  // A socket of the test, so that no telemetry reads Linear with the fake API key.
  mac.telemetry();
  mac.write(userConfigFile(mac.home), `[[repos]]\npath = "${mac.repo}"\nlinear = ["DATA"]\n`);
  mac.program("linear", scripts.linearSignedIn);
  expect(await doctor(mac)).toEqual({ code: 0, lines: ["Lander finds no fault.", noWorktree(mac)] });
  mac.program("linear", scripts.fails);
  expect(await doctor(mac)).toEqual({ code: 1, lines: ["linear is not signed in to Linear. Repair: linear auth login", noWorktree(mac)] });
}, { timeout: 30_000 });

test("lander doctor gives one line for each fault with the command that repairs it, and exits with 1", async () => {
  using mac = fakeMac();
  const other = join(mac.root, "other");
  mac.write(userConfigFile(mac.home), `[harness.flywheel]\ncommand = "codex -s read-only"\n\n[[repos]]\npath = "${mac.repo}"\n\n[[repos]]\npath = "${other}"\n`);
  mac.program("gh", scripts.fails);
  mac.program("rex", scripts.fails);
  expect(await doctor(mac)).toEqual({
    code: 1,
    lines: [
      `The program "codex" of harness.flywheel.command is not on the PATH. Repair: $EDITOR '${userConfigFile(mac.home)}'`,
      "gh is not signed in to github.com. Repair: gh auth login",
      "Rex does not run. Repair: rex server start",
      "Telemetry does not run. Repair: lander",
      `${other}/.lander.toml does not exist. Repair: $EDITOR '${other}/.lander.toml'`,
      noWorktree(mac),
    ],
  });
}, { timeout: 30_000 });

test("a Tracker whose sign-in fails is one fault, and lander doctor reads none of its statuses", async () => {
  using mac = fakeMac();
  mac.telemetry();
  mac.write(userConfigFile(mac.home), `[[repos]]\npath = "${mac.repo}"\ngithub = ["acme/data"]\nlinear = ["DATA"]\n`);
  mac.write(join(mac.repo, ".lander.toml"), '[[rungs]]\nname = "dev"\nlive = [{ kind = "branch", branch = "main" }]\npromote = { kind = "none" }\nstatus = "In QA"\n');
  mac.program("gh", scripts.fails);
  mac.program("linear", scripts.fails);
  const signedOut = ["gh is not signed in to github.com. Repair: gh auth login", "linear is not signed in to Linear. Repair: linear auth login", noWorktree(mac)];
  expect(await doctor(mac)).toEqual({ code: 1, lines: signedOut });
  rmSync(join(mac.bin, "gh"));
  rmSync(join(mac.bin, "linear"));
  expect(await doctor(mac)).toEqual({ code: 1, lines: signedOut });
}, { timeout: 30_000 });

test("a bad config.toml is one fault, and the checks that need no config run too", async () => {
  using mac = fakeMac();
  const config = userConfigFile(mac.home);
  mac.write(config, "[chat]\nheight_percent = 40\n");
  expect(await doctor(mac)).toEqual({
    code: 1,
    lines: [
      `${config}: chat must be one of the keys "agent", "harness", "notifications", "gates", "review_queue", "repos", "board", "linear", "theme", "release_check_minutes". Repair: $EDITOR '${config}'`,
      "Telemetry does not run. Repair: lander",
      noWorktree(mac),
    ],
  });
}, { timeout: 30_000 });

test("lander doctor changes no file and no row, makes no database, and never runs a harness", async () => {
  using mac = fakeMac();
  expect((await doctor(mac)).code).toBe(1);
  expect(existsSync(join(mac.home, ".local"))).toBe(false);

  await using _telemetry = await startTelemetry(mac);
  // The first poll of telemetry writes the `repo` row of the Repo, and then telemetry writes nothing for a minute.
  const db = openDatabase(mac.database);
  while (db.query("SELECT id FROM repo WHERE name = 'repo'").get() === null) await Bun.sleep(50);
  db.close();
  mac.program("gh", scripts.fails);
  mac.write(join(mac.repo, ".lander.toml"), 'rungs = "none"\n');
  const before = snapshot(mac.root, mac.database);
  expect(before.rows.find(({ name }) => name === "repo")?.rows).toEqual([{ id: 1, name: "repo" }]);
  expect((await doctor(mac)).code).toBe(1);
  expect(snapshot(mac.root, mac.database)).toEqual(before);
  expect(existsSync(mac.ran)).toBe(false);
}, { timeout: 30_000 });

test("lander doctor prints a note apart from the faults, and a note alone keeps the exit code 0", async () => {
  using mac = fakeMac();
  mac.telemetry();
  mac.program("claude", "exit 1");
  mac.write(join(mac.home, ".agents", "skills", "grilling", "SKILL.md"), "---\nname: grilling\n---\n");
  mac.write(userConfigFile(mac.home), `[agent]\nharness = "claude"\n[harness.claude]\nwork_skill = "grilling"\n[[repos]]\npath = "${mac.repo}"\n`);
  expect(await doctor(mac)).toEqual({
    code: 0,
    lines: [
      "Lander finds no fault.",
      'Note: The harness claude reads ~/.agents/skills only through a folder of its own, which Lander does not read. Check: ls -ld "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills" Repair: mkdir -p "${CLAUDE_CONFIG_DIR:-$HOME/.claude}" && { test -e "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills" || ln -s ~/.agents/skills "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills"; }',
      noWorktree(mac),
    ],
  });
}, { timeout: 30_000 });
