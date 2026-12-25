import type { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { recordMergeableFacts } from "../../src/core/merge.ts";
import { forgetAgent } from "../../src/core/agent.ts";
import { readWorkRows } from "../../src/core/rows.ts";
import { stage } from "../../src/core/stage.ts";
import { readWork } from "../../src/core/work.ts";
import { prepareAgent } from "../../src/telemetry/agent.ts";
import type { GitHub } from "../../src/telemetry/github.ts";
import { linkBranchPullRequests, linkPullRequest, pollPullRequests } from "../../src/telemetry/pull-request.ts";
import type { FailedRead } from "../../src/telemetry/process/background.ts";
import { failureOf, fakeGitHub, recording, seed } from "./fake-github.ts";
import { held, madeIn, pendingSessions, scene, settled, startAgent } from "./scene.ts";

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
    // The body of the PR and one comment on it. The agent of the seed has no start, so no text is a text of an agent.
    expect(db.query("SELECT author, author_kind, pull_request_id, thread_id, agent_id FROM comment").all()).toEqual([
      { author: "GClunies", author_kind: "person", pull_request_id: 1, thread_id: null, agent_id: null },
      { author: "GClunies", author_kind: "person", pull_request_id: 1, thread_id: null, agent_id: null },
    ]);
  });

  test("writes one signal for each change, with a fact for the agent", () => {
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

  test("a recording of the parsed responses, as `bun run record:github` makes it, gives the same texts again", async () => {
    const responses = await recording("emberjs-ember.js-21881");
    const texts = (db: Database) => db.query("SELECT source_id, author, author_kind, body FROM comment ORDER BY source_id").all();
    const { github } = fakeGitHub((request) => responses[request]);
    const recorded = { ...responses };
    const recorder: GitHub = {
      get: github.get,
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
  const failures: FailedRead[] = [];
  await pollPullRequests(db, github.github, (failure) => failures.push(failure), () => 1);
  expect(failures.map(failureOf)).toMatchObject([{ tracker: "github", source: "GClunies/lander", read: "PRs" }]);
  expect(failures[0]?.error.message).toStartWith(`${key}: the response does not fit its shape.`);
  expect(db.query("SELECT count(*) AS n FROM check_run").get()).toEqual({ n: 2 });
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
      head: { sha: head, ref: "lander/fix-the-typo-in-the-readme-rs", repo: { full_name: "acme/data" } },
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
      "INSERT INTO pull_request (github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state, merge_sha) VALUES ('acme/data', 7, 'change', (SELECT id FROM work WHERE agent_id = ?), 0, 'a', 0, 'merged', 'b')",
      [request.id],
    );
    const github = fakeGitHub(() => []);
    await linkBranchPullRequests(db, github.github, repos, ({ error }) => github.warnings.push(error.message), () => 2_000);
    expect(github.requests).toEqual([]);
  });
});

