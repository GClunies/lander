import { expect, test } from "bun:test";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { loadConfig, loadUserConfig, userConfigFile } from "../../../src/core/config/load.ts";
import type { RepoEntry } from "../../../src/core/config/user-file.ts";
import { connectDatabase, openDatabase } from "../../../src/core/database.ts";
import { doctorFindings, agentFaults } from "../../../src/telemetry/doctor/doctor.ts";
import { connectGitHub } from "../../../src/telemetry/github.ts";
import { claim, type FailingRead } from "../../../src/telemetry/process/socket.ts";
import { connectStatusReads } from "../../../src/telemetry/tracker/statuses.ts";
import { branchPolicy, fakeGitHub } from "../fake-github.ts";
import { fakeMac, scripts, snapshot } from "../fake-mac.ts";
import { fakeLinear, noLinear } from "../tracker/fake-linear.ts";

type Mac = ReturnType<typeof fakeMac>;

/** The faults of an agent in the Repo of the fake Mac, with the harness that its config.toml gives, the Linear teams of the Repo, and the environment of the checks. */
async function faults(mac: Mac, linear: string[] = [], env = mac.env) {
  const repo: RepoEntry = { name: "repo", path: mac.repo, github: [], linear };
  return agentFaults(await loadUserConfig(userConfigFile(mac.home)), { ...repo, branch_prefix: undefined }, env);
}

const editConfig = (mac: Mac) => `$EDITOR '${userConfigFile(mac.home)}'`;

test("an agent has no fault when each part is ready, and the check never runs the harness", async () => {
  using mac = fakeMac();
  mac.telemetry();
  expect(await faults(mac)).toEqual([]);
  expect(existsSync(mac.ran)).toBe(false);
});

