import { expect, test } from "bun:test";
import { join } from "node:path";
import { agentInputsOf, agentStateOf } from "../../src/board/lines.ts";
import { checkConfig } from "../../src/core/config/load.ts";
import { openDatabase } from "../../src/core/database.ts";
import { clearRepoYes, type MergeAnswer, mergeActionOf, readRepoYeses, recordMergeableFacts, recordMergeAnswer, recordMergeVerdict } from "../../src/core/merge.ts";
import type { MergeVerdict } from "../../src/core/rows.ts";
import { readWork } from "../../src/core/work.ts";
import { superviseAgents } from "../../src/telemetry/supervise.ts";
import { scratchFolder } from "../scratch.ts";
import { billing, scene, startAgent } from "../telemetry/scene.ts";

const header = "[Lander] Automatic message, not from the user.";
const unanswered = `${header}\n\nSignal 1 from GitHub, for #14: CI passed on PR 12 at h1, and a review thread has no answer.\nDo: Answer the thread with a change, a reply, or both.\nLink: https://github.com/acme/data/pull/12`;
/** What the mergeable fact of the PR with the URL tells the agent to do, for each merge action. */
const todo = {
  askEvery: (url: string) => `Ask the user whether to turn on auto-merge, with the answers this PR only, every PR of this Repo, and no, then record the answer with \`lander merge answer ${url} pr|repo|no\``,
  askPr: (url: string) => `Ask the user whether to turn on auto-merge, with the answers this PR only and no, then record the answer with \`lander merge answer ${url} pr|no\``,
  auto: () => "Turn on auto-merge with `gh pr merge --auto`, and ask nothing",
  leave: () => "Leave the merge to the user, and ask nothing",
} as const;
const mergeableFact = (signal: number, action: keyof typeof todo, head = "h1", number = 12, target = "#14") => {
  const url = `https://github.com/acme/data/pull/${number}`;
  return `${header}\n\nSignal ${signal} from GitHub, for ${target}: PR ${number} at ${head} is mergeable: CI passed, and each review thread has an answer.\nDo: ${todo[action](url)}.\nLink: ${url}`;
};
const pr12 = { github_repo: "acme/data", number: 12 };
/** The fact of a PR that cannot merge with its base branch develop, as the agent gets it. */
const conflict = (signal: number, head = "h1", number = 12, target = "#14") =>
  `${header}\n\nSignal ${signal} from GitHub, for ${target}: PR ${number} at ${head} has merge conflicts with develop.\nDo: Update the branch from origin/develop, resolve the conflicts, run the checks, and push.\nLink: https://github.com/acme/data/pull/${number}`;
const behind = `${header}\n\nSignal 1 from GitHub, for #14: PR 12 at h1 is behind develop, and the Repo requires an up-to-date branch.\nDo: Update the branch from origin/develop, resolve the conflicts, run the checks, and push.\nLink: https://github.com/acme/data/pull/12`;

async function until(done: () => boolean): Promise<void> {
  for (const deadline = Date.now() + 5_000; !done(); await Bun.sleep(5)) {
    if (Date.now() > deadline) throw new Error("The condition did not hold in 5 seconds.");
  }
}

/**
 * An agent for #14 with its open PR 12 of acme/data, whose head commit is from the time 1500 and whose check passed, and telemetry that
 * supervises it. The Repo data takes the Issues of acme/data. `toml` goes in config.toml, and `landerToml` in the .lander.toml of the Repo.
 */
