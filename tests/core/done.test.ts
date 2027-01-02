import { expect, test } from "bun:test";
import { openDatabase } from "../../src/core/database.ts";
import { type DoneRecord, readDone } from "../../src/core/done.ts";

const [m12, m13, m20, m30, m50] = ["12".repeat(20), "13".repeat(20), "20".repeat(20), "30".repeat(20), "50".repeat(20)] as const;
const repos = [{ name: "data" }, { name: "web" }];

/**
 * The Repo data has the rungs dev and prod, and the Repo web has none. #14 failed QA on dev with its change PR 12, and its fix PR 13 landed:
 * telemetry saw its merge at 500, QA passed on dev at 1_000 and on prod at 3_000, and the QA check of prod passed at 3_100. A check of its merge commit failed. The request of web
 * merged with PR 20, which telemetry saw at 2_000, and only its head commit has CI. #15 waits for its QA report on dev. The Repo old left the
 * config, and its request merged at 2_500.
 */
function seeded() {
  const db = openDatabase(":memory:");
  db.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data'), (2, 'web'), (3, 'old');
    INSERT INTO rung (id, repo_id, name) VALUES (1, 1, 'prod'), (2, 1, 'dev');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES
      (1, 1, 'github', 'acme/data', 'i14', '#14', 'Export', '', 'https://github.com/acme/data/issues/14', 'closed'),
      (2, 1, 'github', 'acme/data', 'i15', '#15', 'Import', '', 'https://github.com/acme/data/issues/15', 'open');
    INSERT INTO agent (id, repo_id, harness) VALUES (1, 1, 'fake'), (2, 2, 'fake'), (3, 3, 'fake');
    INSERT INTO work (id, agent_id, issue_id, request) VALUES (1, 1, 1, NULL), (2, 2, NULL, 'Fix the typo'), (3, 1, 2, NULL), (4, 3, NULL, 'Old work');
    INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state, merge_sha, push_runs_read) VALUES
      (1, 'acme/data', 12, 'change', 1, 10, 'h12', 10, 'merged', '${m12}', 1),
      (2, 'acme/data', 13, 'fix', 1, 20, 'h13', 20, 'merged', '${m13}', 1),
      (3, 'acme/web', 20, 'change', 2, 10, 'h20', 10, 'merged', '${m20}', 1),
      (4, 'acme/data', 30, 'change', 3, 10, 'h30', 10, 'merged', '${m30}', 1),
      (5, 'acme/old', 50, 'change', 4, 10, 'h50', 10, 'merged', '${m50}', 1);
    INSERT INTO deployment (rung_id, commit_sha) VALUES (2, '${m12}'), (2, '${m13}'), (1, '${m13}'), (2, '${m30}');
    INSERT INTO qa_run (id, work_id, rung_id, commit_sha, result, qa_check, reported_at) VALUES
      (1, 1, 2, '${m12}', 'fail', NULL, 100),
      (2, 1, 2, '${m13}', 'pass', NULL, 1000),
      (3, 1, 1, '${m13}', 'pass', 'scripts/smoke.sh', 3000),
      (4, 3, 1, '${m13}', 'fail', NULL, 3500);
    INSERT INTO qa_check_run (qa_run_id, exit_code, failure, ran_at) VALUES (3, 0, NULL, 3100);
    INSERT INTO evidence (qa_run_id, command, output) VALUES
      (1, 'bun test', '1 fail'),
      (2, 'bun test', '12 pass'),
      (3, 'curl -fsS https://example.com/health', 'ok'),
      (3, 'bun run smoke', '3 pass'),
      (4, 'bun run other', 'fail');
    INSERT INTO check_run (pull_request_id, commit_sha, name, state) VALUES
      (2, 'h13', 'test', 'passed'), (2, '${m13}', 'test', 'failed'), (2, '${m13}', 'lint', 'passed'), (1, '${m12}', 'test', 'passed'), (3, 'h20', 'test', 'passed');
    INSERT INTO workflow_run (source_id, github_repo, workflow, branch, commit_sha, state) VALUES
      ('w1', 'acme/data', '.github/workflows/ci.yml', 'main', '${m13}', 'passed'),
      ('w2', 'acme/data', '.github/workflows/ci.yml', 'fix', 'h13', 'failed'),
      ('w3', 'acme/web', '.github/workflows/ci.yml', 'typo', 'h20', 'passed');
    INSERT INTO signal (source_id, step, observed_at, pull_request_id, origin, action, fact, url) VALUES
      ('pull_request:acme/data#13:merged:${m13}', 'merged', 500, 2, 'GitHub', NULL, 'PR 13 merged', 'https://github.com/acme/data/pull/13'),
      ('pull_request:acme/web#20:merged:${m20}', 'merged', 2000, 3, 'GitHub', NULL, 'PR 20 merged', 'https://github.com/acme/web/pull/20'),
      ('pull_request:acme/old#50:merged:${m50}', 'merged', 2500, 5, 'GitHub', NULL, 'PR 50 merged', 'https://github.com/acme/old/pull/50');
  `);
  return db;
}

const landed: DoneRecord = {
  issue: { key: "#14", title: "Export", url: "https://github.com/acme/data/issues/14" },
  request: null,
  repo: "data",
  stage: { kind: "landed", reason: "QA passed on prod" },
  time: { kind: "qa-report", rung: "prod", at: 3000 },
  pull_request: { github_repo: "acme/data", number: 13, url: "https://github.com/acme/data/pull/13" },
  merge_sha: m13,
  ci: {
    checks: [
      { name: "lint", state: "passed" },
      { name: "test", state: "failed" },
    ],
    workflows: [{ workflow: ".github/workflows/ci.yml", state: "passed" }],
  },
  rungs: [
    { name: "dev", live: true, qa: { result: "pass", reported_at: 1000, evidence: [{ command: "bun test", output: "12 pass" }], check: null } },
    {
      name: "prod",
      live: true,
      qa: {
        result: "pass",
        reported_at: 3000,
        evidence: [
          { command: "curl -fsS https://example.com/health", output: "ok" },
          { command: "bun run smoke", output: "3 pass" },
        ],
        check: { command: "scripts/smoke.sh", exit_code: 0, failure: null, ran_at: 3100 },
      },
    },
  ],
};

const noQaRungs: DoneRecord = {
  issue: null,
  request: "Fix the typo",
  repo: "web",
  stage: { kind: "no-qa-rungs", reason: "merged, and the Repo has no QA rungs" },
  time: { kind: "merge-observed", at: 2000 },
  pull_request: { github_repo: "acme/web", number: 20, url: "https://github.com/acme/web/pull/20" },
  merge_sha: m20,
  ci: { checks: [], workflows: [] },
  rungs: [],
};

test("each done Issue and request of the Repos of the config comes once, newest first, with the facts of the merge commit of its newest PR only", () => {
  expect(readDone(seeded(), repos, { from: 0, to: 10_000 })).toEqual([landed, noQaRungs]);
});

test("the range holds the time at its start and not the time at its end", () => {
  const db = seeded();
  expect(readDone(db, repos, { from: 2000, to: 3000 })).toEqual([noQaRungs]);
  expect(readDone(db, repos, { from: 2001, to: 3000 })).toEqual([]);
  expect(readDone(db, repos, { from: 3000, to: 3001 })).toEqual([landed]);
  // The merge of PR 13 and the QA report on dev are before the range, and only the QA report on prod gives the time of #14.
  expect(readDone(db, repos, { from: 0, to: 2000 })).toEqual([]);
});

test("a done Issue comes under the Repo of the Issue, as the board shows it, and a request under the Repo of its agent", () => {
  const db = seeded();
  // A source of the Tracker moved to the Repo web, and the agent of #14 stays in the Repo data, whose rungs its climb keeps.
  db.run("UPDATE issue SET repo_id = 2 WHERE id = 1");
  expect(readDone(db, [{ name: "web" }], { from: 0, to: 10_000 })).toEqual([{ ...landed, repo: "web" }, noQaRungs]);
  expect(readDone(db, [{ name: "data" }], { from: 0, to: 10_000 })).toEqual([]);
});

test("an Issue whose merge commit waits for QA is not done", () => {
  const db = seeded();
  db.run("DELETE FROM evidence WHERE qa_run_id = 3");
  db.run("DELETE FROM qa_check_run WHERE qa_run_id = 3");
  db.run("DELETE FROM qa_run WHERE id = 3");
  expect(readDone(db, repos, { from: 0, to: 10_000 })).toEqual([noQaRungs]);
});

test("an Issue whose QA check has not run, or failed, is not done, and the time of a landed Issue is its QA report, not the run of its QA check", () => {
  const db = seeded();
  expect(readDone(db, repos, { from: 3000, to: 3001 })).toEqual([landed]);
  db.run("UPDATE qa_check_run SET exit_code = 1 WHERE qa_run_id = 3");
  expect(readDone(db, repos, { from: 0, to: 10_000 })).toEqual([noQaRungs]);
  db.run("DELETE FROM qa_check_run WHERE qa_run_id = 3");
  expect(readDone(db, repos, { from: 0, to: 10_000 })).toEqual([noQaRungs]);
});
