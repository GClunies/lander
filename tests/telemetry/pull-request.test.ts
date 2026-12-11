import type { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { forgetMission } from "../../src/core/mission.ts";
import { readPayloadRows } from "../../src/core/rows.ts";
import { stage } from "../../src/core/stage.ts";
import { linkBranchPullRequests } from "../../src/telemetry/pull-request.ts";
import { fakeGitHub, recording, seed } from "./fake-github.ts";
import { scene, startMission } from "./scene.ts";

const signals = (db: Database) => db.query<{ fact: string }, []>("SELECT fact FROM signal ORDER BY fact").all().map((s) => s.fact);
const totalChanges = (db: Database) => db.query<{ n: number }, []>("SELECT total_changes() AS n").get()?.n;

describe("a poll of GClunies/lander PR 29", async () => {
  const responses = await recording("GClunies-lander-29");
  const db = seed("GClunies/lander", 29);
  const github = fakeGitHub((request) => responses[request]);
  await github.poll(db);

  test("writes the merge with its commit, and the time of the head commit", () => {
    expect(db.query("SELECT state, head_sha, head_committed_at, merge_sha FROM pull_request").get()).toEqual({
      state: "merged",
      head_sha: "da7a11b05b4b023d2af0e92578ff7b4438a3ae0f",
      head_committed_at: Date.parse("2026-12-10T16:25:27Z"),
      merge_sha: "0787d90c5bd8f4b1316f5a9a9e03a83ce1188498",
    });
  });

  test("writes the check runs of the head commit, the workflow runs of the head and the merge, and the comments", () => {
    expect(db.query("SELECT name, state FROM check_run ORDER BY name").all()).toEqual([
      { name: "checks", state: "passed" },
      { name: "title", state: "passed" },
    ]);
    expect(db.query("SELECT workflow, branch, commit_sha, state FROM workflow_run ORDER BY branch").all()).toEqual([
      { workflow: ".github/workflows/ci.yml", branch: "feat/data-model", commit_sha: "da7a11b05b4b023d2af0e92578ff7b4438a3ae0f", state: "passed" },
      { workflow: ".github/workflows/ci.yml", branch: "main", commit_sha: "0787d90c5bd8f4b1316f5a9a9e03a83ce1188498", state: "passed" },
    ]);
    // The body of the PR and one comment on it. The mission of the seed has no start, so no text is a text of a mission.
    expect(db.query("SELECT author, author_kind, pull_request_id, thread_id, mission_id FROM comment").all()).toEqual([
      { author: "GClunies", author_kind: "person", pull_request_id: 1, thread_id: null, mission_id: null },
      { author: "GClunies", author_kind: "person", pull_request_id: 1, thread_id: null, mission_id: null },
    ]);
  });

  test("writes one signal for each change, with a fact for the mission", () => {
    expect(signals(db)).toEqual([
      "GClunies commented on PR 29",
      "PR 29 merged as 0787d90",
      "check `checks` passed on PR 29",
      "check `title` passed on PR 29",
      "workflow `.github/workflows/ci.yml` passed on `feat/data-model` at da7a11b",
      "workflow `.github/workflows/ci.yml` passed on `main` at 0787d90",
    ]);
    expect(github.warnings).toEqual([]);
  });

  test("a second poll sends conditional requests, gets 304 for each GET, and writes nothing", async () => {
    const before = totalChanges(db);
    const first = github.requests.length;
    await github.poll(db);
    const again = github.requests.slice(first);
    expect(again.filter((r) => r.request.startsWith("GET")).map((r) => r.status)).toEqual(Array(8).fill(304));
    expect(again.filter((r) => r.request.startsWith("GET")).every((r) => r.headers["If-None-Match"] !== undefined)).toBe(true);
    expect(totalChanges(db)).toBe(before);
    expect(signals(db)).toHaveLength(6);
  });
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
});

test("a text that the account of the gh CLI wrote after the start of the mission is a text of the mission", async () => {
  const responses = await recording("GClunies-lander-29");
  const db = seed("GClunies/lander", 29);
  // The PR opened at 15:03:41, and its one comment came at 15:04:08. The mission started between the two.
  db.run("UPDATE mission SET session = 's', block = 'b', folder = '/f', started_at = ?", [Date.parse("2026-12-10T15:04:00Z")]);
  await fakeGitHub((request) => responses[request]).poll(db);
  expect(db.query("SELECT author, posted_at, mission_id FROM comment ORDER BY posted_at").all()).toEqual([
    { author: "GClunies", posted_at: Date.parse("2026-12-10T15:03:41Z"), mission_id: null },
    { author: "GClunies", posted_at: Date.parse("2026-12-10T15:04:08Z"), mission_id: 1 },
  ]);
});

test("a text that the account of the gh CLI wrote on a promotion PR after the start of a mission of a payload that the PR carries is a text of that mission", async () => {
  const responses = await recording("GClunies-lander-29");
  const db = seed("GClunies/lander", 29, ["prod"]);
  db.run("UPDATE mission SET session = 's', block = 'b', folder = '/f', started_at = ?", [Date.parse("2026-12-10T15:04:00Z")]);
  db.run("UPDATE pull_request SET role = 'promotion', payload_id = NULL, rung_id = (SELECT id FROM rung WHERE name = 'prod')");
  db.run("INSERT INTO promotion_payload (pull_request_id, payload_id) VALUES (1, 1)");
  await fakeGitHub((request) => responses[request]).poll(db);
  expect(db.query("SELECT author, posted_at, mission_id FROM comment ORDER BY posted_at").all()).toEqual([
    { author: "GClunies", posted_at: Date.parse("2026-12-10T15:03:41Z"), mission_id: null },
    { author: "GClunies", posted_at: Date.parse("2026-12-10T15:04:08Z"), mission_id: 1 },
  ]);
});

test("a text of another account is no text of a mission", async () => {
  const responses = await recording("emberjs-ember.js-21881");
  const db = seed("emberjs/ember.js", 21881);
  db.run("UPDATE mission SET session = 's', block = 'b', folder = '/f', started_at = 0");
  await fakeGitHub((request) => responses[request]).poll(db);
  expect(db.query("SELECT count(*) AS n FROM comment").get()).toEqual({ n: 6 });
  expect(db.query("SELECT count(*) AS n FROM comment WHERE mission_id IS NOT NULL").get()).toEqual({ n: 0 });
});

test("the checks that GitHub requires before the merge are the required checks of the PR", async () => {
  const responses = await recording("emberjs-ember.js-21881");
  const db = seed("emberjs/ember.js", 21881);
  await fakeGitHub((request) => responses[request]).poll(db);
  expect(db.query("SELECT name FROM required_check ORDER BY name").all()).toEqual(
    [
      "tests / Blueprint Tests",
      "tests / Browser Tests (Firefox)",
      "tests / Deprecations as errors",
      "tests / Linting",
      "tests / Node.js Tests",
      "tests / Smoke tests (Full Ember Apps) (classic-basics)",
      "tests / Smoke tests (Full Ember Apps) (embroiderVite-basics)",
      "tests / Smoke tests (Full Ember Apps) (embroiderWebpack-basics)",
      "tests / Type Checking (current version)",
    ].map((name) => ({ name })),
  );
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
});

test("a response that does not fit gives a warning that names the request, and the poll goes on", async () => {
  const responses = await recording("GClunies-lander-29");
  const key = "GET /repos/GClunies/lander/pulls/29/reviews?per_page=100";
  const db = seed("GClunies/lander", 29);
  const github = fakeGitHub((request) => (request === key ? [{ state: "SUPERSEDED" }] : responses[request]));
  await github.poll(db);
  expect(github.warnings).toHaveLength(1);
  expect(github.warnings[0]).toStartWith(`${key}: the response does not fit its shape.`);
  expect(db.query("SELECT count(*) AS n FROM check_run").get()).toEqual({ n: 2 });
  expect(db.query("SELECT count(*) AS n FROM workflow_run").get()).toEqual({ n: 2 });
});

test("a PR that the cleanup of a failed start removes while telemetry reads its facts gets no facts, and the poll goes on", async () => {
  const responses = await recording("GClunies-lander-29");
  const db = seed("GClunies/lander", 29);
  const github = fakeGitHub((request) => {
    // The start of the mission failed, and its cleanup removes the mission with its payload and its PR while telemetry reads the PR.
    if (request.endsWith("/check-runs?per_page=100")) forgetMission(db, 1);
    return responses[request];
  });
  await github.poll(db);
  const count = (table: string) => db.query<{ n: number }, []>(`SELECT count(*) AS n FROM ${table}`).get()?.n;
  expect(["pull_request", "check_run", "review", "thread", "comment", "required_check", "workflow_run", "signal"].map(count)).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
  expect(github.warnings).toEqual([]);
});

describe("the PRs of a payload with no Issue", () => {
  const head = "a".repeat(40);
  const repos = [{ name: "data", github: ["acme/data"] }];
  const responses: Record<string, unknown> = {
    "GET /repos/acme/data/pulls?state=all&head=acme%3Alander%2Ffix-the-typo-in-the-readme-rs&per_page=100": [{ number: 7 }],
    "GET /repos/acme/data/pulls/7": { html_url: "https://github.com/acme/data/pull/7", created_at: "2026-12-10T10:00:00Z", state: "open", head: { sha: head }, merged: false },
    [`GET /repos/acme/data/git/commits/${head}`]: { committer: { date: "2026-12-10T10:00:00Z" } },
  };

  test("telemetry links each PR whose head branch is the branch of the mission of the payload, one time", async () => {
    const { db, control } = await scene();
    await startMission(control, { kind: "request", repo: "data", text: "Fix the typo in the README" }, "manual");
    const github = fakeGitHub((request) => responses[request]);
    const link = () => linkBranchPullRequests(db, github.github, repos, (message) => github.warnings.push(message), () => 2_000);
    expect(stage(readPayloadRows(db, 1))).toEqual({ kind: "working", reason: "no PR yet" });

    await link();
    expect(db.query("SELECT number, role, payload_id FROM pull_request").all()).toEqual([{ number: 7, role: "change", payload_id: 1 }]);
    expect(stage(readPayloadRows(db, 1))).toEqual({ kind: "mergeable", pull_request_id: 1, reason: "waiting for a review" });
    expect(signals(db)).toEqual(["PR 7 is open, with the head commit aaaaaaa"]);

    await link();
    expect(db.query("SELECT count(*) AS n FROM pull_request").get()).toEqual({ n: 1 });
    expect(signals(db)).toEqual(["PR 7 is open, with the head commit aaaaaaa"]);
    expect(github.warnings).toEqual([]);
  });

  test("a PR whose payload the cleanup of a failed start removes while telemetry reads the PR gets no row, and the poll goes on", async () => {
    const { db, control } = await scene();
    const { id } = await startMission(control, { kind: "request", repo: "data", text: "Fix the typo in the README" }, "manual");
    const github = fakeGitHub((request) => {
      if (request === "GET /repos/acme/data/pulls/7") forgetMission(db, id);
      return responses[request];
    });
    await linkBranchPullRequests(db, github.github, repos, (message) => github.warnings.push(message), () => 2_000);
    expect(db.query("SELECT count(*) AS n FROM pull_request").get()).toEqual({ n: 0 });
    expect(signals(db)).toEqual([]);
    expect(github.warnings).toEqual([]);
  });

  test("telemetry reads the branch of no payload with an Issue, and of no payload in a final stage", async () => {
    const { db, control } = await scene();
    await startMission(control, { kind: "issue", reference: "#14" }, "manual");
    const request = await startMission(control, { kind: "request", repo: "data", text: "Fix the typo in the README" }, "manual");
    expect(db.query("SELECT branch FROM mission ORDER BY id").all()).toEqual([{ branch: "lander/14" }, { branch: "lander/fix-the-typo-in-the-readme-rs" }]);
    // The PR of the request merged in a Repo with no QA rungs, so the payload of the request is in a final stage.
    db.run(
      "INSERT INTO pull_request (github_repo, number, role, payload_id, opened_at, head_sha, head_committed_at, state, merge_sha) VALUES ('acme/data', 7, 'change', (SELECT id FROM payload WHERE mission_id = ?), 0, 'a', 0, 'merged', 'b')",
      [request.id],
    );
    const github = fakeGitHub(() => []);
    await linkBranchPullRequests(db, github.github, repos, (message) => github.warnings.push(message), () => 2_000);
    expect(github.requests).toEqual([]);
  });
});
