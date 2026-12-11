import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openUserDatabase } from "../../src/core/database.ts";

const lander = join(import.meta.dir, "..", "..", "dist", "lander");
const usage =
  'Usage: lander mission start <issue>\n       lander mission start --repo <repo> "<text>"\n       lander mission start --project <project>\n       lander mission plan <issue or project>\n';

const each = [
  "Usage: lander",
  "       lander doctor",
  "       lander telemetry",
  "       lander telemetry status",
  "       lander telemetry stop",
  "       lander mission start <issue>",
  '       lander mission start --repo <repo> "<text>"',
  "       lander mission start --project <project>",
  "       lander mission plan <issue or project>",
  "       lander qa report <issue> <rung> pass|fail, with the evidence on stdin",
  "       lander review <PR>",
  "",
].join("\n");

/** Runs the binary with the arguments in a new home folder, and gives the result and whether the binary made its data folder. */
async function bare(...args: string[]) {
  const home = await mkdtemp(join(tmpdir(), "lander-home-"));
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

async function run(...args: string[]) {
  return runIn(await mkdtemp(join(tmpdir(), "lander-home-")), "", ...args);
}

function runIn(home: string, input: string, ...args: string[]) {
  const result = Bun.spawnSync([lander, "mission", ...args], { env: { ...process.env, HOME: home }, stdin: new Blob([input]) });
  return { exitCode: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
}

test.each([
  [],
  ["start"],
  ["stop", "#14"],
  ["start", "#14", "#15"],
  ["start", "--repo", "data"],
  ["start", "--repo", "data", " "],
  ["start", "--project"],
  ["start", "--project", "Billing", "data"],
  ["plan"],
  ["plan", "#14", "#15"],
])(
  "lander mission %p gives the usage and exits with 1",
  async (...args) => {
    expect(await run(...args)).toEqual({ exitCode: 1, stdout: "", stderr: usage });
  },
);

test("lander mission start fails with the reason for an Issue or a Project that is not in the database", async () => {
  expect(await run("start", "#99")).toEqual({ exitCode: 1, stdout: "", stderr: "No Issue has the key or the URL #99.\n" });
  expect(await run("start", "--project", "Billing")).toEqual({ exitCode: 1, stdout: "", stderr: "No Project has the title or the URL Billing.\n" });
});

test("lander mission start --project asks for a yes that states the count of Issues, and a no starts nothing", async () => {
  const home = await mkdtemp(join(tmpdir(), "lander-home-"));
  const repo = join(home, "repos", "data");
  await Bun.write(join(repo, ".lander.toml"), "rungs = []\n");
  await Bun.write(join(home, ".config", "lander", "config.toml"), `[[repos]]\npath = "${repo}"\n`);
  const db = openUserDatabase(home);
  db.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO project (id, tracker, source_id, title, url) VALUES (1, 'github', 'p1', 'Billing', 'https://github.com/orgs/acme/projects/1');
    INSERT INTO issue (id, repo_id, project_id, tracker, source_id, key, title, body, url, state) VALUES
      (21, 1, 1, 'github', 'i21', '#21', 'Invoice table', '', 'u21', 'open'),
      (22, 1, 1, 'github', 'i22', '#22', 'Invoice export', '', 'u22', 'open');
  `);
  expect(runIn(home, "n\n", "start", "--project", "Billing")).toEqual({
    exitCode: 1,
    stdout: "Start one mission for 2 Issues of Billing in data? [y/N] ",
    stderr: "The mission did not start.\n",
  });
  expect(db.query("SELECT count(*) AS n FROM mission").get()).toEqual({ n: 0 });
  db.close();
});

test("lander mission plan fails with the reason for an Issue or a Project that is not in the database", async () => {
  expect(await run("plan", "#99")).toEqual({ exitCode: 1, stdout: "", stderr: "No Issue has the key or the URL #99, and no Project has the URL or the title #99.\n" });
});

const merge = "a".repeat(40);
const qaUsage = "Usage: lander qa report <issue> <rung> pass|fail, with the evidence on stdin\n";

/** A home folder whose database has the mission of #14, and its PR 12, whose merge commit is live on dev and waits for its QA report. */
async function liveOnDev() {
  const home = await mkdtemp(join(tmpdir(), "lander-home-"));
  const db = openUserDatabase(home);
  db.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO rung (id, repo_id, name) VALUES (1, 1, 'dev'), (2, 1, 'prod');
    INSERT INTO issue (id, repo_id, tracker, source_id, key, title, body, url, state) VALUES (1, 1, 'github', 'i14', '#14', 'Export', '', 'https://github.com/acme/data/issues/14', 'open');
    INSERT INTO mission (id, repo_id, harness) VALUES (1, 1, 'flywheel');
    INSERT INTO payload (id, mission_id, issue_id) VALUES (1, 1, 1);
    INSERT INTO pull_request (id, github_repo, number, role, payload_id, opened_at, head_sha, head_committed_at, state, merge_sha) VALUES (1, 'acme/data', 12, 'change', 1, 0, 'h1', 0, 'merged', '${merge}');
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
  expect(db.query("SELECT payload_id, rung_id, commit_sha, result FROM qa_run").all()).toEqual([{ payload_id: 1, rung_id: 1, commit_sha: merge, result: "fail" }]);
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
  expect(review(await mkdtemp(join(tmpdir(), "lander-home-")), ...args)).toEqual({ exitCode: 1, stdout: "", stderr: reviewUsage });
});

test("lander review refuses a text that is not a PR, a number, and a PR of a GitHub repository that no Repo has, and starts nothing", async () => {
  const home = await mkdtemp(join(tmpdir(), "lander-home-"));
  expect(review(home, "the export PR")).toEqual({ exitCode: 1, stdout: "", stderr: "the export PR is not a PR. Give a URL of a PR, owner/name#12, or a number.\n" });
  expect(review(home, "12")).toEqual({ exitCode: 1, stdout: "", stderr: "A number names a PR of the selected line of the board. Give a URL of a PR, or owner/name#12.\n" });
  expect(review(home, "https://github.com/acme/data/pull/12")).toEqual({
    exitCode: 1,
    stdout: "",
    stderr: "No Repo of config.toml has the GitHub repository acme/data. The review mission of a PR runs in the folder of its Repo.\n",
  });
  const db = openUserDatabase(home);
  expect(db.query("SELECT count(*) AS n FROM mission").get()).toEqual({ n: 0 });
  db.close();
});
