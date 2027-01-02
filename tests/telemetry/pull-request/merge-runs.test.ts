import type { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { readWorkRows } from "../../../src/core/rows.ts";
import { stage, type Stage } from "../../../src/core/stage.ts";
import type { GitHub } from "../../../src/telemetry/github.ts";
import { pollPullRequests } from "../../../src/telemetry/pull-request/pull-request.ts";
import { afterMerge, mergedPull, type MergeRun, seed } from "../fake-github.ts";

const totalChanges = (db: Database) => db.query<{ n: number }, []>("SELECT total_changes() AS n").get()?.n;
const second = 1_000;
const started = (id: number, file: string, progress: MergeRun["progress"], more: Partial<MergeRun> = {}): MergeRun => ({ id, file, event: "push", progress, ...more });
const done: Stage = { kind: "no-qa-rungs", reason: "merged, and the Repo has no QA rungs" };
const unread: Stage = { kind: "merge-ci", failed: false, reason: "waiting for the workflow runs that the merge starts" };
/** PR 12 of acme/data after its merge, with a poll the seconds after the merge that gives the stage and the facts that the poll added. */
const merged = (runs: MergeRun[]) => {
  const world: Parameters<typeof afterMerge>[0] = { runs };
  const db = seed("acme/data", 12);
  const github = afterMerge(world);
  const poll = async (seconds: number) => {
    const last = db.query<{ id: number | null }, []>("SELECT max(id) AS id FROM signal").get()?.id ?? 0;
    await github.poll(db, mergedPull.merged_at + seconds * second);
    return { stage: stage(readWorkRows(db, 1)), facts: db.query<{ fact: string }, [number]>("SELECT fact FROM signal WHERE id > ? ORDER BY id").all(last).map(({ fact }) => fact) };
  };
  return { world, db, github, poll };
};

test("a merge that started no push run is done after the first poll that reads its runs 60 seconds or more after the merge, and not before, and failed runs of other events change no stage", async () => {
  const other = ["schedule", "workflow_run", "issue_comment"].map((event, at) => started(at + 1, `${event}.yml`, "failure", { event }));
  const { db, poll } = merged(other);
  expect(await poll(59)).toEqual({
    stage: unread,
    facts: ["PR 12 merged as bbbbbbb", ...["issue_comment", "workflow_run", "schedule"].map((event) => `workflow \`.github/workflows/${event}.yml\` failed on \`main\` at bbbbbbb`)],
  });
  expect(await poll(60)).toEqual({ stage: done, facts: [] });
  const changes = totalChanges(db);
  expect(await poll(90)).toEqual({ stage: done, facts: [] });
  expect(totalChanges(db)).toBe(changes);
});

test("a read of the push runs that starts before 60 seconds and ends after them keeps the wait", async () => {
  const db = seed("acme/data", 12);
  const { github, failed } = afterMerge({ runs: [] });
  let now = mergedPull.merged_at + 59 * second;
  const slow: GitHub = {
    ...github,
    get(path, shape) {
      if (path.includes("&event=push&")) now += 2 * second;
      return github.get(path, shape);
    },
  };
  await pollPullRequests(db, slow, failed, () => now);
  expect(now).toBe(mergedPull.merged_at + 61 * second);
  expect(stage(readWorkRows(db, 1))).toEqual(unread);
});

test("a read of the push runs that fails keeps the wait, with a warning, and the next read ends it", async () => {
  const { world, github, poll } = merged([]);
  world.refusesPushRuns = true;
  expect((await poll(120)).stage).toEqual(unread);
  expect(github.warnings).toHaveLength(1);
  world.refusesPushRuns = false;
  expect((await poll(150)).stage).toEqual(done);
});

test("a push run with 100 newer runs of other events still decides the stage", async () => {
  const newer = Array.from({ length: 100 }, (_, at) => started(at + 2, "triage.yml", "success", { event: "issue_comment" }));
  const { poll } = merged([started(1, "release.yml", "failure"), ...newer]);
  expect((await poll(60)).stage).toEqual({ kind: "merge-ci", failed: true, reason: "workflow `.github/workflows/release.yml` failed on the merge commit" });
});

test("each attempt of a push run gives its own fact, also a second one that failed with no poll that saw it run, its result replaces the one before, and a poll that sees no change gives no fact", async () => {
  const { world, db, poll } = merged([started(1, "release.yml", "failure")]);
  const failed: Stage = { kind: "merge-ci", failed: true, reason: "workflow `.github/workflows/release.yml` failed on the merge commit" };
  const fact = (words: string) => `workflow \`.github/workflows/release.yml\` ${words} on \`main\` at bbbbbbb`;
  expect(await poll(60)).toEqual({ stage: failed, facts: ["PR 12 merged as bbbbbbb", fact("failed")] });
  world.runs = [started(1, "release.yml", "failure", { attempt: 2 })];
  expect(await poll(90)).toEqual({ stage: failed, facts: [fact("failed")] });
  const changes = totalChanges(db);
  expect(await poll(120)).toEqual({ stage: failed, facts: [] });
  expect(totalChanges(db)).toBe(changes);
  world.runs = [started(1, "release.yml", "in_progress", { attempt: 3 })];
  expect(await poll(150)).toEqual({ stage: { kind: "merge-ci", failed: false, reason: "waiting for CI on the merge commit: workflow `.github/workflows/release.yml` is running" }, facts: [fact("is running")] });
  world.runs = [started(1, "release.yml", "failure", { attempt: 2 })];
  expect((await poll(165)).stage).toMatchObject({ kind: "merge-ci", failed: false });
  world.runs = [started(1, "release.yml", "success", { attempt: 3 })];
  expect(await poll(180)).toEqual({ stage: done, facts: [fact("passed")] });
});

test("a skipped check run and a skipped workflow run count as passed, and their facts say skipped", async () => {
  const { world, db, poll } = merged([started(1, "release.yml", "skipped")]);
  world.checks = [{ id: 1, name: "deploy", progress: "skipped" }];
  expect(await poll(60)).toEqual({
    stage: done,
    facts: ["PR 12 merged as bbbbbbb", "check `deploy` was skipped on the merge commit bbbbbbb of PR 12", "workflow `.github/workflows/release.yml` was skipped on `main` at bbbbbbb"],
  });
  expect(db.query("SELECT state FROM check_run UNION ALL SELECT state FROM workflow_run").all()).toEqual([{ state: "passed" }, { state: "passed" }]);
});
