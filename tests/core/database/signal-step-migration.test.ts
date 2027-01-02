import { expect, test } from "bun:test";
import { join } from "node:path";
import { connectDatabase, openDatabase } from "../../../src/core/database.ts";
import schema from "../../../src/core/schema.sql" with { type: "text" };
import { scratchFolder } from "../../scratch.ts";

// Migration 38, which gives each signal the step of the Lifecycle that it stands under.

/**
 * Each old signal: its source ID, its PR, its link, and the step that the migration gives it. PR 12 has the head commit h1 and merged as m1,
 * with the workflow run 100 on h1, and 200 and 20 on m1. PR 13 merged as its head commit h3, with the run 300. PR 14 is a promotion PR with the
 * head commit m1.
 */
const signals: readonly [source: string, pullRequest: number | null, path: string, step: string][] = [
  ["issue:github:i14:7", null, "issues/14", "opened"],
  ["parent:github:i14:i9:added:7", null, "issues/14", "opened"],
  ["project:github:p1:7", null, "projects/1", "opened"],
  ["blocked_by:github:i14:i9:added:7", null, "issues/14", "ready"],
  ["ready:1:12", null, "issues/14", "ready"],
  ["pull_request:acme/data#12:open:h1", 1, "pull/12", "pr"],
  ["pull_request:acme/data#12:closed:h1", 1, "pull/12", "pr"],
  ["base:acme/data#12:conflict:h1", 1, "pull/12", "pr"],
  ["comment:c1:7", 1, "pull/12", "review"],
  ["thread:t1:open:1", 1, "pull/12", "review"],
  ["review:r1:approved", 1, "pull/12", "review"],
  ["mergeable:acme/data#12:h1", 1, "pull/12", "merged"],
  ["pull_request:acme/data#12:merged:m1", 1, "pull/12", "merged"],
  // Telemetry saw this check of the head commit after the merge.
  ["check_run:acme/data#12:1:passed", 1, "actions/runs/100/job/1", "ci"],
  ["check_run:acme/data#12:2:passed", 1, "actions/runs/200/job/2", "qa"],
  // The link of a check of another app names no workflow run.
  ["check_run:acme/data#12:3:passed", 1, "runs/3", "ci"],
  ["workflow_run:100:1:passed", 1, "actions/runs/100", "ci"],
  ["workflow_run:200:1:passed", 1, "actions/runs/200", "qa"],
  // The run 2001 is a run of another GitHub repository, and its ID starts with the IDs of two runs on m1.
  ["workflow_run:2001:1:passed", 1, "actions/runs/2001", "ci"],
  ["check_run:acme/data#12:4:passed", 1, "actions/runs/2001/job/4", "ci"],
  ["check_run:acme/data#13:5:passed", 2, "actions/runs/300/job/5", "ci"],
  ["workflow_run:300:1:passed", 2, "actions/runs/300", "ci"],
  ["pull_request:acme/data#14:merged:m4", 3, "pull/14", "qa"],
  ["check_run:acme/data#14:6:passed", 3, "actions/runs/200/job/6", "qa"],
  ["mergeable:acme/data#14:m1", 3, "pull/14", "qa"],
  ["promotion_work:3:1", 3, "pull/14", "qa"],
  ["promote:1:m1", 1, "pull/12", "qa"],
  ["deployment:1:m1", 1, "pull/12", "qa"],
  ["deployment_status:d1", 1, "pull/12", "qa"],
  ["wait:1:m1:1", 1, "pull/12", "qa"],
  ["qa_check:1", 1, "pull/12", "qa"],
  ["status:github:i14:1:m1", null, "issues/14", "qa"],
  ["done:1:m1", 1, "pull/12", "done"],
  ["closed:github:i14", null, "issues/14", "done"],
  ["landed_status:github:i14", null, "issues/14", "done"],
];

