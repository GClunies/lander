import { expect, test } from "bun:test";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { loadUserConfig, userConfigFile } from "../../src/core/config/load.ts";
import type { RepoEntry } from "../../src/core/config/user-file.ts";
import { openDatabase } from "../../src/core/database.ts";
import { doctorFindings, missionFaults } from "../../src/telemetry/doctor.ts";
import { fakeMac, scripts, snapshot } from "./fake-mac.ts";

type Mac = ReturnType<typeof fakeMac>;

/** The faults of a mission in the Repo of the fake Mac, with the harness that its config.toml gives, and the Linear teams of the Repo. */
async function faults(mac: Mac, linear: string[] = []) {
  const repo: RepoEntry = { name: "repo", path: mac.repo, github: [], linear };
  return missionFaults(await loadUserConfig(userConfigFile(mac.home)), repo, mac.env);
}

const editConfig = (mac: Mac) => `$EDITOR '${userConfigFile(mac.home)}'`;

test("a mission has no fault when each part is ready, and the check never runs the harness", async () => {
  using mac = fakeMac();
  mac.telemetry();
  expect(await faults(mac)).toEqual([]);
  expect(existsSync(mac.ran)).toBe(false);
});

test("the program of the command of the mission harness must be on the PATH", async () => {
  using mac = fakeMac();
  mac.telemetry();
  mac.write(userConfigFile(mac.home), '[mission]\nharness = "claude"\n[harness.claude]\ncommand = "claude --model fable --permission-mode auto"\n');
  expect(await faults(mac)).toEqual([{ fault: 'The program "claude" of harness.claude.command is not on the PATH.', repair: editConfig(mac) }]);
  mac.program("claude", "exit 1");
  expect(await faults(mac)).toEqual([]);
});

test("the program of a command is its first word after the variable assignments", async () => {
  using mac = fakeMac();
  mac.telemetry();
  mac.write(userConfigFile(mac.home), '[harness.flywheel]\ncommand = "FLYWHEEL_LOG=debug  flywheel --model x"\n');
  expect(await faults(mac)).toEqual([]);
  expect(existsSync(mac.ran)).toBe(false);
});

test("a mission does not check the chat command", async () => {
  using mac = fakeMac();
  mac.telemetry();
  mac.write(userConfigFile(mac.home), '[chat]\ncommand = "codex -s read-only"\n');
  expect(await faults(mac)).toEqual([]);
});

test("gh must be on the PATH and signed in to github.com", async () => {
  using mac = fakeMac();
  mac.telemetry();
  const notSignedIn = { fault: "gh is not signed in to github.com.", repair: "gh auth login" };
  mac.program("gh", scripts.fails);
  expect(await faults(mac)).toEqual([notSignedIn]);
  rmSync(join(mac.bin, "gh"));
  expect(await faults(mac)).toEqual([notSignedIn]);
});

test("a Repo with no Linear team runs no Linear check", async () => {
  using mac = fakeMac();
  mac.telemetry();
  const ran = join(mac.root, "linear-ran");
  mac.program("linear", `touch '${ran}'\nexit 1`);
  expect(await faults(mac)).toEqual([]);
  expect(existsSync(ran)).toBe(false);
});

test("a Repo with a Linear team needs a linear that is signed in", async () => {
  using mac = fakeMac();
  mac.telemetry();
  mac.program("linear", scripts.linearSignedIn);
  expect(await faults(mac, ["DATA"])).toEqual([]);
});

test("a linear that is not on the PATH or not signed in is a fault, with the command that repairs it", async () => {
  using mac = fakeMac();
  mac.telemetry();
  const notSignedIn = { fault: "linear is not signed in to Linear.", repair: "linear auth login" };
  expect(await faults(mac, ["DATA"])).toEqual([notSignedIn]);
  mac.program("linear", scripts.fails);
  expect(await faults(mac, ["DATA"])).toEqual([notSignedIn]);
  // This linear exits with 0 only for a command that Lander does not send.
  mac.program("linear", '[ "$*" = "auth whoami" ]');
  expect(await faults(mac, ["DATA"])).toEqual([notSignedIn]);
});

test("the Rex server must run, and the check never starts one", async () => {
  using mac = fakeMac();
  mac.telemetry();
  const notRunning = { fault: "Rex does not run.", repair: "rex server start" };
  mac.program("rex", scripts.fails);
  expect(await faults(mac)).toEqual([notRunning]);
  // This rex answers only a call that lets it start a server.
  mac.program("rex", '[ "$*" = "server status" ]');
  expect(await faults(mac)).toEqual([notRunning]);
});