async function merging(toml = "", landerToml = "rungs = []\n") {
  const world = await scene(toml, landerToml, ["acme/data"]);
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
  /** A push to PR 12 of a new head commit whose check passed, for example after a rebase. */
  const push = (head: string, at: number) => {
    world.db.run("UPDATE pull_request SET head_sha = ?, head_committed_at = ? WHERE id = 1", [head, at]);
    world.db.run("INSERT INTO check_run (pull_request_id, commit_sha, name, state) VALUES (1, ?, 'test', 'passed')", [head]);
  };
  /** The verdict of GitHub on the merge of PR 12 with its base branch develop, for its head commit now, as a poll writes it. */
  const judge = (verdict: MergeVerdict) => recordMergeVerdict(world.db, 1, { base: "develop", verdict }, () => 1_900);
  const answer = (given: MergeAnswer, pr = pr12) => recordMergeAnswer(world.db, world.control.config, pr, given, 1_800);
  /** The state of the agent of #14 on the board while its harness is idle, as it is after each turn of the fake harness. */
  const cell = () => {
    const work = readWork(world.db, world.control.config);
    const telemetryState = { kind: "runs", failing: [], rexFound: true, resumed: [], release: null } as const;
    return agentStateOf(id, work.issues[0], agentInputsOf(work, new Map([[id, { kind: "idle" }]]), world.control.config, telemetryState));
  };
  return { ...world, id, telemetry, warnings, facts, stageOf, reconcile, push, judge, answer, cell };
}

test.each([
  ["with no [gates] table, so the merge gate asks with three answers", "", "askEvery"],
  ['with merge = "auto"', '[gates]\nmerge = "auto"\n', "auto"],
] as const)("%s, a thread of a bot with no answer holds the merge, a reply of the agent clears it, and the agent gets the mergeable fact one time for each head commit", async (_, toml, action) => {
  const { db, id, telemetry, warnings, facts, stageOf, reconcile, push } = await merging(toml);
  db.run("INSERT INTO thread (id, source_id, pull_request_id, resolved) VALUES (1, 't1', 1, 0)");
  db.run("INSERT INTO comment (source_id, thread_id, author, author_kind, body, posted_at) VALUES ('c1', 1, 'greptile-apps[bot]', 'bot', 'This value can be null.', 2000)");
  await reconcile();
  expect(stageOf()).toEqual({ kind: "in-review", reason: "waiting for an answer to greptile-apps[bot]" });
  await reconcile();
  expect(facts()).toEqual([unanswered]);

  db.run("INSERT INTO comment (source_id, thread_id, agent_id, author, author_kind, body, posted_at) VALUES ('c2', 1, ?, 'GClunies', 'person', 'The value is never null here.', 2100)", [id]);
  await reconcile();
  await until(() => facts().length === 2);
  expect(stageOf()).toEqual({ kind: "mergeable", pull_request_id: 1, reason: "waiting for a review" });
  await reconcile();
  expect(facts()).toEqual([unanswered, mergeableFact(2, action)]);

  // A push gives a new head commit, and its check passes, so the agent gets the fact again for that commit.
  push("h2", 2200);
  await reconcile();
  await until(() => facts().length === 3);
  await reconcile();
  expect(facts()).toEqual([unanswered, mergeableFact(2, action), mergeableFact(3, action, "h2")]);
  expect(warnings).toEqual([]);
  telemetry.stop();
});

test.each([false, true])("held instructions follow the last review state on the same head (reopened: %s)", async (reopened) => {
  const { db, control, telemetry, facts, reconcile } = await merging();
  db.run("INSERT INTO thread (id, source_id, pull_request_id, resolved) VALUES (1, 't1', 1, 0)");
  db.run("INSERT INTO comment (source_id, thread_id, author, author_kind, body, posted_at) VALUES ('c1', 1, 'bob', 'person', 'Why?', 2000)");
  recordMergeableFacts(db, control.config, () => 1_600);
  db.run("UPDATE thread SET resolved = 1");
  if (reopened) {
    recordMergeableFacts(db, control.config, () => 1_700);
    db.run("UPDATE thread SET resolved = 0");
    await reconcile();
    expect(facts()).toEqual([unanswered]);
    db.run("UPDATE thread SET resolved = 1");
  }
  await reconcile();
  expect(facts()).toEqual([...(reopened ? [unanswered] : []), mergeableFact(2, "askEvery")]);
  telemetry.stop();
});

test("after a yes for this PR only, the mergeable fact of the next head commit, after a rebase, tells the agent to turn on auto-merge and ask nothing", async () => {
  const { telemetry, facts, reconcile, push, answer, warnings } = await merging();
  await reconcile();
  await until(() => facts().length === 1);
  expect(answer("pr")).toEqual({ number: 12, repo: "data" });
  push("h2", 2200);
  await reconcile();
  await until(() => facts().length === 2);
  expect(facts()).toEqual([mergeableFact(1, "askEvery"), mergeableFact(2, "auto", "h2")]);
  expect(warnings).toEqual([]);
  telemetry.stop();
});

