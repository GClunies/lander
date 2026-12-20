import { expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openDatabase, openUserDatabase, userDatabaseFile } from "../../../src/core/database.ts";
import { scratchFolder } from "../../scratch.ts";
import { configureRepos, openScreen } from "../screen.ts";

const lander = join(import.meta.dir, "..", "..", "..", "dist", "lander");
const startUsage = 'Usage: lander start <issue>\n       lander start --repo <repo> "<text>"\n       lander start --project <project>\n       lander start --pr <PR>\n';
const planUsage = "Usage: lander plan <issue or project>\n";
const issueUsage = `Usage: lander issue edit <issue> <change>...
       lander issue new --repo <repo> [--source <GitHub repository or Linear team>] --title <title> [<change>...]
         where each <change> is one of these flags, and a flag that names a Tracker is only for its Issues:
         --title <title>
         --body-file <file>|-
         --state open|closed (GitHub)
         --status <status> [--status-project <project>]
         --add-label <label>
         --remove-label <label>
         --add-project <project> (GitHub)
         --remove-project <project> (GitHub)
         --project <project>|none (Linear)
         --add-blocker <issue>
         --remove-blocker <issue>
         --add-assignee <person> (GitHub)
         --remove-assignee <person> (GitHub)
         --assignee <person>|none (Linear)
         --milestone <milestone>|none
         --priority none|urgent|high|medium|low (Linear)
         --due <YYYY-MM-DD>|none (Linear)
         An add or a remove can repeat. lander issue new takes no --state, no remove, and no blocker.
       lander issue delete <issue> [--rewire | --keep-links] [--yes]
         An Issue with links needs --rewire, which re-wires them first, or --keep-links, which leaves them to you.
         A delete asks for a yes on a terminal, and --yes skips the question. Off a terminal a delete needs --yes.
`;
const projectUsage = `Usage: lander project delete <project> [--move-to <project>|none | --keep-issues] [--yes]
         A Project with Issues needs --move-to, which moves them first, or --keep-issues, which leaves them to you.
         A delete asks for a yes on a terminal, and --yes skips the question. Off a terminal a delete needs --yes.
`;

const each = [
  "Usage: lander",
  "       lander status",
  "       lander guide",
  "       lander guide config",
  "       lander doctor",
  "       lander telemetry",
  "       lander telemetry status",
  "       lander telemetry stop",
  "       lander start <issue>",
  '       lander start --repo <repo> "<text>"',
  "       lander start --project <project>",
  "       lander start --pr <PR>",
  "       lander plan <issue or project>",
  "       lander qa report <issue> <rung> pass|fail, with the evidence on stdin",
  "       lander review <PR>",
  issueUsage.replace("Usage: ", "       "),
].join("\n") + projectUsage.replace("Usage: ", "       ");

/** Runs the binary with the arguments in a new home folder, and gives the result and whether the binary made its data folder. */
async function bare(...args: string[]) {
  const home = scratchFolder("lander-home-");
  const result = Bun.spawnSync([lander, ...args], { env: { ...process.env, HOME: home } });
  return { exitCode: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString(), data: existsSync(join(home, ".local", "share", "lander")) };
}

test.each(["--help", "-h"])("lander %s prints the usage of each command, opens no board, and exits with 0", async (flag) => {
  expect(await bare(flag)).toEqual({ exitCode: 0, stdout: each, stderr: "", data: false });
});

test.each(["board", "--version", "help"])("lander %s is an unknown command, so lander prints the usage of each command and exits with 1", async (command) => {
  expect(await bare(command)).toEqual({ exitCode: 1, stdout: "", stderr: each, data: false });
});

test.each<string[]>([["start"], ["status", "now"], ["stop", "--force"]])("lander telemetry %p gives the usage of telemetry and exits with 1", async (...args) => {
  const telemetry = "Usage: lander telemetry\n       lander telemetry status\n       lander telemetry stop\n";
  expect(await bare("telemetry", ...args)).toEqual({ exitCode: 1, stdout: "", stderr: telemetry, data: false });
});