describe("the PR that a start for a PR names", () => {
  const head = "a".repeat(40);
  const merge = "b".repeat(40);
  /** A rung whose promotion is a PR from `develop` to `main`. */
  const promotedByPull = '[[rungs]]\nname = "prod"\nlive = [{ kind = "branch", branch = "main" }]\npromote = { kind = "pull_request", from = "develop", to = "main" }\n';

  /** The PR 7 of acme/data as GitHub gives it, open with its head branch in the fork bob/data, with the changes of `pull`. */
  function pull7(pull: Record<string, unknown> = {}) {
    return {
      html_url: "https://github.com/acme/data/pull/7",
      created_at: "2026-12-10T10:00:00Z",
      title: "Fix the migration race",
      body: "Run each migration in one transaction.",
      state: "open",
      head: { sha: head, ref: "fix-migration-race", repo: { full_name: "bob/data" } },
      merged: false,
      ...pull,
    };
  }

  const text = (id: string, body: string) => ({ id, body, createdAt: "2026-12-10T10:05:00Z", viewerDidAuthor: false, author: { login: "carol", __typename: "User" } });
  const failed = { id: 1, name: "test", status: "completed", conclusion: "failure", html_url: "https://github.com/acme/data/runs/1" };
  const thread = (isResolved: boolean) => ({
    id: "t1",
    isResolved,
    comments: { nodes: [{ ...text("c1", "Why one transaction?"), url: "https://github.com/acme/data/pull/7#discussion_r1", updatedAt: "2026-12-10T10:05:00Z" }] },
  });

  /**
   * GitHub with the PR 7 of acme/data as `world` gives it at each request: the PR, the check runs and the review threads of its head, and
   * the numbers of the open PRs from `develop` to `main`. GitHub matches the names of repositories in any case.
   */
  function pullGitHub(world: { pull: unknown; checks?: unknown[]; threads?: unknown[]; promotions?: number[] }) {
    return fakeGitHub((request) => {
      const answers: Record<string, unknown> = {
        "get /repos/acme/data/pulls/7": world.pull,
        [`get /repos/acme/data/git/commits/${head}`]: { committer: { date: "2026-12-10T10:00:00Z" } },
        "get /repos/acme/data/pulls?state=open&head=acme%3adevelop&base=main&per_page=100": (world.promotions ?? []).map((number) => ({ number })),
        [`get /repos/acme/data/commits/${head}/check-runs?per_page=100`]: { check_runs: world.checks ?? [] },
        "get /repos/acme/data/pulls/7/reviews?per_page=100": [],
        'post /graphql {"owner":"acme","name":"data","number":7}': {
          data: { repository: { pullRequest: { ...text("pr7", "Run each migration in one transaction."), comments: { nodes: [] }, reviewThreads: { nodes: world.threads ?? [] }, commits: { nodes: [] } } } },
        },
        [`get /repos/acme/data/actions/runs?head_sha=${head}&per_page=100`]: { workflow_runs: [] },
        [`get /repos/acme/data/deployments?sha=${head}&per_page=100`]: [],
      };
      return answers[request.toLowerCase()];
    });
  }

  test("a start for a PR writes the work row with the PR as its change PR and the facts of its head, gives the PR in the first prompt, and each poll follows the PR", async () => {
    const world = { pull: pull7() as unknown, checks: [failed], threads: [thread(false)] };
    const github = pullGitHub(world);
    const { db, starts, control } = await scene("", "rungs = []\n", ["Acme/Data"]);
    const { id } = await startAgent({ ...control, github: github.github }, { kind: "pull_request", reference: "https://github.com/acme/data/pull/7" });

    // A PR has no tab name, so Rex shows the title of the harness.
    expect(starts[0]).not.toHaveProperty("tabName");
    const folder = starts[0]?.folder ?? "";
    expect(folder.endsWith("/worktrees/data/pr-acme-data-7")).toBe(true);
    expect((await Bun.$`git -C ${folder} branch --show-current`.text()).trim()).toBe("lander/pr-acme-data-7");
    // The rules after the PR are those of each agent.
    expect(starts[0]?.prompt.split("\n").slice(0, 10)).toEqual([
      "Your PR is Acme/Data#7 of the Repo data: Fix the migration race",
      "https://github.com/acme/data/pull/7",
      "",
      "Run each migration in one transaction.",
      "",
      "The PR is done when its change does what its title and body ask.",
      "Lander follows this PR. Its head branch is `fix-migration-race` of the GitHub repository bob/data. Bring that branch into your worktree, and push each change of the PR to it. Open no new PR for this change.",
      "Lander follows another PR for this work, for example a fix PR, only when its head branch is `lander/pr-acme-data-7`, the branch of your worktree. Open each other PR from that branch.",
      "",
      "Only signals from GitHub and Linear move an Issue or request to its next stage. You cannot mark it merged, deployed, or landed. Lander delivers each new signal to you as one line with the ID of the signal, the fact, and a link, for example: [signal 7] check `test` failed on PR 12: https://github.com/acme/data/pull/12. A line that ends with (can be a repeat: telemetry stopped during its delivery) can give a fact that you got before.",
    ]);
    // A PR has no acceptance criteria to owe, so its agent gets no rule that it owes each Issue.
    expect(starts[0]?.prompt).not.toContain("You owe each Issue");
    expect(db.query("SELECT id, agent_id, issue_id, request FROM work").all()).toEqual([{ id: 1, agent_id: id, issue_id: null, request: "Acme/Data#7 Fix the migration race" }]);
    // The work row and the PR row have the name of the GitHub repository as the config gives it, as the PRs of the branch of an agent have.
    expect(db.query("SELECT id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state, merge_sha FROM pull_request").all()).toEqual([
      { id: 1, github_repo: "Acme/Data", number: 7, role: "change", work_id: 1, opened_at: Date.parse("2026-12-10T10:00:00Z"), head_sha: head, head_committed_at: Date.parse("2026-12-10T10:00:00Z"), state: "open", merge_sha: null },
    ]);
    // The facts of the head come with the row, each observed at the start, so the agent gets each one, and no reconcile before the
    // first poll finds the PR mergeable.
    expect(db.query("SELECT source_id, observed_at, pull_request_id, fact FROM signal ORDER BY id").all()).toEqual([
      { source_id: `pull_request:Acme/Data#7:open:${head}`, observed_at: 1_000, pull_request_id: 1, fact: "PR 7 is open, with the head commit aaaaaaa" },
      { source_id: "check_run:1:failed", observed_at: 1_000, pull_request_id: 1, fact: "check `test` failed on PR 7" },
      { source_id: "thread:t1:open:1", observed_at: 1_000, pull_request_id: 1, fact: "a review thread on PR 7 is open" },
      { source_id: "comment:c1:2026-12-10T10:05:00Z", observed_at: 1_000, pull_request_id: 1, fact: "carol commented in a review thread on PR 7" },
    ]);
    expect(stage(readWorkRows(db, 1)).kind).toBe("ci");
    recordMergeableFacts(db, control.config, () => 1_500);
    expect(db.query("SELECT count(*) AS n FROM signal").get()).toEqual({ n: 4 });
    // A Tracker gives the name of the repository in another case, and the PR keeps its one row.
    await linkPullRequest(db, github.github, () => 1_500, () => 1, { github_repo: "acme/data", number: 7 });
    expect(db.query("SELECT count(*) AS n FROM pull_request").get()).toEqual({ n: 1 });

    world.checks = [{ ...failed, id: 2, conclusion: "success" }];
    world.threads = [thread(true)];
    await pollPullRequests(db, github.github, () => undefined, () => 2_000);
    recordMergeableFacts(db, control.config, () => 2_000);
    expect(db.query("SELECT fact FROM signal WHERE observed_at = 2000 ORDER BY id").all()).toEqual([
      { fact: "check `test` passed on PR 7" },
      { fact: "a review thread on PR 7 is resolved" },
      { fact: "PR 7 is mergeable: CI passed, and each review thread has an answer. Ask the user whether to turn on auto-merge, with the answers this PR only, every PR of this Repo, and no, then record the answer with `lander merge answer https://github.com/Acme/Data/pull/7 pr|repo|no`" },
    ]);

    world.pull = pull7({ state: "closed", merged: true, merge_commit_sha: merge });
    await pollPullRequests(db, github.github, () => undefined, () => 3_000);
    expect(db.query("SELECT fact FROM signal WHERE observed_at = 3000").all()).toEqual([{ fact: "PR 7 merged as bbbbbbb" }]);
    expect(readWork(db, control.config).requests.map(({ stage }) => stage.kind)).toEqual(["no-qa-rungs"]);
  });

  test("a start for a PR fails with the reason and opens no tab for a text that is no PR, a PR of no Repo, a PR that Lander follows, a closed or merged PR, a PR with no head repository, and a promotion PR", async () => {
    const world: { pull: unknown; promotions: number[] } = { pull: pull7(), promotions: [] };
    const scened = await scene("", promotedByPull, ["acme/data"]);
    const { db, starts } = scened;
    const control = { ...scened.control, github: pullGitHub(world).github };
    const failure = (reference: string) => startAgent(control, { kind: "pull_request", reference }).then(() => "started", (error: Error) => error.message);

    expect(await failure("the export PR")).toBe("the export PR is not a PR. Give a URL of a PR, or owner/name#12.");
    expect(await failure("acme/web#7")).toBe("No Repo of config.toml has the GitHub repository acme/web. An agent works in the folder of a Repo.");
    world.pull = pull7({ state: "closed" });
    expect(await failure("acme/data#7")).toBe("acme/data#7 is closed. An agent takes over only an open PR.");
    world.pull = pull7({ state: "closed", merged: true, merge_commit_sha: merge });
    expect(await failure("acme/data#7")).toBe("acme/data#7 is merged. An agent takes over only an open PR.");
    world.pull = pull7({ head: { sha: head, ref: "fix-migration-race", repo: null } });
    expect(await failure("acme/data#7")).toBe("GitHub gives no head repository for acme/data#7, for example after its fork was deleted, so an agent cannot push to its head branch.");
    world.pull = pull7({ head: { sha: head, ref: "develop", repo: { full_name: "acme/data" } } });
    world.promotions = [7];
    expect(await failure("acme/data#7")).toBe("acme/data#7 is a promotion PR to the rung prod. Lander follows each promotion PR itself, so an agent does not take it over.");
    db.run("INSERT INTO agent (id, repo_id, harness) VALUES (9, 1, 'fake')");
    db.run("INSERT INTO work (id, agent_id, request) VALUES (9, 9, 'Fix it')");
    db.run("INSERT INTO pull_request (github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state) VALUES ('ACME/data', 7, 'change', 9, 0, '', 0, 'open')");
    world.pull = pull7();
    expect(await failure("acme/data#7")).toBe("Lander follows acme/data#7 already.");
    expect(starts).toEqual([]);
    expect(db.query("SELECT id FROM agent").all()).toEqual([{ id: 9 }]);
  });

  test("a start for a PR that a Tracker links to another Issue, in another case, after the checks of the start fails with the reason, and makes no worktree, branch, tab, or row", async () => {
    const github = pullGitHub({ pull: pull7() });
    const { repo, db, starts, openTabs, control } = await scene("", "rungs = []\n", ["acme/data"]);
    const prepared = await prepareAgent({ ...control, github: github.github }, { kind: "pull_request", reference: "acme/data#7" });
    db.run("INSERT INTO agent (id, repo_id, harness) VALUES (9, 1, 'fake')");
    db.run("INSERT INTO work (id, agent_id, issue_id) VALUES (9, 9, 1)");
    await linkPullRequest(db, github.github, () => 900, () => 9, { github_repo: "Acme/Data", number: 7 });

    expect(await prepared.start().then(() => "started", (error: Error) => error.message)).toBe("Lander follows acme/data#7 already.");
    expect(db.query("SELECT id FROM work").all()).toEqual([{ id: 9 }]);
    expect(db.query("SELECT github_repo, number, work_id FROM pull_request").all()).toEqual([{ github_repo: "Acme/Data", number: 7, work_id: 9 }]);
    expect(db.query("SELECT id FROM agent").all()).toEqual([{ id: 9 }]);
    expect({ starts: starts.length, tabs: openTabs(), made: await madeIn(repo) }).toEqual({ starts: 0, tabs: [], made: { worktrees: 0, branches: [] } });
  });

  test("two takeovers of one PR whose Repos name its repository in two cases give one tab and one takeover, and the second says that a takeover is in progress", async () => {
    const github = pullGitHub({ pull: pull7() }).github;
    const { repo, db, starts, openTabs, control } = await scene("", "rungs = []\n", ["Acme/Data"]);
    const lower = { ...control, github, config: { ...control.config, repos: control.config.repos.map((r) => ({ ...r, github: ["acme/data"] })) } };
    const holding = held({ ...control, github });
    const [first, second] = await Promise.all([prepareAgent(holding.control, { kind: "pull_request", reference: "Acme/Data#7" }), prepareAgent(lower, { kind: "pull_request", reference: "acme/data#7" })]);
    const started = first.start();
    expect(await second.start().then(() => "started", (error: Error) => error.message)).toBe("A takeover of acme/data#7 is in progress. Try again when it ends.");
    expect(starts).toEqual([]);
    holding.release();
    const { id } = await settled(started);
    expect([db.query("SELECT agent_id, request FROM work").all(), db.query("SELECT github_repo, number FROM pull_request").all()]).toEqual([[{ agent_id: id, request: "Acme/Data#7 Fix the migration race" }], [{ github_repo: "Acme/Data", number: 7 }]]);
    expect({ tabs: openTabs().length, made: await madeIn(repo), claims: db.query("SELECT * FROM takeover_claim").all() }).toEqual({ tabs: 1, made: { worktrees: 1, branches: ["lander/pr-acme-data-7"] }, claims: [] });
  });

  test("a takeover whose PR a Tracker links after the claim and before the write keeps that link, closes its tab, and writes no agent", async () => {
    const github = pullGitHub({ pull: pull7() }).github;
    const { db, starts, openTabs, control } = await scene("", "rungs = []\n", ["acme/data"]);
    const holding = held(pendingSessions({ ...control, github }));
    const started = (await prepareAgent(holding.control, { kind: "pull_request", reference: "acme/data#7" })).start();
    expect(holding.checks()).toBe(1);
    db.exec("INSERT INTO agent (id, repo_id, harness) VALUES (9, 1, 'fake'); INSERT INTO work (id, agent_id, issue_id) VALUES (9, 9, 1)");
    await linkPullRequest(db, github, () => 900, () => 9, { github_repo: "Acme/Data", number: 7 });
    holding.release();
    expect(await started.then(() => "started", (error: Error) => error.message)).toBe("Lander follows acme/data#7 already.");
    const after = { links: db.query("SELECT github_repo, number, work_id FROM pull_request").all(), starts: starts.length, tabs: openTabs(), agents: db.query("SELECT id FROM agent").all(), claims: db.query("SELECT * FROM takeover_claim").all() };
    expect(after).toEqual({ links: [{ github_repo: "Acme/Data", number: 7, work_id: 9 }], starts: 1, tabs: [], agents: [{ id: 9 }], claims: [] });
  });
});
