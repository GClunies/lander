import { expect, test } from "bun:test";
import { join } from "node:path";
import type { Config } from "../../src/core/config/load.ts";
import { openDatabase } from "../../src/core/database.ts";
import { answerMerge, type MergeQuestion, mergeQuestion, recordMergeableFacts } from "../../src/core/merge.ts";
import type { Stage } from "../../src/core/stage.ts";
import { readWork } from "../../src/core/work.ts";
import { superviseAgents } from "../../src/telemetry/supervise.ts";
import { scene, startAgent } from "../telemetry/scene.ts";
import { scratchFolder } from "../scratch.ts";

const mergeableFact = "[signal 1] PR 12 is mergeable: CI passed, and each review thread has an answer: https://github.com/acme/data/pull/12";

async function until(done: () => boolean): Promise<void> {
  for (const deadline = Date.now() + 5_000; !done(); await Bun.sleep(5)) {
    if (Date.now() > deadline) throw new Error("The condition did not hold in 5 seconds.");
  }
}

/**
 * An agent for #14 with its open PR 12 of `github`, whose head commit is from the time 1500 and whose check passed, and telemetry that
 * supervises it. `toml` goes in config.toml, and `landerToml` is the .lander.toml of the Repo.
 */
async function merging({ toml = "", landerToml = "rungs = []\n", github = "acme/data" } = {}) {
  const world = await scene(toml, landerToml);
  const { id, agent } = await startAgent(world.control, { kind: "issue", reference: "#14" }, "manual");
  world.db.run(
    "INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state) VALUES (1, ?, 12, 'change', (SELECT id FROM work WHERE agent_id = ?), 1500, 'h1', 1500, 'open')",
    [github, id],
  );
  world.db.run("INSERT INTO check_run (pull_request_id, commit_sha, name, state) VALUES (1, 'h1', 'test', 'passed')");
  const warnings: string[] = [];
  const telemetry = superviseAgents(world.control, (message) => warnings.push(message), undefined);
  const facts = () => world.fake.prompts(agent.session).slice(1);
  const stageOf = () => readWork(world.db, world.control.config).issues[0]?.stage;
  const questionOf = () => {
    const current = stageOf();
    return current === undefined ? undefined : mergeQuestion(world.db, world.control.config, current);
  };
  /** Reads the rows again, as after a poll or a commit of the board, and gives the agent time to get a fact. */
  const reconcile = async () => {
    telemetry.reconcile();
    await Bun.sleep(30);
  };
  return { ...world, id, telemetry, warnings, facts, stageOf, questionOf, reconcile };
}

const question: MergeQuestion = { pull_request_id: 1, number: 12, github_repo: "acme/data" };

/** The config with the merge gate "auto" in its [gates] table, as after the user changes it. */
const autoMerge = (config: Config): Config => ({ ...config, gates: { ...config.gates, each: { ...config.gates.each, merge: "auto" } } });

test("a thread of a bot with no answer holds the merge, a reply of the agent clears it, and the agent gets the mergeable fact one time", async () => {
  const { db, id, telemetry, warnings, facts, stageOf, reconcile } = await merging({ toml: '[gates]\nmerge = "auto"\n' });
  db.run("INSERT INTO thread (id, source_id, pull_request_id, resolved) VALUES (1, 't1', 1, 0)");
  db.run("INSERT INTO comment (source_id, thread_id, author, author_kind, body, posted_at) VALUES ('c1', 1, 'greptile-apps[bot]', 'bot', 'This value can be null.', 2000)");
  await reconcile();
  expect(stageOf()).toEqual({ kind: "in-review", reason: "waiting for an answer to greptile-apps[bot]" });
  expect(facts()).toEqual([]);

  db.run("INSERT INTO comment (source_id, thread_id, agent_id, author, author_kind, body, posted_at) VALUES ('c2', 1, ?, 'GClunies', 'person', 'The value is never null here.', 2100)", [id]);
  await reconcile();
  await until(() => facts().length === 1);
  expect(stageOf()).toEqual({ kind: "mergeable", pull_request_id: 1, asks: false, reason: "waiting for a review" });
  expect(facts()).toEqual([mergeableFact]);
  await reconcile();
  expect(facts()).toEqual([mergeableFact]);
  expect(warnings).toEqual([]);
  telemetry.stop();
});

test("with no [gates] table, a mergeable PR asks the user, and the agent gets the mergeable fact only after a yes", async () => {
  const { db, telemetry, facts, stageOf, questionOf, reconcile } = await merging();
  await reconcile();
  expect(stageOf()).toEqual({ kind: "mergeable", pull_request_id: 1, asks: true, reason: "press m: auto-merge?" });
  expect(questionOf()).toEqual(question);
  expect(facts()).toEqual([]);

  answerMerge(db, question, "yes", 3_000);
  expect(db.query("SELECT pull_request_id, answer, said_at FROM merge_answer").all()).toEqual([{ pull_request_id: 1, answer: "yes", said_at: 3_000 }]);
  await reconcile();
  await until(() => facts().length === 1);
  expect(facts()).toEqual([mergeableFact]);
  expect(stageOf()).toEqual({ kind: "mergeable", pull_request_id: 1, asks: false, reason: "waiting for a review" });
  expect(questionOf()).toBeUndefined();
  telemetry.stop();
});