test("the program of the command of the agent harness must be on the PATH", async () => {
  using mac = fakeMac();
  mac.telemetry();
  mac.write(userConfigFile(mac.home), '[agent]\nharness = "claude"\n[harness.claude]\ncommand = "claude --model fable --permission-mode auto"\n');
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

test("the Rex check finds rex in $REX_BIN_DIR, in the folder where the Rex app installs it, and in Rex.app, when the PATH has none", async () => {
  using mac = fakeMac();
  mac.telemetry();
  rmSync(join(mac.bin, "rex"));
  expect(await faults(mac)).toEqual([{ fault: "Rex does not run.", repair: "rex server start" }]);
  const rexBinDir = join(mac.root, "rex-bin");
  mac.program("rex", scripts.rexRuns, rexBinDir);
  expect(await faults(mac, [], { ...mac.env, REX_BIN_DIR: rexBinDir })).toEqual([]);
  const installed = join(mac.home, "Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS");
  mac.program("rex", scripts.rexRuns, installed);
  expect(await faults(mac)).toEqual([]);
  rmSync(join(installed, "rex"));
  mac.program("rex", scripts.rexRuns, join(mac.env.applications, "Rex.app/Contents/Helpers/Rex Server.rex/Contents/MacOS"));
  expect(await faults(mac)).toEqual([]);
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

test("lander doctor reports each read that keeps failing in the telemetry that runs, with the repair of the kind of its failure, until the read works, and an agent start does not check the reads", async () => {
  using mac = fakeMac();
  mac.write(userConfigFile(mac.home), `[[repos]]\npath = "${mac.repo}"\ngithub = ["GClunies/lander"]\n`);
  mkdirSync(dirname(mac.database), { recursive: true });
  const telemetry = await claim(openDatabase(mac.database), true);
  if (telemetry === undefined) throw new Error("another process has the socket");
  const failing = (tracker: FailingRead["tracker"], source: string, read: FailingRead["read"], problem: string, kind: FailingRead["kind"]): FailingRead => ({ tracker, source, read, problem, kind, since: 1_000 });
  const rungs = failing("github", "gclunies/Lander", "rungs", "GitHub answered 404.", "notFound");
  telemetry.failing([
    failing("linear", "PD", "options", "Authentication required, not authenticated.", "signIn"),
    failing("github", "acme/data", "review queue", "GitHub answered 401.", "signIn"),
    rungs,
    failing("github", "acme/web", "Issues", "Could not resolve to a Repository with the name 'acme/web'.", "notFound"),
    failing("github", "acme/data", "PRs", "GitHub answered 502.", "unavailable"),
    failing("linear", "PD", "Issues", "the request failed: TypeError: fetch failed", "unavailable"),
    failing("linear", "PD", "comments", "Query too complex", "refused"),
  ]);
  const github = fakeGitHub(branchPolicy("GClunies/lander", "main", { rules: ["pull_request"] }));
  expect(await doctorFindings(mac.env, undefined, github.github)).toEqual({
    faults: [
      { fault: "Telemetry cannot read the options of the Linear team PD: Authentication required, not authenticated.", repair: "linear auth login" },
      { fault: "Telemetry cannot read the review queue of the GitHub repository acme/data: GitHub answered 401.", repair: "gh auth refresh --hostname github.com --scopes project" },
      { fault: "Telemetry cannot read the rungs of the GitHub repository gclunies/Lander: GitHub answered 404.", repair: `$EDITOR '${join(mac.repo, ".lander.toml")}'` },
      { fault: "Telemetry cannot read the Issues of the GitHub repository acme/web: Could not resolve to a Repository with the name 'acme/web'.", repair: editConfig(mac) },
      { fault: "Telemetry cannot read the PRs of the GitHub repository acme/data: GitHub answered 502.", repair: "open https://www.githubstatus.com" },
      { fault: "Telemetry cannot read the Issues of the Linear team PD: the request failed: TypeError: fetch failed", repair: "open https://linearstatus.com" },
      { fault: "Telemetry cannot read the comments of the Linear team PD: Query too complex", repair: "gh issue create --repo GClunies/lander" },
    ],
    notes: [mac.noWorktreeNote],
  });
  expect(await faults(mac)).toEqual([]);
  // With no config.toml that loads, no Repo names the GitHub repository of the rungs, so config.toml names it.
  mac.write(userConfigFile(mac.home), 'repos = "none"\n');
  telemetry.failing([rungs]);
  expect((await doctorFindings(mac.env)).faults).toContainEqual({ fault: "Telemetry cannot read the rungs of the GitHub repository gclunies/Lander: GitHub answered 404.", repair: editConfig(mac) });
  telemetry.failing([]);
  mac.write(userConfigFile(mac.home), `[[repos]]\npath = "${mac.repo}"\n`);
  expect(await doctorFindings(mac.env)).toEqual({ faults: [], notes: [mac.noWorktreeNote] });
});

test("lander doctor reports telemetry that did not find rex, with its restart as the repair, also with reads that keep failing, and an agent start does not check it", async () => {
  using mac = fakeMac();
  mkdirSync(dirname(mac.database), { recursive: true });
  const telemetry = await claim(openDatabase(mac.database), false);
  if (telemetry === undefined) throw new Error("another process has the socket");
  const noRex = { fault: "Telemetry cannot find rex, so it cannot start or resume agents.", repair: "lander telemetry stop && lander" };
  expect(await doctorFindings(mac.env)).toEqual({ faults: [noRex], notes: [mac.noWorktreeNote] });
  expect(await faults(mac)).toEqual([]);
  telemetry.failing([{ tracker: "github", source: "acme/data", read: "PRs", problem: "GitHub answered 502.", kind: "unavailable", since: 1_000 }]);
  expect(await doctorFindings(mac.env)).toEqual({
    faults: [noRex, { fault: "Telemetry cannot read the PRs of the GitHub repository acme/data: GitHub answered 502.", repair: "open https://www.githubstatus.com" }],
    notes: [mac.noWorktreeNote],
  });
});

test("lander doctor gives a note for the newer release that telemetry found, with the page of the release and lander upgrade, and none when Lander is current", async () => {
  using mac = fakeMac();
  mkdirSync(dirname(mac.database), { recursive: true });
  const telemetry = await claim(openDatabase(mac.database), true);
  if (telemetry === undefined) throw new Error("another process has the socket");
  const findings = (current: string) => doctorFindings(mac.env, undefined, undefined, current);
  expect(await findings("0.2.1")).toEqual({ faults: [], notes: [mac.noWorktreeNote] });
  telemetry.release({ version: "0.3.0", pullRequests: 4, binary: "https://example.invalid/b", checksum: "https://example.invalid/c" });
  expect(await findings("0.2.1")).toEqual({
    faults: [],
    notes: [{ note: "Lander 0.3.0 is out, with 4 merged PRs.", check: "open https://github.com/GClunies/lander/releases/latest", repair: "lander upgrade" }, mac.noWorktreeNote],
  });
  // Telemetry of the old build still tells the release after lander upgrade installed it, and a source build upgrades from its checkout.
  expect(await findings("0.3.0")).toEqual({ faults: [], notes: [mac.noWorktreeNote] });
  expect(await findings("source")).toEqual({ faults: [], notes: [mac.noWorktreeNote] });
  telemetry.release(null);
  expect(await findings("0.2.1")).toEqual({ faults: [], notes: [mac.noWorktreeNote] });
});

test("telemetry that writes no reads that keep failing, for example of an older build, gives no fault of a read", async () => {
  using mac = fakeMac();
  mac.telemetry([{ pid: process.pid, build: "older" }]);
  expect(await doctorFindings(mac.env)).toEqual({ faults: [], notes: [mac.noWorktreeNote] });
});

test("telemetry of an older build, whose reads that keep failing have no kind, gives no fault of a read and none of rex", async () => {
  using mac = fakeMac();
  const read = { tracker: "linear", source: "ENG", read: "Issues", problem: "Not signed in.", since: 1_000 };
  mac.telemetry([{ pid: process.pid, build: "older" }, { failing: [read] }, { failing: [read], rexFound: false }]);
  expect(await doctorFindings(mac.env)).toEqual({ faults: [], notes: [mac.noWorktreeNote] });
});

test("lander doctor gives a note for each yes for every PR of a Repo that the database keeps, with the file that makes Lander ignore it, also with a bad config file, and reads the database read-only", async () => {
  using mac = fakeMac();
  mac.telemetry();
  const notes = async () => (await doctorFindings(mac.env)).notes.filter((note) => note.check !== mac.noWorktreeNote.check);
  expect(await notes()).toEqual([]);
  expect(existsSync(mac.database)).toBe(false);

  mkdirSync(dirname(mac.database), { recursive: true });
  const db = openDatabase(mac.database);
  db.run("INSERT INTO repo (id, name) VALUES (1, 'repo')");
  db.run(`INSERT INTO merge_repo_yes (repo_id, said_at) VALUES (1, ${Date.UTC(2026, 11, 20, 12)})`);
  const version = db.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version ?? 0;
  db.close();
  const check = "lander guide config";
  const repair = "press , on the board, then choose clear on the row merge answer of repo";
  const said = "Lander keeps a yes for every PR of the Repo repo, said in an agent tab at 2026-12-20T12:00:00.000Z";
  expect(await notes()).toEqual([{ note: `${said}, so its agents turn on auto-merge and ask nothing.`, check, repair }]);

  mac.write(join(mac.repo, ".lander.toml"), 'rungs = []\nmerge = "ask"\n');
  const before = snapshot(mac.root, mac.database);
  expect(await notes()).toEqual([{ note: `${said}, and ignores it, because .lander.toml sets the merge gate of the Repo to ask.`, check, repair }]);
  expect(snapshot(mac.root, mac.database)).toEqual(before);

  const unread = (file: string) => [{ note: `${said}, and cannot tell whether a file sets the merge gate of the Repo in place of it, because ${file} does not load.`, check, repair }];
  mac.write(join(mac.repo, ".lander.toml"), 'rungs = "none"\n');
  expect(await notes()).toEqual(unread("the .lander.toml of repo"));
  mac.write(join(mac.repo, ".lander.toml"), "rungs = []\n");
  const configFile = userConfigFile(mac.home);
  const config = await Bun.file(configFile).text();
  mac.write(configFile, `${config}[gates]\nmerge = "auto"\n`);
  expect(await notes()).toEqual([{ note: `${said}, and ignores it, because config.toml sets the merge gate of the Repo to auto.`, check, repair }]);
  mac.write(configFile, `${config}[gates]\nmerge = "never"\n`);
  expect(await notes()).toEqual(unread("config.toml"));
  mac.write(configFile, config);

  // A database that lacks a migration of this build, or has one of a newer build, gives no note, so no SQL of this build runs on it.
  for (const other of [version - 1, version + 1]) {
    const raw = connectDatabase(mac.database);
    raw.exec(`PRAGMA user_version = ${other}`);
    raw.close();
    expect(await notes()).toEqual([]);
  }

  // A file that SQLite cannot read gives one note with the error of SQLite, and the doctor still gives its other findings.
  mac.write(mac.database, "not a database\n");
  expect(await doctorFindings(mac.env)).toEqual({
    faults: [],
    notes: [mac.noWorktreeNote, { note: `Lander could not read the merge answers in the database ${mac.database}. file is not a database`, check: `sqlite3 '${mac.database}' 'PRAGMA quick_check'`, repair: "gh issue create --repo GClunies/lander" }],
  });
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

test("lander doctor names each skill of the agent harness that is only in a shared skill folder that the harness does not read, with the repair", async () => {
  using mac = fakeMac();
  mac.telemetry();
  const skill = (folder: string, name: string) => mac.write(join(folder, ".agents", "skills", name, "SKILL.md"), `---\nname: ${name}\n---\n`);
  skill(mac.home, "grilling");
  skill(mac.home, "deslop");
  skill(mac.repo, "spike");
  skill(mac.repo, "grilling");
  const config = (harness: string) =>
    `[agent]\nharness = "${harness}"\n[harness.${harness}]\nwork_skill = "spike"\nqa_skill = "pstack:poteto-mode"\nreview_skill = "deslop"\nwriting_skill = "grilling"\n[[repos]]\npath = "${mac.repo}"\n`;
  mac.write(userConfigFile(mac.home), config("flywheel"));
  // Flywheel reads ~/.agents/skills, so grilling and deslop have no finding, and a skill in no shared folder belongs to the harness.
  expect(await doctorFindings(mac.env)).toEqual({
    faults: [
      {
        fault: `The harness flywheel does not read ${mac.repo}/.agents/skills, so it does not find the skill spike of harness.flywheel.work_skill.`,
        repair: `cd '${mac.repo}' && mkdir -p .flywheel/skills && ln -s ../../.agents/skills/'spike' .flywheel/skills/`,
      },
    ],
    notes: [mac.noWorktreeNote],
  });
  // An agent start runs no skill check.
  expect(await faults(mac)).toEqual([]);

  mac.program("codex", "exit 1");
  mac.write(userConfigFile(mac.home), config("openai"));
  expect(await doctorFindings(mac.env)).toEqual({ faults: [], notes: [mac.noWorktreeNote] });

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
      mac.noWorktreeNote,
    ],
  });

  // With no writing_skill, the writing skill is lander-writing, which Flywheel reads in ~/.agents/skills of the fake Mac.
  mac.write(userConfigFile(mac.home), `[[repos]]\npath = "${mac.repo}"\n`);
  expect(await doctorFindings(mac.env)).toEqual({ faults: [], notes: [mac.noWorktreeNote] });
  // In no shared skill folder, or only in a folder that the harness does not read, lander-writing gives a fault with the command that
  // installs it, which reaches each Repo, and not the link into one Repo.
  const noLanderWriting = {
    faults: [
      {
        fault: "No shared skill folder that the harness flywheel reads has the skill lander-writing of harness.flywheel.writing_skill.",
        repair: "npx skills add GClunies/lander --skill lander-writing -g -a universal -y",
      },
    ],
    notes: [mac.noWorktreeNote],
  };
  rmSync(join(mac.home, ".agents", "skills", "lander-writing"), { recursive: true });
  expect(await doctorFindings(mac.env)).toEqual(noLanderWriting);
  skill(mac.repo, "lander-writing");
  expect(await doctorFindings(mac.env)).toEqual(noLanderWriting);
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

test("lander doctor names each status of a rung that no open GitHub Project and no Linear team of the Repo has, and each open GitHub Project with a status of a rung and no status Done, and an agent start does not check the statuses", async () => {
  using mac = fakeMac();
  mac.telemetry();
  mac.program("linear", scripts.linearSignedIn);
  mac.write(userConfigFile(mac.home), `[[repos]]\npath = "${mac.repo}"\ngithub = ["GClunies/lander"]\nlinear = ["DATA", "OPS"]\n`);
  const file = join(mac.repo, ".lander.toml");
  const rung = (name: string, status: string) => `[[rungs]]\nname = "${name}"\nlive = [{ kind = "branch", branch = "main" }]\npromote = { kind = "none" }\n${status}\n`;
  mac.write(file, [rung("dev", 'status = "In Progress"'), rung("staging", 'status = "In QA"'), rung("prod", 'status = "Released"')].join("\n"));
  const github = fakeGitHub((request) => (request === 'POST /graphql {"owner":"GClunies","name":"lander"}' ? landerProjects : undefined));
  // The answer of Linear to a key that it does not accept, as it gave it on 2026-12-22.
  const notAuthenticated = {
    errors: [
      {
        message: "Authentication required, not authenticated",
        extensions: { type: "authentication error", code: "AUTHENTICATION_ERROR", statusCode: 401, userError: true, userPresentableMessage: "You need to authenticate to access this operation.", meta: {}, http: { status: 401 } },
      },
    ],
  };
  const linear = fakeLinear((request) =>
    request === 'POST /graphql {"team":"DATA"}'
      ? { data: { workflowStates: { nodes: [{ name: "Todo" }, { name: "In Progress" }, { name: "In QA" }, { name: "Done" }] } } }
      : Response.json(notAuthenticated, { status: 401 }),
  );
  try {
    const policy = fakeGitHub(branchPolicy("GClunies/lander", "main", { rules: ["pull_request"] }));
    const { faults: found } = await doctorFindings(mac.env, connectStatusReads(github.github, linear.linear), policy.github);
    expect(found).toEqual([
      { fault: `Lander finds no status "Released" in the open GitHub Projects of GClunies/lander, which rungs[2].status of ${file} names.`, repair: `$EDITOR '${file}'` },
      { fault: `The GitHub Project "QA board" of GClunies/lander has no status "Done", which Lander sets when an Issue that got the status of a rung lands.`, repair: "open 'https://github.com/users/GClunies/projects/9'" },
      { fault: `Lander finds no status "Released" in the Linear team DATA, which rungs[2].status of ${file} names.`, repair: `$EDITOR '${file}'` },
      { fault: expect.stringMatching(/^Lander could not read the statuses of OPS\. Linear \{"team":"OPS"\}: /), repair: "linear auth login" },
    ]);
  } finally {
    linear.stop();
  }
  const config = await loadConfig(userConfigFile(mac.home));
  expect(await Promise.all(config.repos.map((repo) => agentFaults(config, repo, mac.env)))).toEqual([[]]);
});

test.each([
  // The answers of GitHub as it gave them on 2026-12-22, and a 502, a rate limit, and the server error of GitHub by hand.
  { name: "a 401", answer: () => Response.json({ message: "Bad credentials", documentation_url: "https://docs.github.com/rest", status: "401" }, { status: 401 }), repair: () => "gh auth refresh --hostname github.com --scopes project" },
  {
    name: "an error of the type NOT_FOUND",
    answer: () =>
      Response.json({
        data: { repository: null },
        errors: [{ type: "NOT_FOUND", path: ["repository"], locations: [{ line: 1, column: 3 }], message: "Could not resolve to a Repository with the name 'GClunies/lander'." }],
      }),
    repair: editConfig,
  },
  { name: "a 502", answer: () => new Response("Bad Gateway", { status: 502 }), repair: () => "open https://www.githubstatus.com" },
  { name: "a rate limit", answer: () => new Response(null, { status: 403, headers: { "retry-after": "60" } }), repair: () => "open https://www.githubstatus.com" },
  {
    name: "the server error of GitHub",
    answer: () =>
      Response.json({ data: null, errors: [{ message: "Something went wrong while executing your query on 2026-12-21T18:22:44Z. Please include `C0DE:1234:5678:9ABC:DEF0` when reporting this issue." }] }),
    repair: () => "open https://www.githubstatus.com",
  },
  {
    name: "an error of a field that does not exist",
    answer: () =>
      Response.json({
        errors: [{ path: ["query", "viewer", "noSuchField191"], extensions: { code: "undefinedField", typeName: "User", fieldName: "noSuchField191" }, locations: [{ line: 1, column: 12 }], message: "Field 'noSuchField191' doesn't exist on type 'User'" }],
      }),
    repair: () => "gh issue create --repo GClunies/lander",
  },
])("a failed read of the statuses of a GitHub repository with $name gives the repair of the kind of its failure", async ({ answer, repair }) => {
  using mac = fakeMac();
  mac.telemetry();
  mac.write(userConfigFile(mac.home), `[[repos]]\npath = "${mac.repo}"\ngithub = ["GClunies/lander"]\n`);
  mac.write(join(mac.repo, ".lander.toml"), '[[rungs]]\nname = "dev"\nlive = [{ kind = "branch", branch = "main" }]\npromote = { kind = "none" }\nstatus = "In Progress"\n');
  const github = connectGitHub(async () => "test-token", async () => answer(), () => 1_000);
  const policy = fakeGitHub(branchPolicy("GClunies/lander", "main", { rules: ["pull_request"] }));
  expect(await doctorFindings(mac.env, connectStatusReads(github, noLinear), policy.github)).toEqual({
    faults: [{ fault: expect.stringMatching(/^Lander could not read the statuses of GClunies\/lander\. /), repair: repair(mac) }],
    notes: [mac.noWorktreeNote],
  });
});

test("a rate limit of the check of the pull request requirement gives a note and stops no read of the statuses", async () => {
  using mac = fakeMac();
  mac.telemetry();
  mac.write(userConfigFile(mac.home), `[[repos]]\npath = "${mac.repo}"\ngithub = ["GClunies/lander"]\n`);
  mac.write(join(mac.repo, ".lander.toml"), '[[rungs]]\nname = "dev"\nlive = [{ kind = "branch", branch = "main" }]\npromote = { kind = "none" }\nstatus = "In Progress"\n');
  const github = fakeGitHub((request) => (request === 'POST /graphql {"owner":"GClunies","name":"lander"}' ? landerProjects : undefined));
  const policy = fakeGitHub(() => new Response(null, { status: 403, headers: { "retry-after": "60" } }));
  expect(await doctorFindings(mac.env, connectStatusReads(github.github, noLinear), policy.github)).toEqual({
    faults: [],
    notes: [
      {
        note: "Lander could not check whether the default branch of GClunies/lander requires a pull request. GitHub accepts no request before 1970-01-01T00:01:00.000Z.",
        check: "gh api 'repos/GClunies/lander'",
        repair: "open 'https://github.com/GClunies/lander/settings/branches'",
      },
      mac.noWorktreeNote,
    ],
  });
  expect(github.requests.map(({ request }) => request)).toEqual(['POST /graphql {"owner":"GClunies","name":"lander"}']);
});
