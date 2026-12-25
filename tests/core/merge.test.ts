import { expect, test } from "bun:test";
import { readWork } from "../../src/core/work.ts";
import { superviseAgents } from "../../src/telemetry/supervise.ts";
import { scene, startAgent } from "../telemetry/scene.ts";

const mergeableFact = (signal: number) => `[signal ${signal}] PR 12 is mergeable: CI passed, and each review thread has an answer: https://github.com/acme/data/pull/12`;

async function until(done: () => boolean): Promise<void> {
  for (const deadline = Date.now() + 5_000; !done(); await Bun.sleep(5)) {
    if (Date.now() > deadline) throw new Error("The condition did not hold in 5 seconds.");
  }
}

/** An agent for #14 with its open PR 12 of acme/data, whose head commit is from the time 1500 and whose check passed, and telemetry that supervises it. `toml` goes in config.toml. */
async function merging(toml = "") {
  const world = await scene(toml, "rungs = []\n");
  const { id, agent } = await startAgent(world.control, { kind: "issue", reference: "#14" });
  world.db.run(
    "INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state) VALUES (1, 'acme/data', 12, 'change', (SELECT id FROM work WHERE agent_id = ?), 1500, 'h1', 1500, 'open')",
    [id],
  );
  world.db.run("INSERT INTO check_run (pull_request_id, commit_sha, name, state) VALUES (1, 'h1', 'test', 'passed')");
  const warnings: string[] = [];
  const telemetry = superviseAgents(world.control, (message) => warnings.push(message), undefined, true, () => undefined, async () => undefined);
  const facts = () => world.fake.prompts(agent.session).slice(1);
  const stageOf = () => readWork(world.db, world.control.config).issues[0]?.stage;
  /** Reads the rows again, as after a poll or a commit of the board, and gives the agent time to get a fact. */
  const reconcile = async () => {
    telemetry.reconcile();
    await Bun.sleep(30);
  };
  return { ...world, id, telemetry, warnings, facts, stageOf, reconcile };
}

test.each([
  ["with no [gates] table, so the merge gate asks", ""],
  ['with merge = "auto"', '[gates]\nmerge = "auto"\n'],
])("%s, a thread of a bot with no answer holds the merge, a reply of the agent clears it, and the agent gets the mergeable fact one time for each head commit", async (_, toml) => {
  const { db, id, telemetry, warnings, facts, stageOf, reconcile } = await merging(toml);
  db.run("INSERT INTO thread (id, source_id, pull_request_id, resolved) VALUES (1, 't1', 1, 0)");
  db.run("INSERT INTO comment (source_id, thread_id, author, author_kind, body, posted_at) VALUES ('c1', 1, 'greptile-apps[bot]', 'bot', 'This value can be null.', 2000)");
  await reconcile();
  expect(stageOf()).toEqual({ kind: "in-review", reason: "waiting for an answer to greptile-apps[bot]" });
  expect(facts()).toEqual([]);

  db.run("INSERT INTO comment (source_id, thread_id, agent_id, author, author_kind, body, posted_at) VALUES ('c2', 1, ?, 'GClunies', 'person', 'The value is never null here.', 2100)", [id]);
  await reconcile();
  await until(() => facts().length === 1);
  expect(stageOf()).toEqual({ kind: "mergeable", pull_request_id: 1, reason: "waiting for a review" });
  expect(facts()).toEqual([mergeableFact(1)]);
  await reconcile();
  expect(facts()).toEqual([mergeableFact(1)]);

  // A push gives a new head commit, and its check passes, so the agent gets the fact again for that commit.
  db.run("UPDATE pull_request SET head_sha = 'h2', head_committed_at = 2200 WHERE id = 1");
  db.run("INSERT INTO check_run (pull_request_id, commit_sha, name, state) VALUES (1, 'h2', 'test', 'passed')");
  await reconcile();
  await until(() => facts().length === 2);
  await reconcile();
  expect(facts()).toEqual([mergeableFact(1), mergeableFact(2)]);
  expect(warnings).toEqual([]);
  telemetry.stop();
});

test("the mergeable fact leaves the Issue mergeable, and only the merge from GitHub moves it to merged", async () => {
  const { db, telemetry, facts, stageOf, reconcile } = await merging();
  await reconcile();
  await until(() => facts().length === 1);
  expect(stageOf()?.kind).toBe("mergeable");
  db.run("UPDATE pull_request SET state = 'merged', merge_sha = 'm1' WHERE id = 1");
  expect(stageOf()).toEqual({ kind: "no-qa-rungs", reason: "merged, and the Repo has no QA rungs" });
  telemetry.stop();
});