test("telemetry must run: a process listens on its socket", async () => {
  using mac = fakeMac();
  const notRunning = { fault: "Telemetry does not run.", repair: "lander telemetry" };
  expect(await faults(mac)).toEqual([notRunning]);
  const telemetry = mac.telemetry();
  expect(await faults(mac)).toEqual([]);
  telemetry.stop(true);
  expect(await faults(mac)).toEqual([notRunning]);
});

test("the .lander.toml of the Repo must exist and load", async () => {
  using mac = fakeMac();
  mac.telemetry();
  const file = join(mac.repo, ".lander.toml");
  const repair = `$EDITOR '${file}'`;
  mac.write(file, 'rungs = "none"\n');
  expect(await faults(mac)).toEqual([{ fault: `${file}: rungs must be a list of rungs, for example rungs = [] for a Repo with no deploy target.`, repair }]);
  rmSync(file);
  expect(await faults(mac)).toEqual([{ fault: `${file} does not exist.`, repair }]);
});

test("the checks change no file and no row, and make no database", async () => {
  using mac = fakeMac();
  await faults(mac);
  expect(existsSync(dirname(mac.database))).toBe(false);

  mkdirSync(dirname(mac.database), { recursive: true });
  const db = openDatabase(mac.database);
  db.run("INSERT INTO repo (name) VALUES ('acme/data')");
  db.close();
  mac.telemetry();
  mac.program("gh", scripts.fails);
  mac.write(join(mac.repo, ".lander.toml"), 'rungs = "none"\n');
  const before = snapshot(mac.root, mac.database);
  expect(before.rows.find(({ name }) => name === "repo")?.rows).toEqual([{ id: 1, name: "acme/data" }]);
  expect(await faults(mac)).toHaveLength(2);
  expect(snapshot(mac.root, mac.database)).toEqual(before);
});

test("lander doctor names each skill of the mission harness that is only in a shared skill folder that the harness does not read, with the repair", async () => {
  using mac = fakeMac();
  mac.telemetry();
  const skill = (folder: string, name: string) => mac.write(join(folder, ".agents", "skills", name, "SKILL.md"), `---\nname: ${name}\n---\n`);
  skill(mac.home, "grilling");
  skill(mac.home, "deslop");
  skill(mac.repo, "spike");
  skill(mac.repo, "grilling");
  const config = (harness: string) =>
    `[mission]\nharness = "${harness}"\n[harness.${harness}]\nplan_skill = "grilling"\nwork_skill = "spike"\nqa_skill = "pstack:poteto-mode"\nreview_skill = "deslop"\n[[repos]]\npath = "${mac.repo}"\n`;
  mac.write(userConfigFile(mac.home), config("flywheel"));
  // Flywheel reads ~/.agents/skills, so grilling and deslop have no finding, and a skill in no shared folder belongs to the harness.
  expect(await doctorFindings(mac.env)).toEqual({
    faults: [
      {
        fault: `The harness flywheel does not read ${mac.repo}/.agents/skills, so it does not find the skill spike of harness.flywheel.work_skill.`,
        repair: `cd '${mac.repo}' && mkdir -p .flywheel/skills && ln -s ../../.agents/skills/'spike' .flywheel/skills/`,
      },
    ],
    notes: [],
  });
  // A mission start runs no skill check.
  expect(await faults(mac)).toEqual([]);

  mac.program("codex", "exit 1");
  mac.write(userConfigFile(mac.home), config("openai"));
  expect(await doctorFindings(mac.env)).toEqual({ faults: [], notes: [] });

  // Claude reads ~/.agents/skills only through a folder of its own, so grilling and deslop give one note and no fault.
  mac.program("claude", "exit 1");
  mac.write(userConfigFile(mac.home), config("claude"));
  expect(await doctorFindings(mac.env)).toEqual({
    faults: [
      {
        fault: `The harness claude does not read ${mac.repo}/.agents/skills, so it does not find the skill spike of harness.claude.work_skill.`,
        repair: `cd '${mac.repo}' && mkdir -p .claude/skills && ln -s ../../.agents/skills/'spike' .claude/skills/`,
      },
    ],
    notes: [
      {
        note: "The harness claude reads ~/.agents/skills only through a folder of its own, which Lander does not read.",
        check: 'ls -ld "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills"',
        repair: 'mkdir -p "${CLAUDE_CONFIG_DIR:-$HOME/.claude}" && { test -e "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills" || ln -s ~/.agents/skills "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills"; }',
      },
    ],
  });
  expect(existsSync(mac.ran)).toBe(false);
});