const glossary = readFileSync(join(import.meta.dir, "..", "..", "..", "GLOSSARY.md"), "utf8");
const configuration = readFileSync(join(import.meta.dir, "..", "..", "..", "docs", "configuration.md"), "utf8");

test("lander guide prints what Lander is, the glossary with no word to avoid, the usage of each command, and the next setup step, with no config and no database", async () => {
  const { exitCode, stdout, stderr, data } = await bare("guide");
  expect({ exitCode, stderr, data }).toEqual({ exitCode: 0, stderr: "", data: false });
  expect(stdout).toStartWith("# Lander\n");
  expect(stdout).toContain("`lander status`");
  const [words = "", avoid = ""] = glossary.split("\n## Words to avoid\n");
  expect(stdout).toContain(words.trimEnd());
  const avoided = [...avoid.matchAll(/^\| ([a-z]+) \|/gm)].map(([, word]) => word);
  expect(avoided.length).toBeGreaterThan(0);
  for (const word of avoided) expect(stdout).not.toMatch(new RegExp(`\\b${word}s?\\b`, "i"));
  expect(stdout).toContain(`## Commands\n\n${each}`);
  expect(stdout).toEndWith("## Setup\n\nNext: add your first Repo. Ask your agent to set up Lander.\n");
});

test("lander guide config prints the reference of the config files, and a bad config.toml or .lander.toml makes its repair the next step", async () => {
  expect(await bare("guide", "config")).toEqual({ exitCode: 0, stdout: `${configuration.trimEnd()}\n`, stderr: "", data: false });
  expect(await bare("guide", "rungs")).toEqual({ exitCode: 1, stdout: "", stderr: "Usage: lander guide\n       lander guide config\n", data: false });
  const home = scratchFolder("lander-home-");
  mkdirSync(join(home, ".config", "lander"), { recursive: true });
  writeFileSync(join(home, ".config", "lander", "config.toml"), "[chat]\nheight_percent = 40\n");
  const guide = () => Bun.spawnSync([lander, "guide"], { env: { ...process.env, HOME: home } }).stdout.toString();
  expect(guide()).toEndWith(`Repair the config first: ${join(home, ".config", "lander", "config.toml")}: chat must be one of the keys "agent", "harness", "notifications", "gates", "review_queue", "repos", "theme".\n`);
  // The Repo folder has no .lander.toml.
  writeFileSync(join(home, ".config", "lander", "config.toml"), `[[repos]]\npath = "${home}"\n`);
  expect(guide()).toEndWith(`Repair the config first: ${join(home, ".lander.toml")}: rungs must be a list of rungs, for example rungs = [] for a Repo with no deploy target.\n`);
});

test("lander status with no agent prints the board and exits at once, with no wait for a status", async () => {
  const started = Date.now();
  const { exitCode, stdout, stderr } = await bare("status");
  expect({ exitCode, stdout, stderr }).toEqual({ exitCode: 0, stdout: "No Repos yet.\n", stderr: "" });
  // The wait for the status of the agents is 2 seconds.
  expect(Date.now() - started).toBeLessThan(1_500);
});

async function run(...args: string[]) {
  return runIn(scratchFolder("lander-home-"), "", ...args);
}