test.each([
  ["a no keeps it from the agent", "no", []],
  ["a yes gives it to the agent", "yes", [mergeableFact]],
] as const)("a mergeable fact that an auto gate wrote before the gate asked waits for the answer, and %s", async (_, answer, expected) => {
  const { db, control, telemetry, facts, reconcile } = await merging();
  recordMergeableFacts(db, autoMerge(control.config), control.now);
  await reconcile();
  expect(facts()).toEqual([]);

  answerMerge(db, question, answer, 3_000);
  await reconcile();
  await until(() => facts().length === expected.length);
  expect(facts()).toEqual([...expected]);
  telemetry.stop();
});

test("an answer goes only to the PR that the question names, and never replaces an earlier answer", async () => {
  const { db, telemetry } = await merging();
  // The row of the PR can be gone, and SQLite then gives its ID to the next PR.
  expect(answerMerge(db, { ...question, github_repo: "acme/web", number: 99 }, "yes", 3_000)).toBe(false);
  expect(answerMerge(db, question, "no", 3_000)).toBe(true);
  // A second board can answer the same question.
  expect(answerMerge(db, question, "yes", 3_100)).toBe(false);
  expect(db.query("SELECT pull_request_id, answer, said_at FROM merge_answer").all()).toEqual([{ pull_request_id: 1, answer: "no", said_at: 3_000 }]);
  telemetry.stop();
});

test('with [gates."GClunies/lander"] merge = "auto", a mergeable PR of GClunies/lander asks nothing, and the agent gets the mergeable fact', async () => {
  const { telemetry, facts, stageOf, questionOf, reconcile } = await merging({ toml: '[gates."GClunies/lander"]\nmerge = "auto"\n', github: "GClunies/lander" });
  await reconcile();
  await until(() => facts().length === 1);
  expect(facts()).toEqual(["[signal 1] PR 12 is mergeable: CI passed, and each review thread has an answer: https://github.com/GClunies/lander/pull/12"]);
  expect(stageOf()).toEqual({ kind: "mergeable", pull_request_id: 1, asks: false, reason: "waiting for a review" });
  expect(questionOf()).toBeUndefined();
  telemetry.stop();
});

test("after a no, the agent never gets the mergeable fact, the PR asks no more, also after a restart, and only the merge from GitHub moves the Issue to merged", async () => {
  const { db, control, telemetry, facts, stageOf, questionOf, reconcile } = await merging();
  answerMerge(db, question, "no", 3_000);
  await reconcile();
  const left: Stage = { kind: "mergeable", pull_request_id: 1, asks: false, reason: "you merge PR 12 on GitHub" };
  expect(stageOf()).toEqual(left);
  expect(questionOf()).toBeUndefined();
  expect(facts()).toEqual([]);
  telemetry.stop();

  // A restart of the board and of telemetry opens the database file again. The no holds with the gate "ask", and also after the user
  // sets the gate of the Repo to "auto".
  const path = join(scratchFolder("lander-merge-"), "lander.db");
  db.run("VACUUM INTO ?", [path]);
  const reopened = openDatabase(path);
  for (const config of [control.config, autoMerge(control.config)]) {
    expect(readWork(reopened, config).issues[0]?.stage).toEqual(left);
    expect(mergeQuestion(reopened, config, left)).toBeUndefined();
    recordMergeableFacts(reopened, config, () => 4_000);
  }
  expect(reopened.query("SELECT source_id FROM signal WHERE source_id LIKE 'mergeable:%'").all()).toEqual([]);

  reopened.run("UPDATE pull_request SET state = 'merged', merge_sha = 'm1' WHERE id = 1");
  expect(readWork(reopened, control.config).issues[0]?.stage).toEqual({ kind: "no-qa-rungs", reason: "merged, and the Repo has no QA rungs" });
  reopened.close();
});

test("the yes of the user and the mergeable fact leave the Issue mergeable, and only the merge from GitHub moves it to merged", async () => {
  const { db, telemetry, facts, stageOf, reconcile } = await merging();
  answerMerge(db, question, "yes", 3_000);
  await reconcile();
  await until(() => facts().length === 1);
  expect(stageOf()?.kind).toBe("mergeable");
  db.run("UPDATE pull_request SET state = 'merged', merge_sha = 'm1' WHERE id = 1");
  expect(stageOf()).toEqual({ kind: "no-qa-rungs", reason: "merged, and the Repo has no QA rungs" });
  telemetry.stop();
});