test("after a yes for every PR of the Repo in one tab, the mergeable fact of a PR of another agent of the Repo, which started before the answer, tells it to turn on auto-merge", async () => {
  const { db, control, fake, telemetry, facts, reconcile, answer } = await merging();
  const other = await startAgent(control, { kind: "request", repo: "data", text: "Round each total to cents" });
  await reconcile();
  await until(() => facts().length === 1);
  expect(answer("repo")).toEqual({ number: 12, repo: "data" });
  expect(facts()).toEqual([mergeableFact(1, "askEvery")]);

  db.run(
    "INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state) VALUES (2, 'acme/data', 13, 'change', (SELECT id FROM work WHERE agent_id = ?), 1900, 'k1', 1900, 'open')",
    [other.id],
  );
  db.run("INSERT INTO check_run (pull_request_id, commit_sha, name, state) VALUES (2, 'k1', 'test', 'passed')");
  await reconcile();
  await until(() => fake.prompts(other.agent.session).length === 2);
  expect(fake.prompts(other.agent.session).slice(1)).toEqual([mergeableFact(2, "auto", "k1", 13, "your request")]);
  expect(readRepoYeses(db, control.config)).toEqual([{ repo: "data", said_at: 1_800, ignoredBy: undefined }]);
  telemetry.stop();
});

test("after a no, each later mergeable fact of the PR tells the agent to leave the merge to the user and ask nothing, and only the merge from GitHub moves the Issue to merged", async () => {
  const { db, telemetry, facts, stageOf, reconcile, push, answer } = await merging();
  await reconcile();
  await until(() => facts().length === 1);
  expect(stageOf()?.kind).toBe("mergeable");
  answer("no");
  push("h2", 2200);
  await reconcile();
  await until(() => facts().length === 2);
  expect(facts()).toEqual([mergeableFact(1, "askEvery"), mergeableFact(2, "leave", "h2")]);
  expect(stageOf()?.kind).toBe("mergeable");
  db.run("UPDATE pull_request SET state = 'merged', merge_sha = 'm1', push_runs_read = 1 WHERE id = 1");
  expect(stageOf()).toEqual({ kind: "no-qa-rungs", reason: "merged, and the Repo has no QA rungs" });
  telemetry.stop();
});

test.each([
  ['merge = "ask" in the config.toml table of the Repo', '[gates."acme/data"]\nmerge = "ask"\n', "rungs = []\n", "config.toml"],
  ['merge = "ask" in .lander.toml', "", 'rungs = []\nmerge = "ask"\n', ".lander.toml"],
] as const)("with %s, Lander ignores a stored yes for the Repo, the fact offers only this PR only and no, and the command refuses repo", async (_, toml, landerToml, file) => {
  const { db, control, telemetry, facts, reconcile, answer } = await merging(toml, landerToml);
  db.run("INSERT INTO merge_repo_yes (repo_id, said_at) VALUES (1, 1_700)");
  await reconcile();
  await until(() => facts().length === 1);
  expect(facts()).toEqual([mergeableFact(1, "askPr")]);
  expect(() => answer("repo")).toThrow(`${file} sets the merge gate of the Repo data to "ask", and that wins over a yes for every PR of the Repo. Record pr or no.`);
  expect(db.query("SELECT count(*) AS n FROM merge_answer").get()).toEqual({ n: 0 });
  expect(readRepoYeses(db, control.config)).toEqual([{ repo: "data", said_at: 1_700, ignoredBy: { source: file, mode: "ask" } }]);
  telemetry.stop();
});

test('with merge = "auto" in config.toml, the command keeps a yes for every PR of the Repo, and Lander shows that config.toml sets auto in place of the yes', async () => {
  const { db, control, telemetry, answer } = await merging('[gates]\nmerge = "auto"\n');
  expect(answer("repo")).toEqual({ number: 12, repo: "data" });
  expect(readRepoYeses(db, control.config)).toEqual([{ repo: "data", said_at: 1_800, ignoredBy: { source: "config.toml", mode: "auto" } }]);
  telemetry.stop();
});

