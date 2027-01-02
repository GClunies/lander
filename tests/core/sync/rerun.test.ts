import { expect, test } from "bun:test";
import { join } from "node:path";
import { checkConfig } from "../../../src/core/config/load.ts";
import { openDatabase } from "../../../src/core/database.ts";
import { addReruns, readReruns } from "../../../src/core/sync/rerun.ts";
import { readIssueDetail } from "../../../src/core/work.ts";
import { scratchFolder } from "../../scratch.ts";

function merged() {
  const db = openDatabase(":memory:");
  db.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state)
      VALUES (1, 1, 'github', 'acme/data', 'i14', '#14', 'Export', '', 'u', 'closed');
    INSERT INTO agent (id, repo_id, harness) VALUES (1, 1, 'fake');
    INSERT INTO work (id, agent_id, issue_id) VALUES (1, 1, 1);
    INSERT INTO pull_request (github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state, merge_sha, push_runs_read)
      VALUES ('acme/data', 12, 'change', 1, 1, 'h', 1, 'merged', 'm', 1);
    INSERT INTO signal (source_id, step, observed_at, pull_request_id, origin, fact, url)
      VALUES ('pull_request:acme/data#12:merged:m', 'merged', 1, 1, 'GitHub', 'PR 12 merged', 'u');
    INSERT INTO workflow_run (id, source_id, github_repo, workflow, event, branch, commit_sha, state) VALUES
      (5, '70', 'acme/data', 'test.yml', 'push', 'main', 'm', 'failed'),
      (6, '71', 'acme/data', 'ship.yml', 'push', 'main', 'm', 'failed'),
      (7, '72', 'acme/data', 'test.yml', 'push', 'fix', 'h', 'failed'),
      (8, '73', 'acme/data', 'test.yml', 'schedule', 'main', 'm', 'failed');
  `);
  return db;
}

const end = "INSERT INTO agent_end (agent_id, ended_at, reason, report) VALUES (1, 2, 'done', 'Done')";
const target = { id: 5, attempt: 1 };

test("a re-run needs an ended agent and a failed push run on the newest merge at the attempt the user saw", () => {
  const db = merged();
  const add = () => addReruns(db, 1, [target], 3);
  const absent = "This Issue has no failed post-merge run to re-run.";
  expect(() => addReruns(db, 2, [target], 3)).toThrow(absent);
  expect(add).toThrow("An agent runs on this Issue, so the failure belongs to it.");
  db.run(end);
  expect(() => addReruns(db, 1, [], 3)).toThrow(absent);
  db.run("UPDATE workflow_run SET state = 'passed' WHERE id = 6");
  for (const other of [{ id: 6, attempt: 1 }, { id: 7, attempt: 1 }, { id: 8, attempt: 1 }, { id: 5, attempt: 2 }]) {
    expect(() => addReruns(db, 1, [target, other], 3)).toThrow("The workflow run is no longer failed at that attempt.");
  }
  db.run("INSERT INTO pull_request (github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state) VALUES ('acme/data', 13, 'fix', 1, 1, 'h2', 1, 'open')");
  expect(add).toThrow(absent);
  expect(readReruns(db, "pending")).toEqual([]);
});

test("re-runs queue together once and read back in ID order with the attempt that the user confirmed", () => {
  const db = merged();
  db.run(end);
  const duplicate = "A re-run of this workflow run is already pending.";
  expect(() => addReruns(db, 1, [target, target], 3)).toThrow(duplicate);
  expect(addReruns(db, 1, [target, { id: 6, attempt: 1 }], 3)).toEqual([1, 2]);
  expect(() => addReruns(db, 1, [target], 4)).toThrow(duplicate);
  db.run("UPDATE workflow_run SET attempt = 2 WHERE id = 5");
  db.run("UPDATE workflow_rerun SET sent_at = 4, accepted_at = 5, settled_at = 6, outcome = 'done' WHERE id = 1");
  const second = { id: 2, workflow_run_id: 6, source_id: "71", github_repo: "acme/data", workflow: "ship.yml", branch: "main", commit_sha: "m", attempt: 1, made_at: 3, sent_at: null, accepted_at: null, settled_at: null, outcome: null, reason: null };
  expect(readReruns(db, "pending")).toEqual([second]);
  expect(readReruns(db, { ids: [] })).toEqual([]);
  expect(readReruns(db, { ids: [2] })).toEqual([second]);
  expect(readReruns(db, { ids: [2, 1] })).toEqual([
    { ...second, id: 1, workflow_run_id: 5, source_id: "70", workflow: "test.yml", sent_at: 4, accepted_at: 5, settled_at: 6, outcome: "done" },
    second,
  ]);
});

test("the Issue lists each push run of its merge with the latest re-run of the same attempt", async () => {
  const db = merged();
  db.run(end);
  const root = scratchFolder("lander-rerun-");
  await Bun.write(join(root, "data", ".lander.toml"), "rungs = []\n");
  const config = await checkConfig(join(root, "config.toml"), `[[repos]]\npath = "${join(root, "data")}"\ngithub = ["acme/data"]\n`);
  const read = () => readIssueDetail(db, config, 1).newest?.merge_runs;
  expect(read()).toEqual([
    { kind: "workflow", id: 6, source_id: "71", github_repo: "acme/data", name: "ship.yml", state: "failed", attempt: 1, url: "https://github.com/acme/data/actions/runs/71", rerun: null },
    { kind: "workflow", id: 5, source_id: "70", github_repo: "acme/data", name: "test.yml", state: "failed", attempt: 1, url: "https://github.com/acme/data/actions/runs/70", rerun: null },
  ]);
  addReruns(db, 1, [target], 3);
  expect(read()?.[1]?.rerun).toEqual({ id: 1, outcome: null, reason: null });
  db.run("UPDATE workflow_rerun SET outcome = 'failed', settled_at = 4, reason = 'refused'");
  expect(read()?.[1]?.rerun).toEqual({ id: 1, outcome: "failed", reason: "refused" });
  addReruns(db, 1, [target], 5);
  db.run("UPDATE workflow_rerun SET outcome = 'skipped', settled_at = 6, reason = 'running' WHERE id = 2");
  expect(read()?.[1]?.rerun).toEqual({ id: 2, outcome: "skipped", reason: "running" });
  db.run("UPDATE workflow_run SET attempt = 2, url = 'run-link' WHERE id = 5");
  expect(read()?.[1]).toMatchObject({ attempt: 2, url: "run-link", rerun: null });
  addReruns(db, 1, [{ id: 5, attempt: 2 }], 7);
  db.run("UPDATE workflow_run SET attempt = 3 WHERE id = 5");
  expect(read()?.[1]).toMatchObject({ attempt: 3, rerun: { id: 3, outcome: null } });
  db.run("UPDATE workflow_rerun SET outcome = 'done', settled_at = 8 WHERE id = 3");
  expect(read()?.[1]?.rerun).toBeNull();
  db.run("UPDATE pull_request SET push_runs_read = NULL");
  expect(read()).toEqual([]);
});
