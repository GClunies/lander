import type { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { z } from "zod";
import { recordMergeableFacts } from "../../src/core/merge.ts";
import { readWorkRows } from "../../src/core/rows.ts";
import { stage } from "../../src/core/stage.ts";
import { fakeGitHub, recording, seed } from "./fake-github.ts";

// devopness/devopness PR 4014, recorded after its merge. Each view shows the PR as GitHub showed it at one time:
// the head commit of that time, the check runs of that commit, and the reviews that were submitted by then.
const repo = "/repos/devopness/devopness";
const first = "2258adcc43386870d2413db4ce750ccff2e28014";
const fourth = "85ae0e92f804b35f44d7c82439f64e63089d8610";
const last = "51aee48f7083a1f0c05b183d7f19be3a9be525cf";
const merge = "2826a8fc7fe36888ed867d0743de049d128f6a22";

test("the stage of a recorded PR goes from open, to a failed required check, to mergeable with a change request, to mergeable with an approval, to merged", async () => {
  const responses = await recording("devopness-devopness-4014");
  const pull = z.looseObject({ head: z.looseObject({}) }).parse(responses[`GET ${repo}/pulls/4014`]);
  const reviews = z.array(z.unknown()).parse(responses[`GET ${repo}/pulls/4014/reviews?per_page=100`]);
  const open = (head: string) => ({ ...pull, state: "open", merged: false, head: { ...pull.head, sha: head } });
  const views: { at: string; view: Record<string, unknown>; stage: ReturnType<typeof stage> }[] = [
    {
      at: "15:08:57, the PR opens before CI starts, and GitHub requires seven checks",
      view: { "pulls/4014": open(first), [`commits/${first}/check-runs?per_page=100`]: { check_runs: [] }, "pulls/4014/reviews?per_page=100": [] },
      stage: {
        kind: "ci",
        failed: false,
        reason: [
          "Validate PR title",
          "Verify Web App CI",
          "Verify build of Docs web app",
          "Verify build of SDK-JS",
          "Verify build of SDK-Python",
          "Verify build of UI-React",
          "Verify sync of package versions",
        ]
          .map((name) => `check \`${name}\` has not started`)
          .join(", ")
          .replace(/^/, "waiting for CI: "),
      },
    },
    {
      at: "15:11:14, three checks of the first commit failed, and GitHub requires one of them",
      view: { "pulls/4014": open(first), "pulls/4014/reviews?per_page=100": [] },
      stage: { kind: "ci", failed: true, reason: "check `Verify Web App CI` failed" },
    },
    {
      at: "15:42:00, each check of the fourth commit passed, and Greptile commented",
      view: { "pulls/4014": open(fourth), "pulls/4014/reviews?per_page=100": reviews.slice(0, 1) },
      stage: { kind: "mergeable", pull_request_id: 1, reason: "waiting for a review" },
    },
    {
      at: "16:02:12, jfoliveira requested changes",
      view: { "pulls/4014": open(fourth), "pulls/4014/reviews?per_page=100": reviews.slice(0, 2) },
      stage: { kind: "mergeable", pull_request_id: 1, reason: "changes requested by jfoliveira" },
    },
    {
      at: "16:25:50, jfoliveira approved the last commit",
      view: { "pulls/4014": open(last) },
      stage: { kind: "mergeable", pull_request_id: 1, reason: "approved by jfoliveira" },
    },
    {
      at: "16:26:05, the PR merged",
      view: {},
      stage: { kind: "merged", next: { pull_request_id: 1, commit: merge, rung: { id: 1, name: "dev" } }, reason: "waiting for dev" },
    },
  ];

  const db = seed("devopness/devopness", 4014, ["dev"]);
  let view: Record<string, unknown> = {};
  const github = fakeGitHub((request) => {
    const path = request.slice(`GET ${repo}/`.length);
    return request.startsWith(`GET ${repo}/`) && Object.hasOwn(view, path) ? view[path] : responses[request];
  });
  const seen = [];
  for (const step of views) {
    view = step.view;
    await github.poll(db);
    const rows = readWorkRows(db, 1);
    seen.push({ at: step.at, stage: rows === undefined ? undefined : stage(rows) });
  }
  expect(seen).toEqual(views.map(({ at, stage }) => ({ at, stage })));
  expect(github.warnings).toEqual([]);
});

const head = "c".repeat(40);
const rules = "GET /repos/acme/data/rules/branches/main?per_page=100";
const protection = 'POST /graphql {"owner":"acme","name":"data","ref":"refs/heads/main"}';
/** A rule of a ruleset of `main` that requires the checks. */
const ruleset = (...checks: string[]) => [{ type: "required_status_checks", parameters: { required_status_checks: checks.map((context) => ({ context, integration_id: 15368 })) } }];
/** The classic branch protection of `main`, which requires the checks. */
const classic = (...checks: string[]) => ({ data: { repository: { ref: { refUpdateRule: { requiredStatusCheckContexts: checks } } } } });

/**
 * GitHub with the PRs of acme/data on the base branch `main`, as `world` gives them at each request: the PRs, the rules of `main` and its
 * classic protection, and the check runs of the head. The PRs have no review and no text.
 */
function rulesGitHub(world: { merged?: boolean; rules?: unknown; protection?: unknown; checks?: unknown[] }) {
  return fakeGitHub((request) => {
    const number = /^(?:GET \/repos\/acme\/data\/pulls\/|POST \/graphql \{"owner":"acme","name":"data","number":)(\d+)/.exec(request)?.[1];
    const pull = { html_url: `https://github.com/acme/data/pull/${number}`, created_at: "2026-12-10T10:00:00Z", title: `PR ${number}`, body: null, base: { ref: "main" }, head: { sha: head, ref: `branch-${number}`, repo: { full_name: "acme/data" } }, mergeable: true, mergeable_state: "clean" };
    const text = { id: `pr${number}`, body: "", createdAt: "2026-12-10T10:00:00Z", viewerDidAuthor: false, author: { login: "bob", __typename: "User" } };
    const answers: Record<string, unknown> = {
      [`GET /repos/acme/data/pulls/${number}`]: world.merged === true ? { ...pull, state: "closed", merged: true, merge_commit_sha: "d".repeat(40) } : { ...pull, state: "open", merged: false },
      [`GET /repos/acme/data/git/commits/${head}`]: { committer: { date: "2026-12-10T10:00:00Z" } },
      [`GET /repos/acme/data/commits/${head}/check-runs?per_page=100`]: { check_runs: world.checks ?? [] },
      [`GET /repos/acme/data/pulls/${number}/reviews?per_page=100`]: [],
      [`POST /graphql {"owner":"acme","name":"data","number":${number}}`]: { data: { repository: { pullRequest: { ...text, comments: { nodes: [] }, reviewThreads: { nodes: [] } } } } },
      [`GET /repos/acme/data/actions/runs?head_sha=${head}&per_page=100`]: { workflow_runs: [] },
      [`GET /repos/acme/data/deployments?sha=${head}&per_page=100`]: [],
      [rules]: world.rules,
      [protection]: world.protection,
    };
    return answers[request];
  });
}

/** A config whose gates have their defaults. */
const config = { repos: [], gates: { each: { merge: undefined, promote_prod: undefined, start_project: undefined, post_review: undefined, end_agent: undefined, close_issue: undefined }, tables: new Map() } };
const required = (db: Database) => db.query("SELECT pull_request_id, name FROM required_check ORDER BY pull_request_id, name").all();

test("each check that a ruleset or the classic branch protection of the base branch requires is a required check of each open PR on the branch before any run of it, and a poll reads the rules of the branch one time", async () => {
  const db = seed("acme/data", 7);
  db.run("INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state) VALUES (2, 'acme/data', 8, 'change', 1, 0, '', 0, 'open')");
  const github = rulesGitHub({ rules: ruleset("checks"), protection: classic("lint") });
  await github.poll(db);
  expect(required(db)).toEqual([
    { pull_request_id: 1, name: "checks" },
    { pull_request_id: 1, name: "lint" },
    { pull_request_id: 2, name: "checks" },
    { pull_request_id: 2, name: "lint" },
  ]);
  expect([rules, protection].map((read) => github.requests.filter(({ request }) => request === read).length)).toEqual([1, 1]);
  expect(github.warnings).toEqual([]);
});

test("an open PR whose base branch requires a check with no run on the head commit waits in CI and gets no mergeable fact, until the check passes", async () => {
  const db = seed("acme/data", 7);
  const world: { rules: unknown; checks: unknown[] } = { rules: ruleset("checks"), checks: [] };
  const github = rulesGitHub(world);
  const mergeableFacts = () => db.query("SELECT fact FROM signal WHERE source_id LIKE 'mergeable:%'").all();
  await github.poll(db);
  recordMergeableFacts(db, config, () => 1);
  expect(stage(readWorkRows(db, 1))).toEqual({ kind: "ci", failed: false, reason: "waiting for CI: check `checks` has not started" });
  expect(mergeableFacts()).toEqual([]);

  world.checks = [{ id: 1, name: "checks", status: "completed", conclusion: "success", html_url: "https://github.com/acme/data/runs/1" }];
  await github.poll(db);
  recordMergeableFacts(db, config, () => 2);
  expect(stage(readWorkRows(db, 1))).toEqual({ kind: "mergeable", pull_request_id: 1, reason: "waiting for a review" });
  expect(mergeableFacts()).toHaveLength(1);
  expect(github.warnings).toEqual([]);
});

test("a check that the rules of the base branch stop requiring stops being a required check, a failed read of the rules keeps the required checks, and a merged PR keeps its required checks with no read", async () => {
  const db = seed("acme/data", 7);
  const world: { merged?: boolean; rules: unknown } = { rules: ruleset("checks", "title") };
  const github = rulesGitHub(world);
  await github.poll(db);
  expect(required(db)).toEqual([{ pull_request_id: 1, name: "checks" }, { pull_request_id: 1, name: "title" }]);

  world.rules = ruleset("checks");
  await github.poll(db);
  expect(required(db)).toEqual([{ pull_request_id: 1, name: "checks" }]);

  world.rules = new Response(null, { status: 500 });
  await github.poll(db);
  expect(required(db)).toEqual([{ pull_request_id: 1, name: "checks" }]);
  expect(github.failures).toMatchObject([{ tracker: "github", source: "acme/data", read: "PRs", message: `${rules}: GitHub answered 500.` }]);

  world.merged = true;
  const before = github.requests.length;
  await github.poll(db);
  expect(github.requests.slice(before).filter(({ request }) => request === rules || request === protection)).toEqual([]);
  expect(required(db)).toEqual([{ pull_request_id: 1, name: "checks" }]);
});

test("the stage of a polled PR follows the last verdict of GitHub on the merge of the PR with its base branch for its head commit, keeps it while GitHub computes it, and the poll that writes a conflict or a base branch that the PR is behind writes its fact, one time for each head commit and verdict", async () => {
  const [h1, h2] = ["1".repeat(40), "2".repeat(40)];
  let pull = { head: h1, mergeable: false as boolean | null, mergeable_state: "dirty" };
  const github = fakeGitHub((request) => {
    const answers: Record<string, unknown> = {
      "GET /repos/acme/data/pulls/7": {
        html_url: "https://github.com/acme/data/pull/7",
        created_at: "2026-12-10T10:00:00Z",
        title: "Fix the race",
        body: null,
        state: "open",
        head: { sha: pull.head, ref: "fix-the-race", repo: { full_name: "acme/data" } },
        base: { ref: "develop" },
        mergeable: pull.mergeable,
        mergeable_state: pull.mergeable_state,
        merged: false,
      },
      [`GET /repos/acme/data/git/commits/${pull.head}`]: { committer: { date: "2026-12-10T10:00:00Z" } },
      [`GET /repos/acme/data/commits/${pull.head}/check-runs?per_page=100`]: { check_runs: [] },
      "GET /repos/acme/data/pulls/7/reviews?per_page=100": [],
      'POST /graphql {"owner":"acme","name":"data","number":7}': {
        data: { repository: { pullRequest: { id: "pr7", body: "", createdAt: "2026-12-10T10:00:00Z", viewerDidAuthor: false, author: null, comments: { nodes: [] }, reviewThreads: { nodes: [] }, commits: { nodes: [] } } } },
      },
      [`GET /repos/acme/data/actions/runs?head_sha=${pull.head}&per_page=100`]: { workflow_runs: [] },
      [`GET /repos/acme/data/deployments?sha=${pull.head}&per_page=100`]: [],
    };
    return answers[request];
  });
  const db = seed("acme/data", 7);
  const signals = () => db.query<{ fact: string }, []>("SELECT fact FROM signal ORDER BY fact").all().map((s) => s.fact);
  const totalChanges = () => db.query<{ n: number }, []>("SELECT total_changes() AS n").get()?.n;
  const verdict = () => db.query("SELECT base_branch, merge_verdict, merge_verdict_sha FROM pull_request").get();
  const at = async (next: Partial<typeof pull>) => {
    pull = { ...pull, ...next };
    await github.poll(db);
    return { verdict: verdict(), stage: stage(readWorkRows(db, 1)).kind };
  };

  const conflict = (head: string) => ({ verdict: { base_branch: "develop", merge_verdict: "conflict", merge_verdict_sha: head }, stage: "conflict" as const });
  const conflictFact = "PR 7 has merge conflicts with develop. Update the branch from origin/develop, resolve the conflicts, run the checks, and push";
  expect(await at({})).toEqual(conflict(h1));
  expect(signals()).toEqual([conflictFact, "PR 7 is open, with the head commit 1111111"]);
  const changes = totalChanges();
  await github.poll(db);
  expect(totalChanges()).toBe(changes);
  // A push, and GitHub computes the verdict of the new head: the PR keeps the verdict of h1, and h2 gets no fact from it.
  expect(await at({ head: h2, mergeable: null, mergeable_state: "unknown" })).toEqual(conflict(h1));
  expect(await at({ mergeable: true, mergeable_state: "unknown" })).toEqual(conflict(h1));
  const signalsOfPush = [conflictFact, "PR 7 is open, with the head commit 1111111", "PR 7 is open, with the head commit 2222222"];
  expect(signals()).toEqual(signalsOfPush);
  expect(await at({ mergeable: false, mergeable_state: "dirty" })).toEqual(conflict(h2));
  expect(await at({ mergeable: true, mergeable_state: "behind" })).toEqual({ verdict: { base_branch: "develop", merge_verdict: "behind", merge_verdict_sha: h2 }, stage: "behind" });
  // Each other known state clears a stored conflict of the same head commit.
  for (const state of ["clean", "blocked", "unstable", "has_hooks"]) {
    expect(await at({ mergeable: false, mergeable_state: "dirty" })).toEqual(conflict(h2));
    expect(await at({ mergeable: true, mergeable_state: state })).toEqual({ verdict: { base_branch: "develop", merge_verdict: "clear", merge_verdict_sha: h2 }, stage: "mergeable" });
  }
  expect(await at({ mergeable: null, mergeable_state: "unknown" })).toEqual({ verdict: { base_branch: "develop", merge_verdict: "clear", merge_verdict_sha: h2 }, stage: "mergeable" });
  // The verdict is no signal of its own: each head commit and verdict that GitHub judged gives one fact, and the push gives its state.
  expect(signals()).toEqual(
    [...signalsOfPush, conflictFact, "PR 7 is behind develop, and the Repo requires an up-to-date branch. Update the branch from origin/develop and push"].toSorted(),
  );
  expect(github.warnings).toEqual([]);
});