// One start for each answer, in its own test, because each start fetches from the remote of its Repo.
test.each([
  ["no answer", undefined],
  ["a yes for the PR", "pr"],
  ["a yes for the Repo", "repo"],
  ["a no", "no"],
] as const)("the agent of a mergeable Issue is stuck while it is idle and the fact tells it to ask with no answer, and works after a yes for the PR, a yes for the Repo, or a no: %s", async (_, given) => {
  const { db, telemetry, facts, reconcile, answer, cell } = await merging();
  await reconcile();
  await until(() => facts().length === 1);
  if (given === "repo") {
    // The yes for the Repo comes from PR 13 of another agent of the Repo, so PR 12 has no answer of its own and takes the yes of its Repo.
    db.exec(`
      INSERT INTO agent (id, repo_id, harness) VALUES (99, 1, 'fake');
      INSERT INTO work (id, agent_id, request) VALUES (99, 99, 'Show the currency');
      INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state) VALUES (2, 'acme/data', 13, 'change', 99, 1600, 'k1', 1600, 'open');
    `);
    answer("repo", { github_repo: "acme/data", number: 13 });
    expect(db.query("SELECT pull_request_id FROM merge_answer").all()).toEqual([{ pull_request_id: 2 }]);
  } else if (given !== undefined) answer(given);
  expect(cell()).toEqual(given === undefined ? { kind: "needs_you", reason: "stuck" } : { kind: "working" });
  telemetry.stop();
});

test("a later answer for the PR replaces the earlier one, and a clear of the yes for the Repo makes the agents of the Repo ask again while the answer of each PR stays", async () => {
  const world = await scene("", "rungs = []\n", ["acme/data"]);
  const { id } = await startAgent(world.control, { kind: "request", repo: "data", text: "Round each total to cents" });
  world.db.exec(`
    INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state) VALUES
      (1, 'acme/data', 12, 'change', (SELECT id FROM work WHERE agent_id = ${id}), 1, 'h1', 1, 'open'),
      (2, 'acme/data', 13, 'change', (SELECT id FROM work WHERE agent_id = ${id}), 2, 'k1', 2, 'open');
  `);
  const action = (pullRequestId: number) => mergeActionOf(world.db, world.control.config, pullRequestId);
  recordMergeAnswer(world.db, world.control.config, pr12, "repo", 10);
  expect([action(1), action(2)]).toEqual([{ kind: "auto" }, { kind: "auto" }]);
  recordMergeAnswer(world.db, world.control.config, { github_repo: "Acme/Data", number: 12 }, "no", 20);
  expect(world.db.query("SELECT pull_request_id, answer, said_at FROM merge_answer").all()).toEqual([{ pull_request_id: 1, answer: "no", said_at: 20 }]);
  expect([action(1), action(2)]).toEqual([{ kind: "leave" }, { kind: "auto" }]);
  clearRepoYes(world.db, "data");
  expect(readRepoYeses(world.db, world.control.config)).toEqual([]);
  expect([action(1), action(2)]).toEqual([{ kind: "leave" }, { kind: "ask", everyPr: true }]);
});

test("the command refuses a PR that Lander does not follow, a promotion PR, and a PR that is not open, and writes nothing", async () => {
  const world = await scene("", "rungs = []\n", ["acme/data"]);
  const { id } = await startAgent(world.control, { kind: "request", repo: "data", text: "Round each total to cents" });
  world.db.exec(`
    INSERT INTO rung (id, repo_id, name) VALUES (1, 1, 'prod');
    INSERT INTO pull_request (id, github_repo, number, role, work_id, rung_id, opened_at, head_sha, head_committed_at, state, merge_sha, push_runs_read) VALUES
      (1, 'acme/data', 12, 'change', (SELECT id FROM work WHERE agent_id = ${id}), NULL, 1, 'h1', 1, 'merged', 'm1', 1),
      (2, 'acme/data', 13, 'promotion', NULL, 1, 2, 'k1', 2, 'open', NULL, 0);
  `);
  const answer = (number: number) => () => recordMergeAnswer(world.db, world.control.config, { github_repo: "acme/data", number }, "pr", 10);
  expect(answer(99)).toThrow("Lander follows no PR acme/data#99, so it keeps no merge answer for it.");
  expect(answer(13)).toThrow("PR 13 is a promotion PR, so it has no merge question. Turn on auto-merge for it with `gh pr merge --auto` when Lander tells you that it is mergeable.");
  expect(answer(12)).toThrow("PR 12 is merged, so it takes no merge answer.");
  expect(world.db.query("SELECT count(*) AS n FROM merge_answer").get()).toEqual({ n: 0 });
  expect(mergeActionOf(world.db, world.control.config, 2)).toEqual({ kind: "auto" });
});

