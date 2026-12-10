import { expect, test } from "bun:test";
import { sayYes } from "../../src/core/merge.ts";
import { readWork } from "../../src/core/work.ts";
import { startMission } from "../../src/telemetry/mission.ts";
import { superviseMissions } from "../../src/telemetry/supervise.ts";
import { scene } from "../telemetry/scene.ts";

const readyFact = "PR 12 is ready to merge: CI passed, and each review thread has an answer: https://github.com/acme/data/pull/12";

async function until(done: () => boolean): Promise<void> {
  for (const deadline = Date.now() + 5_000; !done(); await Bun.sleep(5)) {
    if (Date.now() > deadline) throw new Error("The condition did not hold in 5 seconds.");
  }
}

/** A mission for #14 with its open PR 12, whose head commit is from the time 1500 and whose check passed, and telemetry that supervises it. */
async function merging(landerToml?: string) {
  const world = await scene("", landerToml);
  const { id, mission } = await startMission(world.control, { kind: "issue", reference: "#14" }, "manual");
  world.db.run(
    "INSERT INTO pull_request (id, github_repo, number, role, payload_id, opened_at, head_sha, head_committed_at, state) VALUES (1, 'acme/data', 12, 'change', (SELECT id FROM payload WHERE mission_id = ?), 1500, 'h1', 1500, 'open')",
    [id],
  );
  world.db.run("INSERT INTO check_run (pull_request_id, commit_sha, name, state) VALUES (1, 'h1', 'test', 'passed')");
  const warnings: string[] = [];
  const telemetry = superviseMissions(world.control, (message) => warnings.push(message), undefined);
  const facts = () => world.fake.prompts(mission.session).slice(1);
  const stageOf = () => readWork(world.db, world.control.config).issues[0]?.stage;
  /** Reads the rows again, as after a poll or a commit of the board, and gives the mission time to get a fact. */
  const reconcile = async () => {
    telemetry.reconcile();
    await Bun.sleep(30);
  };
  return { ...world, id, telemetry, warnings, facts, stageOf, reconcile };
}

test("a thread of a bot with no answer holds the merge, a reply of the mission clears it, and the mission gets the ready fact one time", async () => {
  const { db, id, telemetry, warnings, facts, stageOf, reconcile } = await merging();
  db.run("INSERT INTO thread (id, source_id, pull_request_id, resolved) VALUES (1, 't1', 1, 0)");
  db.run("INSERT INTO comment (source_id, thread_id, author, author_kind, body, posted_at) VALUES ('c1', 1, 'greptile-apps[bot]', 'bot', 'This value can be null.', 2000)");
  await reconcile();
  expect(stageOf()).toEqual({ kind: "in-review", reason: "waiting for an answer to greptile-apps[bot]" });
  expect(facts()).toEqual([]);

  db.run("INSERT INTO comment (source_id, thread_id, mission_id, author, author_kind, body, posted_at) VALUES ('c2', 1, ?, 'GClunies', 'person', 'The value is never null here.', 2100)", [id]);
  await reconcile();
  await until(() => facts().length === 1);
  expect(stageOf()).toEqual({ kind: "ready", pull_request_id: 1, reason: "waiting for a review" });
  expect(facts()).toEqual([readyFact]);
  await reconcile();
  expect(facts()).toEqual([readyFact]);
  expect(warnings).toEqual([]);
  telemetry.stop();
});

test('with merge = "ask" in .lander.toml, a ready PR waits on the board for the yes of the user, and the mission gets the ready fact after it', async () => {
  const { db, control, telemetry, facts, stageOf, reconcile } = await merging('rungs = []\nmerge = "ask"\n');
  await reconcile();
  const waiting = stageOf();
  expect(waiting).toEqual({ kind: "ready", pull_request_id: 1, reason: "waiting for your yes to merge: press m" });
  expect(facts()).toEqual([]);

  expect(waiting === undefined ? undefined : sayYes(db, control.config, waiting, 3_000)).toBe(12);
  expect(db.query("SELECT pull_request_id, said_at FROM merge_yes").all()).toEqual([{ pull_request_id: 1, said_at: 3_000 }]);
  await reconcile();
  await until(() => facts().length === 1);
  expect(facts()).toEqual([readyFact]);
  const after = stageOf();
  expect(after).toEqual({ kind: "ready", pull_request_id: 1, reason: "waiting for a review" });
  expect(after === undefined ? undefined : sayYes(db, control.config, after, 4_000)).toBeUndefined();
  telemetry.stop();
});

test("the yes of the user and the ready fact leave the payload ready, and only the merge from GitHub moves it to merged", async () => {
  const { db, control, telemetry, facts, stageOf, reconcile } = await merging('rungs = []\nmerge = "ask"\n');
  const waiting = stageOf();
  if (waiting !== undefined) sayYes(db, control.config, waiting, 3_000);
  await reconcile();
  await until(() => facts().length === 1);
  expect(stageOf()?.kind).toBe("ready");
  db.run("UPDATE pull_request SET state = 'merged', merge_sha = 'm1' WHERE id = 1");
  expect(stageOf()).toEqual({ kind: "no-qa-rungs", reason: "merged, and the Repo has no QA rungs" });
  telemetry.stop();
});
