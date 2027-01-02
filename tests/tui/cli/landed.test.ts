import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { openUserDatabase } from "../../../src/core/database.ts";
import { scratchFolder } from "../../scratch.ts";
import { configureRepos } from "../screen.ts";

const lander = join(import.meta.dir, "..", "..", "..", "dist", "lander");
const usage = `Usage: lander landed --from <YYYY-MM-DD> --to <YYYY-MM-DD> [--json]
         Each done Issue and request from the start of --from up to the start of --to, in UTC, newest first, with its merge commit and the CI and QA of that commit. --json prints one JSON array.
`;
const [merge14, merge20] = ["a".repeat(40), "b".repeat(40)];

/**
 * A home folder whose config.toml names the Repos data and web. #14 of data landed with PR 12: its merge commit passed QA on dev on
 * 2026-12-24 at 17:10 and on prod at 18:03 UTC, the QA check of prod passed at 18:04, and a check of the merge commit failed. The request of web merged with PR 20, which
 * telemetry saw on 2026-12-23 at 09:30 UTC, and only its head commit has CI. No telemetry runs.
 */
async function landedHome() {
  const home = scratchFolder("lander-home-");
  await configureRepos(home, { data: "rungs = []\n", web: "rungs = []\n" });
  const db = openUserDatabase(home);
  db.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data'), (2, 'web');
    INSERT INTO rung (id, repo_id, name) VALUES (1, 1, 'dev'), (2, 1, 'prod');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES (1, 1, 'github', 'acme/data', 'i14', '#14', 'Export', '', 'https://github.com/acme/data/issues/14', 'closed');
    INSERT INTO agent (id, repo_id, harness) VALUES (1, 1, 'flywheel'), (2, 2, 'flywheel');
    INSERT INTO work (id, agent_id, issue_id, request) VALUES (1, 1, 1, NULL), (2, 2, NULL, 'Fix the typo');
    INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state, merge_sha, push_runs_read) VALUES
      (1, 'acme/data', 12, 'change', 1, 0, 'h12', 0, 'merged', '${merge14}', 1),
      (2, 'acme/web', 20, 'change', 2, 0, 'h20', 0, 'merged', '${merge20}', 1);
    INSERT INTO deployment (rung_id, commit_sha) VALUES (1, '${merge14}'), (2, '${merge14}');
    INSERT INTO qa_run (id, work_id, rung_id, commit_sha, result, qa_check, reported_at) VALUES
      (1, 1, 1, '${merge14}', 'pass', NULL, ${Date.parse("2026-12-24T17:10:00Z")}),
      (2, 1, 2, '${merge14}', 'pass', 'scripts/smoke.sh', ${Date.parse("2026-12-24T18:03:00Z")});
    INSERT INTO qa_check_run (qa_run_id, exit_code, failure, ran_at) VALUES (2, 0, NULL, ${Date.parse("2026-12-24T18:04:00Z")});
    INSERT INTO evidence (qa_run_id, command, output) VALUES (1, 'bun test', '12 pass'), (2, 'curl -fsS https://example.com/health', 'ok');
    INSERT INTO check_run (pull_request_id, commit_sha, name, state) VALUES (1, '${merge14}', 'test', 'failed'), (2, 'h20', 'test', 'passed');
    INSERT INTO workflow_run (source_id, github_repo, workflow, branch, commit_sha, state) VALUES ('w1', 'acme/data', '.github/workflows/ci.yml', 'main', '${merge14}', 'passed');
    INSERT INTO signal (origin, source_id, step, observed_at, pull_request_id, issue_id, fact, url) VALUES
      ('GitHub', 'pull_request:acme/data#12:merged:${merge14}', 'merged', ${Date.parse("2026-12-24T12:00:00Z")}, 1, NULL, 'PR 12 merged', 'https://github.com/acme/data/pull/12'),
      ('GitHub', 'pull_request:acme/web#20:merged:${merge20}', 'merged', ${Date.parse("2026-12-23T09:30:00Z")}, 2, NULL, 'PR 20 merged', 'https://github.com/acme/web/pull/20');
  `);
  db.close();
  return home;
}

/** Runs `lander landed` west of UTC, where local midnight is 08:00 UTC, so that a range of local days gives other records than a range of UTC days. */
function landed(home: string, ...args: string[]) {
  const result = Bun.spawnSync([lander, "landed", ...args], { env: { ...process.env, HOME: home, TZ: "America/Los_Angeles" } });
  return { exitCode: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
}

test.each<string[]>([
  [],
  ["--from", "2026-12-01"],
  ["--to", "2026-12-25"],
  ["--from", "2026-12-01", "--to"],
  ["--from", "2026-12-1", "--to", "2026-12-25"],
  ["--from", "2026-02-30", "--to", "2026-12-25"],
  ["--from", "2026-12-25", "--to", "2026-12-01"],
  ["--from", "2026-12-01", "--to", "2026-12-25", "--json", "--json"],
  ["--from", "2026-12-01", "--from", "2026-12-02", "--to", "2026-12-25"],
  ["--from", "2026-12-01", "--to", "2026-12-25", "--all"],
])("lander landed %p gives the usage on stderr and exits with 1", async (...args) => {
  expect(landed(await landedHome(), ...args)).toEqual({ exitCode: 1, stdout: "", stderr: usage });
});

test("lander landed of an empty range prints [] with --json, and says so as text", async () => {
  const home = await landedHome();
  expect(landed(home, "--json", "--from", "2026-12-25", "--to", "2026-12-25")).toEqual({ exitCode: 0, stdout: "[]\n", stderr: "" });
  expect(landed(home, "--from", "2026-12-01", "--to", "2026-12-23")).toEqual({ exitCode: 0, stdout: "No Issue or request is done from 2026-12-01 up to 2026-12-23.\n", stderr: "" });
});

test("the range of lander landed starts at UTC midnight of --from, and ends before UTC midnight of --to", async () => {
  const home = await landedHome();
  const db = openUserDatabase(home);
  db.run("UPDATE signal SET observed_at = ? WHERE pull_request_id = 2", [Date.parse("2026-12-23T00:00:00Z")]);
  db.run("UPDATE qa_run SET reported_at = ? WHERE id = 2", [Date.parse("2026-12-25T00:00:00Z")]);
  db.close();
  const times = (from: string, to: string) => (JSON.parse(landed(home, "--from", from, "--to", to, "--json").stdout) as { time: { at: string } }[]).map(({ time }) => time.at);
  expect(times("2026-12-23", "2026-12-25")).toEqual(["2026-12-23T00:00:00.000Z"]);
  expect(times("2026-12-25", "2026-12-26")).toEqual(["2026-12-25T00:00:00.000Z"]);
});

test("lander landed prints each done Issue and request newest first, with its merge commit and the CI and QA of that commit, and starts no telemetry", async () => {
  const home = await landedHome();
  const text = [
    "2026-12-24 18:03 UTC  data  #14 Export  landed · QA passed on prod",
    "  PR acme/data#12  https://github.com/acme/data/pull/12",
    `  merge commit ${merge14}`,
    "  time: the QA report on prod",
    "  CI of the merge commit: check `test` failed, workflow `.github/workflows/ci.yml` passed",
    "  dev: live, QA pass at 2026-12-24 17:10 UTC",
    "    $ bun test",
    "  prod: live, QA pass at 2026-12-24 18:03 UTC",
    "    $ curl -fsS https://example.com/health",
    "    QA check `scripts/smoke.sh` passed on prod at 2026-12-24 18:04 UTC",
    "",
    "2026-12-23 09:30 UTC  web  Fix the typo  no QA rungs · merged, and the Repo has no QA rungs",
    "  PR acme/web#20  https://github.com/acme/web/pull/20",
    `  merge commit ${merge20}`,
    "  time: telemetry saw the merge",
    "  CI of the merge commit: none observed",
    "  QA: none, because the Repo has no QA rungs",
    "",
  ].join("\n");
  expect(landed(home, "--from", "2026-12-23", "--to", "2026-12-25")).toEqual({ exitCode: 0, stdout: text, stderr: "" });

  const json = landed(home, "--to", "2026-12-25", "--json", "--from", "2026-12-23");
  expect({ exitCode: json.exitCode, stderr: json.stderr }).toEqual({ exitCode: 0, stderr: "" });
  expect(JSON.parse(json.stdout)).toEqual([
    {
      issue: { key: "#14", title: "Export", url: "https://github.com/acme/data/issues/14" },
      request: null,
      repo: "data",
      stage: "landed",
      time: { kind: "qa-report", rung: "prod", at: "2026-12-24T18:03:00.000Z" },
      pull_request: { github_repo: "acme/data", number: 12, url: "https://github.com/acme/data/pull/12" },
      merge_sha: merge14,
      ci: { checks: [{ name: "test", state: "failed" }], workflows: [{ workflow: ".github/workflows/ci.yml", state: "passed" }] },
      rungs: [
        { name: "dev", live: true, qa: { result: "pass", reported_at: "2026-12-24T17:10:00.000Z", evidence: [{ command: "bun test", output: "12 pass" }], check: null } },
        { name: "prod", live: true, qa: { result: "pass", reported_at: "2026-12-24T18:03:00.000Z", evidence: [{ command: "curl -fsS https://example.com/health", output: "ok" }],
            check: { command: "scripts/smoke.sh", exit_code: 0, failure: null, ran_at: "2026-12-24T18:04:00.000Z" },
          },
        },
      ],
    },
    {
      issue: null,
      request: "Fix the typo",
      repo: "web",
      stage: "no-qa-rungs",
      time: { kind: "merge-observed", at: "2026-12-23T09:30:00.000Z" },
      pull_request: { github_repo: "acme/web", number: 20, url: "https://github.com/acme/web/pull/20" },
      merge_sha: merge20,
      ci: { checks: [], workflows: [] },
      rungs: [],
    },
  ]);
  // A start of telemetry makes its socket and its log next to the database.
  expect(readdirSync(join(home, ".local", "share", "lander")).filter((file) => file.startsWith("telemetry"))).toEqual([]);
});