test("the answers survive a close and a new open of the database file, as after a restart of the board and of telemetry", async () => {
  const root = scratchFolder("lander-merge-");
  await Bun.write(join(root, "data", ".lander.toml"), "rungs = []\n");
  const config = await checkConfig(join(root, "config.toml"), `[[repos]]\npath = "${join(root, "data")}"\ngithub = ["acme/data"]\n`);
  const path = join(root, "lander.db");
  const first = openDatabase(path);
  first.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO agent (id, repo_id, harness) VALUES (1, 1, 'flywheel');
    INSERT INTO work (id, agent_id, request) VALUES (1, 1, 'Round each total to cents'), (2, 1, 'Show the currency');
    INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state) VALUES
      (1, 'acme/data', 12, 'change', 1, 1, 'h1', 1, 'open'),
      (2, 'acme/data', 13, 'change', 2, 2, 'k1', 2, 'open'),
      (3, 'acme/data', 14, 'change', 2, 3, 'j1', 3, 'open');
  `);
  recordMergeAnswer(first, config, pr12, "no", 10);
  recordMergeAnswer(first, config, { github_repo: "acme/data", number: 13 }, "repo", 20);
  first.close();
  const db = openDatabase(path);
  expect([1, 2, 3].map((id) => mergeActionOf(db, config, id))).toEqual([{ kind: "leave" }, { kind: "auto" }, { kind: "auto" }]);
  expect(readRepoYeses(db, config)).toEqual([{ repo: "data", said_at: 20, ignoredBy: undefined }]);
  db.close();
});

test("a PR whose CI passed and that conflicts with its base branch gets no mergeable fact, and its agent gets one fact for each head commit that GitHub judged, and none for a push that GitHub has not judged yet", async () => {
  const { db, telemetry, warnings, facts, stageOf, reconcile, push, judge, cell } = await merging();
  judge("conflict");
  await reconcile();
  await until(() => facts().length === 1);
  expect(stageOf()).toEqual({ kind: "conflict", pull_request_id: 1, base: "develop", reason: "conflicts with develop" });
  expect(cell()).toEqual({ kind: "needs_you", reason: "stuck" });
  await reconcile();
  expect(facts()).toEqual([conflict(1)]);

  // The agent pushes h2, and GitHub has not judged it yet, so the PR keeps the verdict of h1, and the agent gets no fact for h2.
  push("h2", 2200);
  await reconcile();
  expect(stageOf()?.kind).toBe("conflict");
  expect(facts()).toEqual([conflict(1)]);
  judge("conflict");
  await reconcile();
  await until(() => facts().length === 2);
  expect(facts()).toEqual([conflict(1), conflict(2, "h2")]);

  // GitHub can merge h2 with develop, so the climb goes on, and CI of h2 passed.
  judge("clear");
  await reconcile();
  await until(() => facts().length === 3);
  expect(facts()).toEqual([conflict(1), conflict(2, "h2"), mergeableFact(3, "askEvery", "h2")]);
  expect(db.query("SELECT step FROM signal ORDER BY id").all()).toEqual([{ step: "pr" }, { step: "pr" }, { step: "merged" }]);
  expect(warnings).toEqual([]);
  telemetry.stop();
});

test("a PR behind its base branch in a Repo that requires an up-to-date branch gets no mergeable fact, its agent gets one fact for it, and a conflict of the same head commit gets its own fact", async () => {
  const { telemetry, facts, stageOf, reconcile, judge, cell } = await merging();
  // The write of the verdict writes its fact, and the agent did not get it yet, so it works.
  judge("behind");
  expect(cell()).toEqual({ kind: "working" });
  await reconcile();
  await until(() => facts().length === 1);
  expect(stageOf()).toEqual({ kind: "behind", pull_request_id: 1, base: "develop", reason: "behind develop, and the Repo requires an up-to-date branch" });
  expect(cell()).toEqual({ kind: "needs_you", reason: "stuck" });
  await reconcile();
  expect(facts()).toEqual([behind]);
  judge("conflict");
  await reconcile();
  await until(() => facts().length === 2);
  expect(facts()).toEqual([behind, conflict(2)]);
  telemetry.stop();
});

test("a Project agent gets the fact of a conflict only for the PR of the Issue that conflicts", async () => {
  const world = await billing("", false);
  const { agent } = await startAgent(world.control, { kind: "project", reference: "Billing", repo: undefined });
  world.db.exec(`
    INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state) VALUES
      (1, 'acme/data', 31, 'change', (SELECT id FROM work WHERE issue_id = 21), 1500, 'h31', 1500, 'open'),
      (2, 'acme/data', 32, 'change', (SELECT id FROM work WHERE issue_id = 22), 1500, 'h32', 1500, 'open');
    INSERT INTO check_run (pull_request_id, commit_sha, name, state) VALUES (1, 'h31', 'test', 'passed'), (2, 'h32', 'test', 'running');
  `);
  recordMergeVerdict(world.db, 1, { base: "develop", verdict: "conflict" }, () => 1_600);
  recordMergeVerdict(world.db, 2, { base: "develop", verdict: "clear" }, () => 1_600);
  const telemetry = superviseAgents(world.control, () => undefined, undefined, true, () => undefined, async () => undefined);
  const facts = () => world.fake.prompts(agent.session).slice(1);
  telemetry.reconcile();
  await until(() => facts().length === 1);
  telemetry.reconcile();
  await Bun.sleep(30);
  expect(facts()).toEqual([conflict(1, "h31", 31, "#21")]);
  expect(readWork(world.db, world.control.config).issues.filter(({ key }) => key !== "#14").map(({ key, stage }) => [key, stage.kind])).toEqual([
    ["#21", "conflict"],
    ["#22", "ci"],
    ["#23", "started"],
  ]);
  telemetry.stop();
});

test("a mergeable fact that the agent did not get yet waits while GitHub finds that the PR conflicts with its base branch, and comes when GitHub can merge the same head commit again", async () => {
  const { db, control, telemetry, warnings, facts, reconcile, judge } = await merging();
  // Telemetry wrote the mergeable fact, and the agent did not get it yet, for example while its harness asks the user for a permission.
  recordMergeableFacts(db, control.config, () => 1_600);
  judge("conflict");
  await reconcile();
  await until(() => facts().length === 1);
  await reconcile();
  expect(facts()).toEqual([conflict(2)]);

  judge("clear");
  await reconcile();
  await until(() => facts().length === 2);
  expect(facts()).toEqual([conflict(2), mergeableFact(1, "askEvery")]);
  expect(warnings).toEqual([]);
  telemetry.stop();
});

test("a mergeable fact and a conflict fact that the agent did not get yet never come after a push of a new head commit, whose CI runs, and the new head gets its own mergeable fact", async () => {
  const { db, control, telemetry, warnings, facts, stageOf, reconcile, judge } = await merging();
  recordMergeableFacts(db, control.config, () => 1_600);
  judge("conflict");
  // The agent pushes h2 before it gets either fact, GitHub can merge h2 with develop, and CI of h2 runs.
  db.run("UPDATE pull_request SET head_sha = 'h2', head_committed_at = 2200 WHERE id = 1");
  db.run("INSERT INTO check_run (pull_request_id, commit_sha, name, state) VALUES (1, 'h2', 'test', 'running')");
  judge("clear");
  await reconcile();
  expect(stageOf()?.kind).toBe("ci");
  expect(facts()).toEqual([]);

  db.run("UPDATE check_run SET state = 'passed' WHERE commit_sha = 'h2'");
  await reconcile();
  await until(() => facts().length === 1);
  expect(facts()).toEqual([mergeableFact(3, "askEvery", "h2")]);
  expect(warnings).toEqual([]);
  telemetry.stop();
});