test("a database of version 37 keeps each signal with its ID, its rung, and its deliveries, each signal gets the step that its source ID and the stored workflow runs give, and a new signal needs a known step", () => {
  const path = join(scratchFolder("lander-db-"), "lander.db");
  const first = connectDatabase(path);
  first.exec("PRAGMA foreign_keys = ON");
  first.exec(schema.slice(0, schema.indexOf("PRAGMA user_version = 37;\n") + "PRAGMA user_version = 37;\n".length));
  first.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO rung (id, repo_id, name) VALUES (1, 1, 'prod');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES (1, 1, 'github', 'acme/data', 'i14', '#14', 'Export', '', 'https://github.com/acme/data/issues/14', 'open');
    INSERT INTO agent (id, repo_id, harness) VALUES (1, 1, 'fake');
    INSERT INTO work (id, agent_id, issue_id) VALUES (1, 1, 1);
    INSERT INTO pull_request (id, github_repo, number, role, work_id, rung_id, opened_at, head_sha, head_committed_at, state, merge_sha) VALUES
      (1, 'acme/data', 12, 'change', 1, NULL, 1, 'h1', 1, 'merged', 'm1'),
      (2, 'acme/data', 13, 'fix', 1, NULL, 2, 'h3', 2, 'merged', 'h3'),
      (3, 'acme/data', 14, 'promotion', NULL, 1, 3, 'm1', 3, 'merged', 'm4');
    INSERT INTO workflow_run (source_id, github_repo, workflow, branch, commit_sha, state) VALUES
      ('100', 'acme/data', 'ci.yml', 'lander/14', 'h1', 'passed'),
      ('200', 'acme/data', 'ci.yml', 'main', 'm1', 'passed'),
      ('20', 'acme/data', 'release.yml', 'main', 'm1', 'passed'),
      ('300', 'acme/data', 'ci.yml', 'main', 'h3', 'passed'),
      ('2001', 'acme/web', 'ci.yml', 'main', 'm1', 'passed');
  `);
  // Each fact names the merge commit and QA, so a step that comes from the text is wrong.
  const insert = first.query<never, [number, string, number, number | null, number | null, string, string, number | null]>(
    "INSERT INTO signal (id, source_id, observed_at, pull_request_id, issue_id, fact, url, wait_rung_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  );
  for (const [at, [source, pullRequest, link]] of signals.entries()) {
    insert.run(at * 2 + 5, source, at, pullRequest, pullRequest === null ? 1 : null, "QA passed on the merge commit m1 of PR 12, which is done and approved", `https://github.com/acme/data/${link}`, source.startsWith("wait:") ? 1 : null);
  }
  first.exec("INSERT INTO delivery (signal_id, agent_id, finished) SELECT id, 1, id % 4 = 1 FROM signal");
  const old = { signals: first.query("SELECT id, observed_at, pull_request_id, issue_id, fact, url, wait_rung_id FROM signal ORDER BY id").all(), deliveries: first.query("SELECT * FROM delivery ORDER BY signal_id").all() };
  first.close();

  const db = openDatabase(path);
  expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 41 });
  const steps = db.query<{ source_id: string; step: string }, []>("SELECT source_id, step FROM signal ORDER BY id").all();
  expect(steps).toEqual(signals.map(([source, pr, , step]) => ({ source_id: source.startsWith("workflow_run:") || source.startsWith("deployment_status:") ? `${source}:${pr}` : source, step })));
  expect(db.query("SELECT id, observed_at, pull_request_id, issue_id, fact, url, wait_rung_id FROM signal ORDER BY id").all()).toEqual(old.signals);
  expect(db.query("SELECT * FROM delivery ORDER BY signal_id").all()).toEqual(old.deliveries);
  expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);

  expect(() => db.run("INSERT INTO signal (source_id, observed_at, origin, fact, url) VALUES ('s1', 1, 'GitHub', 'f', 'u')")).toThrow(expect.objectContaining({ code: "SQLITE_CONSTRAINT_NOTNULL" }));
  expect(() => db.run("INSERT INTO signal (source_id, observed_at, origin, fact, url, step) VALUES ('s1', 1, 'GitHub', 'f', 'u', 'agent')")).toThrow(expect.objectContaining({ code: "SQLITE_CONSTRAINT_CHECK" }));
  expect(() => db.run("INSERT INTO signal (source_id, observed_at, origin, fact, url, step) VALUES ('issue:github:i14:7', 1, 'GitHub', 'f', 'u', 'opened')")).toThrow(expect.objectContaining({ code: "SQLITE_CONSTRAINT_UNIQUE" }));
  db.close();
});
