import type { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { forgetAgent } from "../../../src/core/agent.ts";
import { checkConfig } from "../../../src/core/config/load.ts";
import { readWorkRows, type RungName } from "../../../src/core/rows.ts";
import { stage } from "../../../src/core/stage.ts";
import type { GitHub } from "../../../src/telemetry/github.ts";
import { linkBranchPullRequests, linkPullRequest, pollPullRequests } from "../../../src/telemetry/pull-request/pull-request.ts";
import type { FailedRead } from "../../../src/telemetry/process/background.ts";
import { failureOf, fakeGitHub, recording, seed } from "../fake-github.ts";
import { metricsOf, row, scene, startAgent } from "../scene.ts";

const signals = (db: Database) => db.query<{ fact: string }, []>("SELECT fact FROM signal ORDER BY fact").all().map((s) => s.fact);
const totalChanges = (db: Database) => db.query<{ n: number }, []>("SELECT total_changes() AS n").get()?.n;

const [head, merge] = ["da7a11b05b4b023d2af0e92578ff7b4438a3ae0f", "0787d90c5bd8f4b1316f5a9a9e03a83ce1188498"];

describe("a poll of GClunies/lander PR 29", async () => {
  const responses = await recording("GClunies-lander-29");
  const db = seed("GClunies/lander", 29);
  const github = fakeGitHub((request) => responses[request]);
  await github.poll(db);

  test("writes the merge with its commit and its time, and the time of the head commit", () => {
    expect(db.query("SELECT state, head_sha, head_committed_at, merge_sha, merged_at FROM pull_request").get()).toEqual({
      state: "merged",
      head_sha: head,
      head_committed_at: Date.parse("2026-12-10T16:25:27Z"),
      merge_sha: merge,
      merged_at: Date.parse("2026-12-10T16:26:29Z"),
    });
  });

  test("writes the check runs and the workflow runs of the head and of the merge, each with its commit, and the comments", () => {
    const checks = db.query("SELECT commit_sha, name, state FROM check_run ORDER BY commit_sha = ?, name").all(merge);
    expect(checks).toEqual([head, merge].flatMap((commit_sha) => ["checks", "title"].map((name) => ({ commit_sha, name, state: "passed" }))));
    const workflows = db.query("SELECT workflow, branch, commit_sha, state FROM workflow_run ORDER BY commit_sha = ?").all(merge);
    const ci = { workflow: ".github/workflows/ci.yml", state: "passed" };
    expect(db.query("SELECT push_runs_read FROM pull_request").get()).toEqual({ push_runs_read: 1 });
    expect(workflows).toEqual([{ ...ci, branch: "feat/data-model", commit_sha: head }, { ...ci, branch: "main", commit_sha: merge }]);
    // The body of the PR and one comment on it. The agent of the seed has no start, so no text is a text of an agent.
    expect(db.query("SELECT author, author_kind, pull_request_id, thread_id, agent_id FROM comment").all()).toEqual([
      { author: "GClunies", author_kind: "person", pull_request_id: 1, thread_id: null, agent_id: null },
      { author: "GClunies", author_kind: "person", pull_request_id: 1, thread_id: null, agent_id: null },
    ]);
  });

  test("writes one signal for each change, with a fact for the agent, and under the step that its commit or its kind gives", () => {
    expect(signals(db)).toEqual([
      "GClunies commented on PR 29",
      "PR 29 merged as 0787d90",
      "check `checks` passed on PR 29 at da7a11b",
      "check `checks` passed on the merge commit 0787d90 of PR 29",
      "check `title` passed on PR 29 at da7a11b",
      "check `title` was skipped on the merge commit 0787d90 of PR 29",
      "workflow `.github/workflows/ci.yml` passed on `feat/data-model` at da7a11b",
      "workflow `.github/workflows/ci.yml` passed on `main` at 0787d90",
    ]);
    expect(db.query("SELECT step, count(*) AS n, group_concat(DISTINCT url GLOB '*/actions/runs/*') AS of_ci FROM signal GROUP BY step ORDER BY step").all()).toEqual([
      { step: "ci", n: 3, of_ci: "1" },
      { step: "merged", n: 1, of_ci: "0" },
      { step: "qa", n: 3, of_ci: "1" },
      { step: "review", n: 1, of_ci: "0" },
    ]);
    expect(db.query("SELECT step FROM signal WHERE fact GLOB '*0787d90*' AND fact NOT GLOB 'PR *'").all()).toEqual([{ step: "qa" }, { step: "qa" }, { step: "qa" }]);
    expect(github.warnings).toEqual([]);
  });

  test("a second poll sends conditional requests, gets 304 for each GET, and writes nothing", async () => {
    const before = totalChanges(db);
    const first = github.requests.length;
    await github.poll(db);
    const again = github.requests.slice(first);
    expect(again.filter((r) => r.request.startsWith("GET")).map((r) => r.status)).toEqual(Array(10).fill(304));
    expect(again.filter((r) => r.request.startsWith("GET")).every((r) => r.headers["If-None-Match"] !== undefined)).toBe(true);
    expect(totalChanges(db)).toBe(before);
    expect(signals(db)).toHaveLength(8);
  });
});

test("a PR whose head commit is the merge commit of another PR gets the signals of its own checks", async () => {
  const responses = await recording("GClunies-lander-29");
  const db = seed("GClunies/lander", 29);
  // PR 30 is open with the merge commit of PR 29 as its head, as a promotion PR from the branch of the merge is. The recording has no
  // other facts of PR 30, so its other reads fail, and the poll goes on.
  db.run("INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state) VALUES (2, 'GClunies/lander', 30, 'change', 1, 0, ?, 0, 'open')", [merge]);
  await fakeGitHub((request) => responses[request]).poll(db);
  const checks = db.query<{ fact: string }, []>("SELECT fact FROM signal WHERE fact LIKE 'check %' AND pull_request_id = 2 ORDER BY fact").all();
  expect(checks.map(({ fact }) => fact)).toEqual(["check `checks` passed on PR 30 at 0787d90", "check `title` was skipped on PR 30 at 0787d90"]);
  expect(signals(db).filter((fact) => fact.includes("on the merge commit 0787d90 of PR 29"))).toHaveLength(2);
});

describe("reviews, threads, and comments", () => {
  test("a review states if a person or a bot wrote it, with the state of the review", async () => {
    const reviews = async (name: string, githubRepo: string, number: number) => {
      const responses = await recording(name);
      const db = seed(githubRepo, number);
      await fakeGitHub((request) => responses[request]).poll(db);
      return db.query("SELECT author, author_kind, state FROM review ORDER BY submitted_at").all();
    };
    expect(await reviews("devopness-devopness-4014", "devopness/devopness", 4014)).toEqual([
      { author: "greptile-apps[bot]", author_kind: "bot", state: "commented" },
      { author: "jfoliveira", author_kind: "person", state: "changes_requested" },
      { author: "therealrinku", author_kind: "person", state: "commented" },
      { author: "jfoliveira", author_kind: "person", state: "approved" },
    ]);
    expect(await reviews("langfuse-langfuse-21876", "langfuse/langfuse", 21876)).toEqual([
      { author: "langfuse-ai-gate-approver[bot]", author_kind: "bot", state: "approved" },
      { author: "claude[bot]", author_kind: "bot", state: "commented" },
    ]);
    expect(await reviews("emberjs-ember.js-21881", "emberjs/ember.js", 21881)).toEqual([
      { author: "NullVoxPopuli", author_kind: "person", state: "dismissed" },
      { author: "copilot-pull-request-reviewer[bot]", author_kind: "bot", state: "commented" },
      { author: "NullVoxPopuli", author_kind: "person", state: "commented" },
      { author: "NullVoxPopuli", author_kind: "person", state: "commented" },
      { author: "copilot-pull-request-reviewer[bot]", author_kind: "bot", state: "commented" },
      { author: "NullVoxPopuli", author_kind: "person", state: "approved" },
    ]);
  });

  test("each signal of a review, of a review thread, and of a comment stands under Review", async () => {
    const responses = await recording("devopness-devopness-4014");
    const db = seed("devopness/devopness", 4014);
    await fakeGitHub((request) => responses[request]).poll(db);
    const kinds = "SELECT DISTINCT substr(source_id, 1, instr(source_id, ':') - 1) AS kind, step FROM signal WHERE kind IN ('review', 'thread', 'comment') ORDER BY kind";
    expect(db.query(kinds).all()).toEqual(["comment", "review", "thread"].map((kind) => ({ kind, step: "review" })));
  });

  test("the kind of an author comes from the account type, not from the login", async () => {
    const responses = await recording("devopness-devopness-4014");
    const key = "GET /repos/devopness/devopness/pulls/4014/reviews?per_page=100";
    const swapped = (responses[key] as { user: { login: string; type: string } }[]).map((review) => ({
      ...review,
      user: { ...review.user, type: review.user.type === "Bot" ? "User" : "Bot" },
    }));
    const db = seed("devopness/devopness", 4014);
    await fakeGitHub((request) => (request === key ? swapped : responses[request])).poll(db);
    expect(db.query("SELECT DISTINCT author, author_kind FROM review ORDER BY author").all()).toEqual([
      { author: "greptile-apps[bot]", author_kind: "person" },
      { author: "jfoliveira", author_kind: "bot" },
      { author: "therealrinku", author_kind: "bot" },
    ]);
  });

  test("a review thread has its resolved state, and each of its comments has its author", async () => {
    const thread = async (name: string, githubRepo: string, number: number) => {
      const responses = await recording(name);
      const db = seed(githubRepo, number);
      await fakeGitHub((request) => responses[request]).poll(db);
      return db
        .query("SELECT thread.resolved, comment.author, comment.author_kind FROM comment JOIN thread ON thread.id = comment.thread_id ORDER BY comment.posted_at")
        .all();
    };
    expect(await thread("devopness-devopness-4014", "devopness/devopness", 4014)).toEqual([
      { resolved: 1, author: "greptile-apps[bot]", author_kind: "bot" },
      { resolved: 1, author: "jfoliveira", author_kind: "person" },
      { resolved: 1, author: "therealrinku", author_kind: "person" },
    ]);
    expect(await thread("emberjs-ember.js-21881", "emberjs/ember.js", 21881)).toEqual([
      { resolved: 0, author: "copilot-pull-request-reviewer[bot]", author_kind: "bot" },
      { resolved: 0, author: "NullVoxPopuli", author_kind: "person" },
      { resolved: 0, author: "NullVoxPopuli", author_kind: "person" },
    ]);
  });

  test("a recording of the parsed responses, as `bun run record:github` makes it, gives the same texts again", async () => {
    const responses = await recording("emberjs-ember.js-21881");
    const texts = (db: Database) => db.query("SELECT source_id, author, author_kind, body FROM comment ORDER BY source_id").all();
    const { github } = fakeGitHub((request) => responses[request]);
    const recorded = { ...responses };
    const recorder: GitHub = {
      ...github,
      async graphql(query, variables, shape, options) {
        const data = await github.graphql(query, variables, shape, options);
        recorded[`POST /graphql ${JSON.stringify(variables)}`] = { data };
        return data;
      },
    };
    const first = seed("emberjs/ember.js", 21881);
    await pollPullRequests(first, recorder, () => {}, () => 1);
    const replay = fakeGitHub((request) => recorded[request]);
    const second = seed("emberjs/ember.js", 21881);
    await replay.poll(second);
    expect(replay.warnings).toEqual([]);
    expect(texts(second)).toEqual(texts(first));
  });
});

test("a merged PR that Lander links has its merge time, and a merged PR with none, as from before Lander kept it, gets it from the first poll whose read of the PR succeeds, with no new signal, and lander metrics counts it only with its merge time", async () => {
  const responses = await recording("GClunies-lander-29");
  const pull = "GET /repos/GClunies/lander/pulls/29";
  const db = seed("GClunies/lander", 29);
  db.run("DELETE FROM pull_request");
  db.run("UPDATE agent SET harness = 'claude', started_at = ?", [Date.parse("2026-12-10T15:00:00Z")]);
  /** The merged PRs of the agent in `lander metrics` on the days of the PR, with the spread of their time from open to merge, and the note of the merged PRs with no merge time. */
  const metrics = () => {
    const { out } = metricsOf({ db, control: { config: { repos: [], review_queue: { enabled: false, rules: [], only_matching: false } } } }, ["--from", "2026-12-09", "--to", "2026-12-11"], Date.parse("2026-12-12T12:00:00Z"));
    return [row(out, "PRs", "claude", "test").slice(2), out.split("\n").find((line) => line.startsWith("- Merged PRs"))];
  };
  const counted = [["1", "1h 22m", "1h 22m", "1h 22m"], "- Merged PRs with no merge time, which PRs does not count: 0"];
  const github = fakeGitHub((request) => responses[request]);
  await linkPullRequest(db, github.github, () => 1, () => 1, { github_repo: "GClunies/lander", number: 29 });
  const mergedAt = () => db.query<{ merged_at: number | null }, []>("SELECT merged_at FROM pull_request").get()?.merged_at;
  expect(mergedAt()).toBe(Date.parse("2026-12-10T16:26:29Z"));
  expect(metrics()).toEqual(counted);

  await github.poll(db);
  db.run("UPDATE pull_request SET merged_at = NULL");
  expect(metrics()).toEqual([["0", "-", "-", "-"], "- Merged PRs with no merge time, which PRs does not count: 1"]);
  const before = signals(db);
  const failing = fakeGitHub((request) => (request === pull ? undefined : responses[request]));
  await failing.poll(db);
  expect(failing.failures.map(({ read, message }) => ({ read, message }))).toEqual([{ read: "PRs", message: `${pull}: GitHub answered 404.` }]);
  expect(mergedAt()).toBeNull();

  await github.poll(db);
  expect(mergedAt()).toBe(Date.parse("2026-12-10T16:26:29Z"));
  expect(metrics()).toEqual(counted);
  expect(signals(db)).toEqual(before);
  const changes = totalChanges(db);
  await github.poll(db);
  expect(totalChanges(db)).toBe(changes);
});

test("a text that the account of the gh CLI wrote after the start of the agent is a text of the agent", async () => {
  const responses = await recording("GClunies-lander-29");
  const db = seed("GClunies/lander", 29);
  // The PR opened at 15:03:41, and its one comment came at 15:04:08. The agent started between the two.
  db.run("UPDATE agent SET session = 's', block = 'b', folder = '/f', started_at = ?", [Date.parse("2026-12-10T15:04:00Z")]);
  await fakeGitHub((request) => responses[request]).poll(db);
  expect(db.query("SELECT author, posted_at, agent_id FROM comment ORDER BY posted_at").all()).toEqual([
    { author: "GClunies", posted_at: Date.parse("2026-12-10T15:03:41Z"), agent_id: null },
    { author: "GClunies", posted_at: Date.parse("2026-12-10T15:04:08Z"), agent_id: 1 },
  ]);
});

test("a text that the account of the gh CLI wrote on a promotion PR after the start of an agent of a request that the PR carries is a text of that agent", async () => {
  const responses = await recording("GClunies-lander-29");
  const db = seed("GClunies/lander", 29, ["prod"]);
  db.run("UPDATE agent SET session = 's', block = 'b', folder = '/f', started_at = ?", [Date.parse("2026-12-10T15:04:00Z")]);
  db.run("UPDATE pull_request SET role = 'promotion', work_id = NULL, rung_id = (SELECT id FROM rung WHERE name = 'prod')");
  db.run("INSERT INTO promotion_work (pull_request_id, work_id) VALUES (1, 1)");
  await fakeGitHub((request) => responses[request]).poll(db);
  expect(db.query("SELECT author, posted_at, agent_id FROM comment ORDER BY posted_at").all()).toEqual([
    { author: "GClunies", posted_at: Date.parse("2026-12-10T15:03:41Z"), agent_id: null },
    { author: "GClunies", posted_at: Date.parse("2026-12-10T15:04:08Z"), agent_id: 1 },
  ]);
});

test("a text of another account is no text of an agent", async () => {
  const responses = await recording("emberjs-ember.js-21881");
  const db = seed("emberjs/ember.js", 21881);
  db.run("UPDATE agent SET session = 's', block = 'b', folder = '/f', started_at = 0");
  await fakeGitHub((request) => responses[request]).poll(db);
  expect(db.query("SELECT count(*) AS n FROM comment").get()).toEqual({ n: 6 });
  expect(db.query("SELECT count(*) AS n FROM comment WHERE agent_id IS NOT NULL").get()).toEqual({ n: 0 });
});

test("a deployment of the merge commit has the state of its newest status", async () => {
  const responses = await recording("langfuse-langfuse-21876");
  const db = seed("langfuse/langfuse", 21876);
  await fakeGitHub((request) => responses[request]).poll(db);
  expect(db.query("SELECT environment, state, count(*) AS n FROM github_deployment GROUP BY environment, state ORDER BY environment, state").all()).toEqual([
    { environment: "snyk", state: "success", n: 2 },
    { environment: "staging", state: "inactive", n: 5 },
    { environment: "staging", state: "success", n: 1 },
  ]);
  expect(db.query("SELECT DISTINCT commit_sha FROM github_deployment").all()).toEqual([{ commit_sha: "5d5a27a28d8331acc33d43871679b0c13b092f7a" }]);
  expect(signals(db)).toContain("the deployment of 5d5a27a to `staging` succeeded");
  expect(db.query("SELECT DISTINCT step FROM signal WHERE source_id GLOB 'deployment_status:*'").all()).toEqual([{ step: "qa" }]);
});

test("a response that does not fit gives a warning that names the request, and the poll goes on", async () => {
  const responses = await recording("GClunies-lander-29");
  const key = "GET /repos/GClunies/lander/pulls/29/reviews?per_page=100";
  const db = seed("GClunies/lander", 29);
  const github = fakeGitHub((request) => (request === key ? [{ state: "SUPERSEDED" }] : responses[request]));
  const failures: FailedRead[] = [];
  await pollPullRequests(db, github.github, (failure) => failures.push(failure), () => 1);
  expect(failures.map(failureOf)).toMatchObject([{ tracker: "github", source: "GClunies/lander", read: "PRs" }]);
  expect(failures[0]?.error.message).toStartWith(`${key}: the response does not fit its shape.`);
  expect(db.query("SELECT count(*) AS n FROM check_run").get()).toEqual({ n: 4 });
  expect(db.query("SELECT count(*) AS n FROM workflow_run").get()).toEqual({ n: 2 });
});

test("a PR that the cleanup of a failed start removes while telemetry reads its facts gets no facts, and the poll goes on", async () => {
  const responses = await recording("GClunies-lander-29");
  const db = seed("GClunies/lander", 29);
  const github = fakeGitHub((request) => {
    // The start of the agent failed, and its cleanup removes the agent with its work row and its PR while telemetry reads the PR.
    if (request.endsWith("/check-runs?per_page=100")) forgetAgent(db, 1);
    return responses[request];
  });
  await github.poll(db);
  const count = (table: string) => db.query<{ n: number }, []>(`SELECT count(*) AS n FROM ${table}`).get()?.n;
  expect(["pull_request", "check_run", "review", "thread", "comment", "required_check", "workflow_run", "signal"].map(count)).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
  expect(github.warnings).toEqual([]);
});

describe("a finished PR", async () => {
  const responses = await recording("GClunies-lander-29");
  /** The seed with PR 29 stored in the state, in a Repo with the rungs, and with an end of its agent when `ended`. */
  const stored = (state: "open" | "closed" | "merged", { rungs = [], ended = false }: { rungs?: RungName[]; ended?: boolean } = {}) => {
    const db = seed("GClunies/lander", 29, rungs);
    db.run("UPDATE pull_request SET state = ?, head_sha = ?, merge_sha = ?, merged_at = ?, push_runs_read = ?", [state, head, ...(state === "merged" ? [merge, 1, 1] : [null, null, 0])]);
    if (ended) db.run("INSERT INTO agent_end (agent_id, ended_at, reason) VALUES (1, 0, 'upgrade')");
    return db;
  };
  /** The requests of one poll, and whether the poll changed a row. */
  const pollOf = async (db: Database) => {
    const github = fakeGitHub((request) => responses[request]);
    const before = totalChanges(db);
    await github.poll(db);
    return { requests: github.requests.map(({ request }) => request), changed: totalChanges(db) !== before, warnings: github.warnings };
  };
  const every = (await pollOf(stored("open"))).requests;

  test("the poll reads each fact of a PR that is not finished", () => {
    expect(every).toHaveLength(11);
  });

  test.each([
    ["closed", [], "started"],
    ["merged", [], "no-qa-rungs"],
  ] as const)("a %s PR whose agent ended in a Repo with the rungs %j gets no request, and its rows and its stage %s stay", async (state, rungs, kind) => {
    const db = stored(state, { rungs: [...rungs], ended: true });
    expect(stage(readWorkRows(db, 1)).kind).toBe(kind);
    expect(await pollOf(db)).toEqual({ requests: [], changed: false, warnings: [] });
    expect(stage(readWorkRows(db, 1)).kind).toBe(kind);
    expect(db.query("SELECT state FROM pull_request").get()).toEqual({ state });
  });

  test("a landed fix PR whose agent ended gets no request, and nor does the change PR before it", async () => {
    const db = stored("merged", { rungs: ["prod"], ended: true });
    db.run("UPDATE pull_request SET merge_sha = ?", ["c".repeat(40)]);
    db.run(
      "INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state, merge_sha, merged_at, push_runs_read) VALUES (2, 'GClunies/lander', 30, 'fix', 1, 1, ?, 0, 'merged', ?, 1, 1)",
      [head, merge],
    );
    db.run("INSERT INTO deployment (rung_id, commit_sha) VALUES (1, ?)", [merge]);
    db.run("INSERT INTO qa_run (work_id, rung_id, commit_sha, result, reported_at) VALUES (1, 1, ?, 'pass', 0)", [merge]);
    expect(stage(readWorkRows(db, 1)).kind).toBe("landed");
    expect(await pollOf(db)).toEqual({ requests: [], changed: false, warnings: [] });
  });

  test("an open PR whose agent ended keeps each read of an open PR, also of the rules of its base branch", async () => {
    const pull = "GET /repos/GClunies/lander/pulls/29";
    const { merge_commit_sha: _, merged_at: __, ...read } = responses[pull] as Record<string, unknown>;
    const open: Record<string, unknown> = { ...responses, [pull]: { ...read, state: "open", merged: false } };
    const db = stored("open", { ended: true });
    const github = fakeGitHub((request) => open[request]);
    await github.poll(db);
    expect(github.requests.map(({ request }) => request)).toEqual([
      pull,
      `GET /repos/GClunies/lander/git/commits/${head}`,
      `GET /repos/GClunies/lander/commits/${head}/check-runs?per_page=100`,
      "GET /repos/GClunies/lander/rules/branches/main?per_page=100",
      'POST /graphql {"owner":"GClunies","name":"lander","ref":"refs/heads/main"}',
      "GET /repos/GClunies/lander/pulls/29/reviews?per_page=100",
      'POST /graphql {"owner":"GClunies","name":"lander","number":29}',
      `GET /repos/GClunies/lander/actions/runs?head_sha=${head}&per_page=100`,
      `GET /repos/GClunies/lander/deployments?sha=${head}&per_page=100`,
    ]);
  });

  test.each([
    ["a closed PR whose agent runs", () => stored("closed")],
    ["a merged PR whose agent runs in a Repo with no QA rungs", () => stored("merged")],
    ["a promotion PR", () => {
      const db = stored("merged", { rungs: ["prod"], ended: true });
      db.run("UPDATE pull_request SET role = 'promotion', work_id = NULL, rung_id = 1");
      return db;
    }],
  ])("%s keeps each read", async (_, make) => {
    expect((await pollOf(make())).requests).toEqual(every);
  });

  test.each([
    ["a merged PR whose agent ended with no merge time, as from before Lander kept it", () => {
      const db = stored("merged", { ended: true });
      db.run("UPDATE pull_request SET merged_at = NULL");
      return db;
    }],
    ["a merged PR whose agent ended while a check run of its merge commit is queued", () => {
      const db = stored("merged", { ended: true });
      db.run("INSERT INTO check_run (pull_request_id, commit_sha, name, state) VALUES (1, ?, 'checks', 'queued')", [merge]);
      return db;
    }],
    ["a merged PR whose agent ended before the read of the push runs of its merge commit", () => {
      const db = stored("merged", { ended: true });
      db.run("UPDATE pull_request SET push_runs_read = 0");
      return db;
    }],
    ["a merged PR whose agent ended while a workflow run of its merge commit runs", () => {
      const db = stored("merged", { ended: true });
      db.run("INSERT INTO workflow_run (source_id, github_repo, workflow, branch, commit_sha, state) VALUES ('48592765179', 'GClunies/lander', '.github/workflows/ci.yml', 'main', ?, 'running')", [merge]);
      return db;
    }],
  ])("%s keeps each read until a poll reads the merge time and the end of the CI, and then gets no request", async (_, make) => {
    const db = make();
    expect((await pollOf(db)).requests).toEqual(every);
    expect((await pollOf(db)).requests).toEqual([]);
  });

  test("a merged PR whose Issue or request still climbs the rungs keeps each read after its agent ends", async () => {
    const db = stored("merged", { rungs: ["prod"], ended: true });
    expect(stage(readWorkRows(db, 1)).kind).toBe("merged");
    expect((await pollOf(db)).requests).toEqual(every);
  });
});

describe("the PRs of a request", () => {
  const head = "a".repeat(40);
  const repos = [{ name: "data", github: ["acme/data"] }];
  const responses: Record<string, unknown> = {
    "GET /repos/acme/data/pulls?state=all&head=acme%3Alander%2Ffix-the-typo-in-the-readme-rs&per_page=100": [{ number: 7 }],
    "GET /repos/acme/data/pulls/7": {
      html_url: "https://github.com/acme/data/pull/7",
      created_at: "2026-12-10T10:00:00Z",
      title: "Fix the typo in the README",
      body: null,
      state: "open",
      base: { ref: "main" },
      head: { sha: head, ref: "lander/fix-the-typo-in-the-readme-rs", repo: { full_name: "acme/data" } },
      mergeable: true, mergeable_state: "clean",
      merged: false,
    },
    [`GET /repos/acme/data/git/commits/${head}`]: { committer: { date: "2026-12-10T10:00:00Z" } },
  };

  test("telemetry links each PR whose head branch is the branch of the agent of the request, one time", async () => {
    const { db, control } = await scene();
    await startAgent(control, { kind: "request", repo: "data", text: "Fix the typo in the README" });
    const github = fakeGitHub((request) => responses[request]);
    const link = () => linkBranchPullRequests(db, github.github, repos, ({ error }) => github.warnings.push(error.message), () => 2_000);
    expect(stage(readWorkRows(db, 1))).toEqual({ kind: "started", reason: "the agent has opened no PR" });

    await link();
    expect(db.query("SELECT number, role, work_id FROM pull_request").all()).toEqual([{ number: 7, role: "change", work_id: 1 }]);
    expect(stage(readWorkRows(db, 1))).toEqual({ kind: "mergeable", pull_request_id: 1, reason: "waiting for a review" });
    expect(signals(db)).toEqual(["PR 7 is open, with the head commit aaaaaaa"]);

    await link();
    expect(db.query("SELECT count(*) AS n FROM pull_request").get()).toEqual({ n: 1 });
    expect(signals(db)).toEqual(["PR 7 is open, with the head commit aaaaaaa"]);
    expect(github.warnings).toEqual([]);
  });

  test("telemetry links the PRs of a request by the branch that its agent stored at its start, also after the branch prefix of the Repo changed", async () => {
    const { db, configFile, repo, control } = await scene('[agent]\nbranch_prefix = "gclunies/"\n', undefined, ["acme/data"]);
    await startAgent(control, { kind: "request", repo: "data", text: "Fix the typo in the README" });
    await Bun.write(join(repo, ".lander.toml"), 'rungs = []\nbranch_prefix = "feat-"\n');
    const { repos: changed } = await checkConfig(configFile, await Bun.file(configFile).text());
    expect(changed.map(({ branch_prefix }) => branch_prefix)).toEqual(["feat-"]);
    const branch = "gclunies/fix-the-typo-in-the-readme-rs";
    const github = fakeGitHub((request) => {
      if (request === "GET /repos/acme/data/pulls?state=all&head=acme%3Agclunies%2Ffix-the-typo-in-the-readme-rs&per_page=100") return [{ number: 7 }];
      const read = responses[request];
      return request === "GET /repos/acme/data/pulls/7" ? { ...(read as object), head: { sha: head, ref: branch, repo: { full_name: "acme/data" } } } : read;
    });
    await linkBranchPullRequests(db, github.github, changed, ({ error }) => github.warnings.push(error.message), () => 2_000);
    expect(db.query("SELECT number, role, work_id FROM pull_request").all()).toEqual([{ number: 7, role: "change", work_id: 1 }]);
    expect(github.warnings).toEqual([]);
  });

  test("a PR whose work row the cleanup of a failed start removes while telemetry reads the PR gets no row, and the poll goes on", async () => {
    const { db, control } = await scene();
    const { id } = await startAgent(control, { kind: "request", repo: "data", text: "Fix the typo in the README" });
    const github = fakeGitHub((request) => {
      if (request === "GET /repos/acme/data/pulls/7") forgetAgent(db, id);
      return responses[request];
    });
    await linkBranchPullRequests(db, github.github, repos, ({ error }) => github.warnings.push(error.message), () => 2_000);
    expect(db.query("SELECT count(*) AS n FROM pull_request").get()).toEqual({ n: 0 });
    expect(signals(db)).toEqual([]);
    expect(github.warnings).toEqual([]);
  });

  test("telemetry reads the branch of no agent of an Issue, and of no request in a final stage", async () => {
    const { db, control } = await scene();
    await startAgent(control, { kind: "issue", reference: "#14" });
    const request = await startAgent(control, { kind: "request", repo: "data", text: "Fix the typo in the README" });
    expect(db.query("SELECT branch FROM agent ORDER BY id").all()).toEqual([{ branch: "lander/14" }, { branch: "lander/fix-the-typo-in-the-readme-rs" }]);
    // The PR of the request merged in a Repo with no QA rungs, so the request is in a final stage.
    db.run(
      "INSERT INTO pull_request (github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state, merge_sha, push_runs_read) VALUES ('acme/data', 7, 'change', (SELECT id FROM work WHERE agent_id = ?), 0, 'a', 0, 'merged', 'b', 1)",
      [request.id],
    );
    const github = fakeGitHub(() => []);
    await linkBranchPullRequests(db, github.github, repos, ({ error }) => github.warnings.push(error.message), () => 2_000);
    expect(github.requests).toEqual([]);
  });
});