function runIn(home: string, input: string, ...args: string[]) {
  const result = Bun.spawnSync([lander, ...args], { env: { ...process.env, HOME: home }, stdin: new Blob([input]) });
  return { exitCode: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
}

test.each<[string, ...string[]]>([
  [startUsage, "start"],
  [startUsage, "start", "#14", "#15"],
  [startUsage, "start", "--repo", "data"],
  [startUsage, "start", "--repo", "data", " "],
  [startUsage, "start", "--project"],
  [startUsage, "start", "--project", "Billing", "data"],
  [startUsage, "start", "--pr"],
  [startUsage, "start", "--pr", "acme/data#7", "acme/data#8"],
  [planUsage, "plan"],
  [planUsage, "plan", "#14", "#15"],
  [projectUsage, "project"],
  [projectUsage, "project", "delete"],
  [projectUsage, "project", "edit", "Billing"],
  [projectUsage, "project", "delete", "Billing", "--move-to"],
  [projectUsage, "project", "delete", "Billing", "--keep-issues", "--keep-issues"],
  [projectUsage, "project", "delete", "Billing", "--rewire"],
])(
  "lander %p %p gives the usage of the command and exits with 1",
  async (expected, ...args) => {
    expect(await run(...args)).toEqual({ exitCode: 1, stdout: "", stderr: expected });
  },
);

test("lander start fails with the reason for an Issue or a Project that is not in the database", async () => {
  expect(await run("start", "#99")).toEqual({ exitCode: 1, stdout: "", stderr: "No Issue has the key or the URL #99.\n" });
  expect(await run("start", "--project", "Billing")).toEqual({ exitCode: 1, stdout: "", stderr: "No Project has the title or the URL Billing.\n" });
});

test("lander start --pr fails with the reason for a text that is not a PR and for a PR of a GitHub repository that no Repo has, and starts nothing", async () => {
  const home = scratchFolder("lander-home-");
  expect(runIn(home, "", "start", "--pr", "the export PR")).toEqual({ exitCode: 1, stdout: "", stderr: "the export PR is not a PR. Give a URL of a PR, or owner/name#12.\n" });
  expect(runIn(home, "", "start", "--pr", "https://github.com/acme/data/pull/7")).toEqual({
    exitCode: 1,
    stdout: "",
    stderr: "No Repo of config.toml has the GitHub repository acme/data. An agent works in the folder of a Repo.\n",
  });
  const db = openUserDatabase(home);
  expect(db.query("SELECT count(*) AS n FROM agent").get()).toEqual({ n: 0 });
  db.close();
});

test("lander start --project asks for a yes that states the count of Issues, and a no starts nothing", async () => {
  const home = scratchFolder("lander-home-");
  const repo = join(home, "repos", "data");
  await Bun.write(join(repo, ".lander.toml"), "rungs = []\n");
  await Bun.write(join(home, ".config", "lander", "config.toml"), `[[repos]]\npath = "${repo}"\n`);
  const db = openUserDatabase(home);
  db.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO project (id, tracker, source_id, title, url) VALUES (1, 'github', 'p1', 'Billing', 'https://github.com/orgs/acme/projects/1');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES
      (21, 1, 'github', 'acme/data', 'i21', '#21', 'Invoice table', '', 'u21', 'open'),
      (22, 1, 'github', 'acme/data', 'i22', '#22', 'Invoice export', '', 'u22', 'open');
    INSERT INTO issue_project (issue_id, project_id, position) VALUES (21, 1, 0), (22, 1, 0);
  `);
  expect(runIn(home, "n\n", "start", "--project", "Billing")).toEqual({
    exitCode: 1,
    stdout: "Start one agent for 2 Issues of Billing in data? [y/N] ",
    stderr: "The agent did not start.\n",
  });
  expect(db.query("SELECT count(*) AS n FROM agent").get()).toEqual({ n: 0 });
  db.close();
});

test("lander plan fails with the reason for an Issue or a Project that is not in the database", async () => {
  expect(await run("plan", "#99")).toEqual({ exitCode: 1, stdout: "", stderr: "No Issue has the key or the URL #99, and no Project has the URL or the title #99.\n" });
});

const merge = "a".repeat(40);
const qaUsage = "Usage: lander qa report <issue> <rung> pass|fail, with the evidence on stdin\n";

/** A home folder whose config.toml names the Repo data, and whose database has the agent of #14, and its PR 12, whose merge commit is live on dev and waits for its QA report. */
async function liveOnDev() {
  const home = scratchFolder("lander-home-");
  await configureRepos(home, { data: "rungs = []\n" });
  const db = openUserDatabase(home);
  db.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO rung (id, repo_id, name) VALUES (1, 1, 'dev'), (2, 1, 'prod');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES (1, 1, 'github', 'acme/data', 'i14', '#14', 'Export', '', 'https://github.com/acme/data/issues/14', 'open');
    INSERT INTO agent (id, repo_id, harness) VALUES (1, 1, 'flywheel');
    INSERT INTO work (id, agent_id, issue_id) VALUES (1, 1, 1);
    INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state, merge_sha) VALUES (1, 'acme/data', 12, 'change', 1, 0, 'h1', 0, 'merged', '${merge}');
    INSERT INTO deployment (rung_id, commit_sha) VALUES (1, '${merge}');
  `);
  return { home, db };
}

function qa(home: string, input: string, ...args: string[]) {
  const result = Bun.spawnSync([lander, "qa", ...args], { env: { ...process.env, HOME: home }, stdin: new Blob([input]) });
  return { exitCode: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
}

test.each([[], ["report"], ["report", "#14", "dev"], ["report", "#14", "local", "pass"], ["report", "#14", "dev", "ok"], ["report", "#14", "dev", "pass", "now"], ["send", "#14", "dev", "pass"]])(
  "lander qa %p gives the usage and exits with 1",
  async (...args) => {
    const { home } = await liveOnDev();
    expect(qa(home, "", ...args)).toEqual({ exitCode: 1, stdout: "", stderr: qaUsage });
  },
);

test("lander qa report refuses a report with no evidence, and a line of evidence that is not a JSON object with a command and an output", async () => {
  const { home, db } = await liveOnDev();
  const example = 'for example: {"command": "curl -fsS https://dev.example.com/health", "output": "ok"}\n';
  expect(qa(home, "\n  \n", "report", "#14", "dev", "pass")).toEqual({
    exitCode: 1,
    stdout: "",
    stderr: `The QA report has no evidence. Give each command that the QA ran, and its output, on stdin, one JSON object on each line, ${example}`,
  });
  for (const line of ["curl -fsS https://dev.example.com/health", '{"command": "", "output": "ok"}', '{"command": "make qa"}', '{"command": "make qa", "output": "ok", "result": "pass"}']) {
    expect(qa(home, `{"command": "make qa", "output": "ok"}\n${line}\n`, "report", "#14", "dev", "pass")).toEqual({
      exitCode: 1,
      stdout: "",
      stderr: `Line 2 of the evidence is not a JSON object with the keys "command" and "output", ${example}`,
    });
  }
  expect(db.query("SELECT count(*) AS n FROM qa_run").get()).toEqual({ n: 0 });
  db.close();
});

test("lander qa report refuses a report for a rung where the merge commit is not live", async () => {
  const { home, db } = await liveOnDev();
  expect(qa(home, '{"command": "make qa", "output": "ok"}\n', "report", "#14", "prod", "pass")).toEqual({
    exitCode: 1,
    stdout: "",
    stderr: "Lander takes a QA report for prod only while the merge commit of #14 is live there and has no report. #14 is now: live on dev, waiting for the QA report.\n",
  });
  expect(db.query("SELECT count(*) AS n FROM qa_run").get()).toEqual({ n: 0 });
  db.close();
});

test("lander qa report writes one qa_run row for the live commit, with one evidence row for each line on stdin", async () => {
  const { home, db } = await liveOnDev();
  const evidence = ['{"command": "curl -fsS https://dev.example.com/health", "output": "ok"}', JSON.stringify({ command: "bun run qa", output: "3 checks\n0 warnings" })].join("\n");
  expect(qa(home, evidence, "report", "https://github.com/acme/data/issues/14", "dev", "fail")).toEqual({
    exitCode: 0,
    stdout: "QA failed on dev for the merge commit aaaaaaa of #14, with the evidence of 2 commands.\n",
    stderr: "",
  });
  expect(db.query("SELECT work_id, rung_id, commit_sha, result FROM qa_run").all()).toEqual([{ work_id: 1, rung_id: 1, commit_sha: merge, result: "fail" }]);
  expect(db.query("SELECT qa_run_id, command, output FROM evidence ORDER BY id").all()).toEqual([
    { qa_run_id: 1, command: "curl -fsS https://dev.example.com/health", output: "ok" },
    { qa_run_id: 1, command: "bun run qa", output: "3 checks\n0 warnings" },
  ]);
  db.close();
});

const reviewUsage = "Usage: lander review <PR>\n";

function review(home: string, ...args: string[]) {
  const result = Bun.spawnSync([lander, "review", ...args], { env: { ...process.env, HOME: home } });
  return { exitCode: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
}

test.each<string[]>([[], ["acme/data#1", "acme/data#2"]])("lander review %p gives the usage and exits with 1", async (...args) => {
  expect(review(scratchFolder("lander-home-"), ...args)).toEqual({ exitCode: 1, stdout: "", stderr: reviewUsage });
});

test("lander review refuses a text that is not a PR, a bare number, and a PR of a GitHub repository that no Repo has, and starts nothing", async () => {
  const home = scratchFolder("lander-home-");
  expect(review(home, "the export PR")).toEqual({ exitCode: 1, stdout: "", stderr: "the export PR is not a PR. Give a URL of a PR, or owner/name#12.\n" });
  expect(review(home, "12")).toEqual({ exitCode: 1, stdout: "", stderr: "12 is not a PR. Give a URL of a PR, or owner/name#12.\n" });
  expect(review(home, "https://github.com/acme/data/pull/12")).toEqual({
    exitCode: 1,
    stdout: "",
    stderr: "No Repo of config.toml has the GitHub repository acme/data. The review agent of a PR runs in the folder of its Repo.\n",
  });
  const db = openUserDatabase(home);
  expect(db.query("SELECT count(*) AS n FROM agent").get()).toEqual({ n: 0 });
  db.close();
});

/** The files in the temp folder, at any depth. */
const filesIn = (temp: string) => readdirSync(temp, { recursive: true, withFileTypes: true }).filter((entry) => !entry.isDirectory());

/** The commands that draw no board. `lander telemetry` runs until it gets a signal. */
const commands = ["--help", "doctor", "telemetry", "telemetry status", "telemetry stop", "start #99", "qa report", "review acme/data#12"];

/** Runs a command of the binary in a new home folder with the temp folder, and stops `lander telemetry` after its first line. */
async function runCommand(temp: string, command: string) {
  const run = Bun.spawn([lander, ...command.split(" ")], { env: { ...process.env, HOME: scratchFolder("lander-home-"), TMPDIR: temp }, stdout: "pipe", stderr: "ignore" });
  if (command === "telemetry") {
    await run.stdout.getReader().read();
    run.kill();
  }
  await run.exited;
}

/** The ends of the board: the key q, and the signals of a stop and of a closed tab. */
type End = "q" | "SIGTERM" | "SIGHUP";
const ends: End[] = ["q", "SIGTERM", "SIGHUP"];

/** Opens the board in a new home folder with the temp folder, checks that the temp folder holds no file while the board runs, and ends the board. */
async function runBoard(temp: string, end: End) {
  await using screen = await openScreen(scratchFolder("lander-home-"), { temp });
  await screen.waitFor((lines) => lines[3]?.includes("No Repos yet.") === true);
  expect(filesIn(temp)).toEqual([]);
  if (end === "q") screen.press("q");
  else screen.board.kill(end);
  await screen.board.exited;
}

test.each(commands)("lander %s leaves no file in the temp folder", async (command) => {
  const temp = scratchFolder("lander-temp-");
  await runCommand(temp, command);
  expect(filesIn(temp)).toEqual([]);
});

test.each(ends)(
  "the board leaves no file in the temp folder while it runs, and after it ends with %s",
  async (end) => {
    const temp = scratchFolder("lander-temp-");
    await runBoard(temp, end);
    expect(filesIn(temp)).toEqual([]);
  },
  { timeout: 20_000 },
);

test(
  "20 runs of the board and of the commands leave no file in the temp folder",
  async () => {
    const temp = scratchFolder("lander-temp-");
    const runs = [...ends.map((end) => () => runBoard(temp, end)), ...commands.map((command) => () => runCommand(temp, command))];
    for (let run = 0; run < 20; run++) await runs[run % runs.length]?.();
    expect(filesIn(temp)).toEqual([]);
  },
  { timeout: 120_000 },
);

const flywheel = join(import.meta.dir, "..", "..", "harness", "flywheel", "bin", "flywheel");

/**
 * A fake rex. As in the real Rex, the program of each tab runs until its tab closes, so `rex wait` and `rex events` run until the process
 * that started them stops them. The OSC 7501 root record of each tab is idle. Each tab is in the window `window-12` of the session
 * `session-data`. `rex block focus` writes the block, and the client action `session.select` writes its arguments, to the file `focused`
 * in the folder of the fake.
 */
const rex = `#!/bin/sh
case "$1 $5" in
  "api com.superlogical.terminal.process") echo '{"child":{"pid":1}}' ;;
  "api com.superlogical.terminal.program_status") echo '{"records":[{"state":"idle","updated_at":"2026-12-11T00:00:00Z"}]}' ;;
  "wait "*) while :; do sleep 0.1; done ;;
  "events "*) echo '{"connected":true}'; while :; do sleep 0.1; done ;;
  "block "*) case "$2" in
      focus) echo "$5" >> "$(dirname "$0")/focused" ;;
      inspect) echo '{"session_id":"session-data","block":{"block_id":"'"$5"'","window_id":"window-12"}}' ;;
      close) ;;
      *) exit 1 ;;
    esac ;;
  "do "*) echo "$2 $3 $4" >> "$(dirname "$0")/focused" ;;
  *) exit 1 ;;
esac
`;

type Harness = "flywheel" | "claude" | "openai";
const harnesses: Harness[] = ["flywheel", "claude", "openai"];

/**
 * A home folder with the Repo `data` of the GitHub repositories `github`, and one agent of the harness for #14. Its `bin` folder holds
 * the fake rex and a link to the recorded Flywheel, so the command line of each process of a fake program holds the path of that folder.
 */
function agentHome(harness: Harness, github: string[] = []) {
  const folder = scratchFolder("lander-home-");
  const repo = join(folder, "data");
  mkdirSync(repo);
  writeFileSync(join(repo, ".lander.toml"), "rungs = []\n");
  mkdirSync(join(folder, ".config", "lander"), { recursive: true });
  writeFileSync(join(folder, ".config", "lander", "config.toml"), `[agent]\nharness = "${harness}"\n\n[[repos]]\npath = "${repo}"\ngithub = ${JSON.stringify(github)}\n`);
  const bin = join(folder, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "rex"), rex);
  chmodSync(join(bin, "rex"), 0o755);
  symlinkSync(flywheel, join(bin, "flywheel"));
  mkdirSync(join(folder, ".local", "share", "lander"), { recursive: true });
  const db = openDatabase(userDatabaseFile(folder));
  db.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES (1, 1, 'github', 'acme/data', 'i14', '#14', 'One agent for one Issue', '', 'https://github.com/acme/data/issues/14', 'open');
    INSERT INTO agent (id, repo_id, harness, start, session, block, folder, started_at) VALUES (1, 1, '${harness}', 'manual', 'session-14', 'block-14', '${repo}', 1000);
    INSERT INTO work (agent_id, issue_id) VALUES (1, 1);
  `);
  db.close();
  /** The process ID of each process of a fake program. */
  const processes = () => Bun.spawnSync(["pgrep", "-f", `${bin}/`]).stdout.toString().split("\n").filter((line) => line !== "");
  return {
    folder,
    bin,
    path: `${bin}:${process.env.PATH}`,
    processes,
    /** Waits up to 1 second for each fake program to end, as a process does after a signal, and gives the processes that still run. */
    async left(): Promise<string[]> {
      for (const deadline = Date.now() + 1000; processes().length > 0 && Date.now() < deadline; ) await Bun.sleep(50);
      return processes();
    },
    /** Stops each process of a fake program, so a failed test leaves none. */
    stop: () => Bun.spawnSync(["pkill", "-f", `${bin}/`]),
  };
}

/** Waits up to 5 seconds for the exit of the process after `end`, and gives its exit code and the time to the exit in milliseconds. */
async function exitAfter(process: { exited: Promise<number> }, end: () => void) {
  const ended = Date.now();
  end();
  const code = await Promise.race([process.exited, Bun.sleep(5000).then(() => "runs")]);
  return { code, fast: Date.now() - ended <= 2000 };
}

test.each(harnesses.flatMap((harness) => ends.map((end) => [harness, end] as const)))(
  "a board that watches a %s agent exits with 0 in 2 seconds after %s, and leaves no process",
  async (harness, end) => {
    const world = agentHome(harness);
    await using screen = await openScreen(world.folder, { wrapper: ["env", `PATH=${world.path}`] });
    try {
      // The row of #14 shows the status of its agent.
      await screen.waitFor((lines) => lines[5]?.includes("○ idle") === true);
      expect(world.processes()).not.toEqual([]);
      expect(await exitAfter(screen.board, () => (end === "q" ? screen.press("q") : screen.board.kill(end)))).toEqual({ code: 0, fast: true });
      expect(await world.left()).toEqual([]);
    } finally {
      // A board that still runs would hold the end of the screen.
      screen.board.kill("SIGKILL");
      world.stop();
    }
  },
  { timeout: 30_000 },
);

test.each(harnesses)(
  "telemetry that watches a %s agent exits with 0 in 2 seconds after SIGTERM, and leaves no process",
  async (harness) => {
    const world = agentHome(harness);
    const telemetry = Bun.spawn([lander, "telemetry"], { env: { ...process.env, HOME: world.folder, PATH: world.path }, stdout: "pipe" });
    try {
      await telemetry.stdout.getReader().read();
      // Telemetry starts the watch of the agent after its first line.
      for (const deadline = Date.now() + 10_000; world.processes().length === 0 && Date.now() < deadline; ) await Bun.sleep(50);
      expect(world.processes()).not.toEqual([]);
      expect(await exitAfter(telemetry, () => telemetry.kill("SIGTERM"))).toEqual({ code: 0, fast: true });
      expect(await world.left()).toEqual([]);
    } finally {
      telemetry.kill("SIGKILL");
      world.stop();
    }
  },
  { timeout: 30_000 },
);

test(
  "lander review of a PR whose review agent runs in a Flywheel tab with no session goes to that tab at once",
  async () => {
    const world = agentHome("flywheel", ["acme/data"]);
    const db = openDatabase(userDatabaseFile(world.folder));
    db.exec(`
      INSERT INTO review_candidate (github_repo, number, title, author, url, opened_at, mine, requested, reviewed_at, teams, paths)
        VALUES ('acme/data', 12, 'Export', 'mona', 'https://github.com/acme/data/pull/12', 0, 0, 0, NULL, '[]', '[]');
      INSERT INTO agent (id, repo_id, harness, start, block, folder, started_at) VALUES (2, 1, 'flywheel', 'manual', 'block-12', '${join(world.folder, "data")}', 2000);
      INSERT INTO review_agent (agent_id, github_repo, number, by_hand) VALUES (2, 'acme/data', 12, 1);
    `);
    db.close();
    const review = Bun.spawn([lander, "review", "acme/data#12"], { env: { ...process.env, HOME: world.folder, PATH: world.path }, stdout: "pipe", stderr: "pipe" });
    try {
      expect(await exitAfter(review, () => undefined)).toEqual({ code: 0, fast: true });
      expect(await review.stdout.text()).toBe("acme/data#12 has the review agent 2 already, in the Rex tab block-12.\n");
      expect(readFileSync(join(world.bin, "focused"), "utf8")).toBe("block-12\nsession.select session_id=session-data window_id=window-12\n");
      expect(await world.left()).toEqual([]);
    } finally {
      review.kill("SIGKILL");
      world.stop();
    }
  },
  { timeout: 30_000 },
);
