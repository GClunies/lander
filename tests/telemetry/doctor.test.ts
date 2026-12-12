import { expect, test } from "bun:test";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { loadUserConfig, userConfigFile } from "../../src/core/config/load.ts";
import type { RepoEntry } from "../../src/core/config/user-file.ts";
import { openDatabase } from "../../src/core/database.ts";
import { doctorFindings, missionFaults } from "../../src/telemetry/doctor.ts";
import { connectStatusReads } from "../../src/telemetry/tracker/statuses.ts";
import { fakeGitHub } from "./fake-github.ts";
import { fakeMac, scripts, snapshot } from "./fake-mac.ts";
import { fakeLinear } from "./tracker/fake-linear.ts";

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
  const notRunning = { fault: "Telemetry does not run.", repair: "lander" };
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

/**
 * The Projects linked to the public GitHub repository GClunies/lander, with the options of their Status field, as GitHub gave them on
 * 2026-12-12, and an open Project with no option "Done" and a closed Project that the test adds.
 */
const landerProjects = {
  data: {
    repository: {
      projectsV2: {
        nodes: [
          {
            title: "Lander",
            closed: false,
            url: "https://github.com/users/GClunies/projects/2",
            field: {
              id: "PVTSSF_lAHOAbpLvs4BvSHmzhtS7Bs",
              options: [
                { id: "f75ad846", name: "Todo" },
                { id: "47fc9ee4", name: "In Progress" },
                { id: "98236657", name: "Done" },
              ],
            },
          },
          { title: "QA board", closed: false, url: "https://github.com/users/GClunies/projects/9", field: { id: "PVTSSF_qa", options: [{ id: "q1", name: "In QA" }] } },
          { title: "Old plan", closed: true, url: "https://github.com/users/GClunies/projects/1", field: { id: "PVTSSF_old", options: [{ id: "a1", name: "Released" }, { id: "a2", name: "Done" }] } },
        ],
      },
    },
  },
};

test("lander doctor names each status of a rung that no open GitHub Project and no Linear team of the Repo has, and each open GitHub Project with a status of a rung and no status Done, and a mission start does not check the statuses", async () => {
  using mac = fakeMac();
  mac.telemetry();
  mac.program("linear", scripts.linearSignedIn);
  mac.write(userConfigFile(mac.home), `[[repos]]\npath = "${mac.repo}"\ngithub = ["GClunies/lander"]\nlinear = ["DATA", "OPS"]\n`);
  const file = join(mac.repo, ".lander.toml");
  const rung = (name: string, status: string) => `[[rungs]]\nname = "${name}"\nlive = [{ kind = "branch", branch = "main" }]\npromote = { kind = "none" }\n${status}\n`;
  mac.write(file, [rung("dev", 'status = "In Progress"'), rung("staging", 'status = "In QA"'), rung("prod", 'status = "Released"')].join("\n"));
  const github = fakeGitHub((request) => (request === 'POST /graphql {"owner":"GClunies","name":"lander"}' ? landerProjects : undefined));
  const linear = fakeLinear((request) =>
    request === 'POST /graphql {"team":"DATA"}' ? { data: { workflowStates: { nodes: [{ name: "Todo" }, { name: "In Progress" }, { name: "In QA" }, { name: "Done" }] } } } : undefined,
  );
  try {
    const { faults: found } = await doctorFindings(mac.env, connectStatusReads(github.github, linear.linear));
    expect(found).toEqual([
      { fault: `Lander finds no status "Released" in the open GitHub Projects of GClunies/lander, which rungs[2].status of ${file} names.`, repair: `$EDITOR '${file}'` },
      { fault: `The GitHub Project "QA board" of GClunies/lander has no status "Done", which Lander sets when a payload whose Issue got the status of a rung lands.`, repair: "open 'https://github.com/users/GClunies/projects/9'" },
      { fault: `Lander finds no status "Released" in the Linear team DATA, which rungs[2].status of ${file} names.`, repair: `$EDITOR '${file}'` },
      { fault: expect.stringMatching(/^Lander could not read the statuses of OPS\. Linear \{"team":"OPS"\}: /), repair: "linear auth login" },
    ]);
  } finally {
    linear.stop();
  }
  const config = await loadUserConfig(userConfigFile(mac.home));
  expect(await Promise.all(config.repos.map((repo) => missionFaults(config, repo, mac.env)))).toEqual([[]]);
});
