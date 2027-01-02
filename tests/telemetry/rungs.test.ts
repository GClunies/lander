import { expect, test } from "bun:test";
import { forgetAgent } from "../../src/core/agent.ts";
import { sayPromoteYes } from "../../src/core/promote.ts";
import { readIssueDetail, readWork } from "../../src/core/work.ts";
import { pollPullRequests } from "../../src/telemetry/pull-request/pull-request.ts";
import { pollRungs } from "../../src/telemetry/rungs.ts";
import { superviseAgents } from "../../src/telemetry/supervise.ts";
import { fakeGitHub } from "./fake-github.ts";
import { noStop, scene, startAgent } from "./scene.ts";

/** The rungs of the Crexi data repo, as docs/configuration.md gives them: `develop` deploys to dev, and a PR from `develop` to `main` promotes to prod. */
const crexiRungs = `[[rungs]]
name = "dev"
live = [
  { kind = "branch", branch = "develop" },
  { kind = "workflow", workflow = "deploy.yml", branch = "develop" },
]
promote = { kind = "none" }

[[rungs]]
name = "prod"
live = [
  { kind = "branch", branch = "main" },
  { kind = "workflow", workflow = "deploy.yml", branch = "main" },
]
promote = { kind = "pull_request", from = "develop", to = "main" }
`;

const sha = (letter: string) => letter.repeat(40);
const repo = "/repos/acme/data";

/** A PR of acme/data as GitHub gives it: open, or merged as its merge commit. */
type Pull = { number: number; head: string; created_at: string; merged?: string };

/**
 * A made-up GitHub for acme/data. Each branch is its history, oldest commit first. A compare of a commit with a branch or a commit says
 * "ahead" when the history of the second one holds the first one. A request that the world does not answer gets 404.
 */
function acmeData() {
  const world = {
    branches: { develop: [sha("0")], main: [sha("0")] } as Record<string, string[]>,
    pulls: new Map<number, Pull>(),
    /** The open PRs from `develop` to `main`. */
    promotions: [] as number[],
    /** The head commits of the passed runs of deploy.yml on each branch, newest first. */
    deploys: { develop: [] as string[], main: [] as string[] } as Record<string, string[]>,
    checks: new Map<string, { name: string; state: "success" }[]>(),
    reviews: new Map<number, { login: string; state: "APPROVED" }[]>(),
  };
  const historyOf = (ref: string) =>
    world.branches[ref] ??
    Object.values(world.branches)
      .map((commits) => commits.slice(0, commits.indexOf(ref) + 1))
      .find((commits) => commits.length > 0) ??
    [];
  const answers: [RegExp, (...groups: string[]) => unknown][] = [
    [/^GET \/repos\/acme\/data\/pulls\/(\d+)$/, (n) => {
      const pull = world.pulls.get(Number(n));
      if (pull === undefined) return undefined;
      const fields = { html_url: `https://github.com/acme/data/pull/${n}`, created_at: pull.created_at, title: `PR ${n}`, body: null, base: { ref: "main" }, head: { sha: pull.head, ref: `branch-${n}`, repo: { full_name: "acme/data" } } };
      return pull.merged === undefined ? { ...fields, state: "open", merged: false, mergeable: true, mergeable_state: "clean" } : { ...fields, state: "closed", merged: true, merge_commit_sha: pull.merged, merged_at: "2026-12-10T11:00:00Z", mergeable: null, mergeable_state: "unknown" };
    }],
    [/^GET \/repos\/acme\/data\/git\/commits\/(\w+)$/, () => ({ committer: { date: "2026-12-10T09:00:00Z" } })],
    [/^GET \/repos\/acme\/data\/commits\/(\w+)\/check-runs\?per_page=100$/, (commit) => ({
      check_runs: (world.checks.get(commit) ?? []).map(({ name }, id) => ({ id: id + 1, name, status: "completed", conclusion: "success", html_url: `https://github.com/acme/data/runs/${id + 1}` })),
    })],
    [/^GET \/repos\/acme\/data\/pulls\/(\d+)\/reviews\?per_page=100$/, (n) =>
      (world.reviews.get(Number(n)) ?? []).map(({ login, state }, id) => ({
        node_id: `review-${n}-${id}`,
        user: { login, type: "User" },
        state,
        submitted_at: "2026-12-10T10:00:00Z",
        html_url: `https://github.com/acme/data/pull/${n}#review-${id}`,
      })),
    ],
    [/^POST \/graphql \{"owner":"acme","name":"data","number":\d+\}$/, () => {
      const author = { login: "GClunies", __typename: "User" };
      const pullRequest = { id: "pr", body: "", createdAt: "2026-12-10T09:00:00Z", viewerDidAuthor: true, author, comments: { nodes: [] }, reviewThreads: { nodes: [] } };
      return { data: { repository: { pullRequest } } };
    }],
    [/^GET \/repos\/acme\/data\/actions\/runs\?head_sha=\w+(?:&event=push)?&per_page=100$/, () => ({ workflow_runs: [] })],
    [/^GET \/repos\/acme\/data\/deployments\?sha=\w+&per_page=100$/, () => []],
    [/^GET \/repos\/acme\/data\/compare\/(\w+)\.\.\.(\w+)\?per_page=1$/, (commit, ref) => {
      const history = historyOf(ref);
      return { status: history.at(-1) === commit ? "identical" : history.includes(commit) ? "ahead" : "diverged" };
    }],
    [/^GET \/repos\/acme\/data\/actions\/workflows\/deploy\.yml\/runs\?branch=(\w+)&status=success&per_page=1$/, (branch) => ({
      workflow_runs: (world.deploys[branch] ?? []).slice(0, 1).map((head, id) => ({
        id: id + 1,
        path: ".github/workflows/deploy.yml",
        event: "push",
        head_branch: branch,
        head_sha: head,
        status: "completed",
        conclusion: "success",
        run_attempt: 1,
        html_url: `https://github.com/acme/data/actions/runs/${id + 1}`,
      })),
    })],
    [/^GET \/repos\/acme\/data\/pulls\?state=open&head=acme%3Adevelop&base=main&per_page=100$/, () => world.promotions.map((number) => ({ number }))],
    [/^GET \/repos\/acme\/data\/pulls\/(\d+)\/commits\?per_page=100&page=1$/, (n) => {
      const pull = world.pulls.get(Number(n));
      return pull === undefined ? undefined : world.branches.develop?.filter((commit) => !historyOf("main").includes(commit) && historyOf(pull.head).includes(commit)).map((commit) => ({ sha: commit }));
    }],
  ];
  const github = fakeGitHub((request) => {
    for (const [pattern, answer] of answers) {
      const match = pattern.exec(request);
      if (match !== null) return answer(...match.slice(1));
    }
    return undefined;
  });
  return { world, github };
}

async function until(done: () => boolean): Promise<void> {
  for (const deadline = Date.now() + 5_000; !done(); await Bun.sleep(5)) {
    if (Date.now() > deadline) throw new Error("The condition did not hold in 5 seconds.");
  }
}

/** The Crexi data repo with the agent of #14, its merged PR 12 in acme/data, and telemetry that polls the made-up GitHub and supervises the agent. */
async function crexiData() {
  const scenery = await scene("", crexiRungs);
  const { world, github } = acmeData();
  const { id, agent } = await startAgent(scenery.control, { kind: "issue", reference: "#14" });
  const merge = sha("a");
  world.pulls.set(12, { number: 12, head: sha("1"), created_at: "2026-12-10T09:00:00Z", merged: merge });
  world.branches.develop?.push(merge);
  scenery.db.run(
    "INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state) VALUES (1, 'acme/data', 12, 'change', (SELECT id FROM work WHERE agent_id = ?), 1500, ?, 1500, 'open')",
    [id, sha("1")],
  );
  const warnings: string[] = [];
  const telemetry = superviseAgents(scenery.control, (message) => warnings.push(message), undefined, true, () => undefined, async () => undefined);
  /** The time of the next poll. */
  const clock = { now: 2_000 };
  /** One poll of telemetry: the PRs, then the rungs, then a reconcile that writes the facts and delivers them. */
  const poll = async () => {
    await pollPullRequests(scenery.db, github.github, ({ error }) => warnings.push(error.message), () => clock.now);
    await pollRungs(scenery.db, github.github, scenery.control.config, ({ error }) => warnings.push(error.message), () => clock.now, noStop);
    telemetry.reconcile();
    await Bun.sleep(30);
  };
  const stageOf = () => readWork(scenery.db, scenery.control.config).issues.find((issue) => issue.key === "#14")?.stage;
  const facts = () => scenery.fake.prompts(agent.session).slice(1);
  const message = (source: string, fact: string, action: string, pr: number) => {
    const signal = scenery.db.query<{ id: number }, [string]>("SELECT id FROM signal WHERE source_id = ?").get(source);
    return [
      "[Lander] Automatic message, not from the user.",
      "",
      `Signal ${signal?.id} from Lander, for #14: ${fact}.`,
      `Do: ${action}.`,
      `Link: https://github.com/acme/data/pull/${pr}`,
    ].join("\n");
  };
  return { ...scenery, world, github, id, agent, merge, warnings, telemetry, clock, poll, stageOf, facts, message };
}

test("a merge commit that waits for a rung gets the fact that it is still not live after each 30 minutes, from the merge for dev and from the approval of the promotion PR for prod, and the facts change no age and each one shows in the detail", async () => {
  const { db, world, merge, clock, poll, stageOf, facts, message, warnings, telemetry, control } = await crexiData();
  const minutes = (n: number) => n * 60_000;
  const waits = () => db.query<{ source_id: string }, []>("SELECT source_id FROM signal WHERE source_id LIKE 'wait:%' ORDER BY id").all().map(({ source_id }) => source_id);
  const stillNot = (rung: string, after: number) => `the merge commit aaaaaaa of PR 12 is still not live on ${rung} after ${after} minutes`;
  const notLive = (rung: string, after: number) => message(`wait:${rung === "dev" ? 1 : 2}:${merge}:${after / 30}`, stillNot(rung, after), "Check why, and tell the user only when something looks wrong", 12);
  const age = () => readWork(db, control.config).issues.find((issue) => issue.key === "#14")?.changed_at;
  const waitLines = () => readIssueDetail(db, control.config, 1).signals.map(({ fact }) => fact).filter((fact) => fact.includes("is still not live"));

  // Telemetry sees the merge of PR 12 at 07:00, and the wait for dev starts then.
  const merged = Date.parse("2026-12-10T07:00:00Z");
  clock.now = merged;
  await poll();
  clock.now = merged + minutes(30) - 1;
  await poll();
  expect(waits()).toEqual([]);
  clock.now = merged + minutes(30);
  await poll();
  clock.now = merged + minutes(45);
  await poll();
  await until(() => facts().includes(notLive("dev", 30)));
  expect(waits()).toEqual([`wait:1:${merge}:1`]);
  clock.now = merged + minutes(60);
  await poll();
  await until(() => facts().includes(notLive("dev", 60)));
  expect(waits()).toEqual([`wait:1:${merge}:1`, `wait:1:${merge}:2`]);
  // The age of #14 counts from the merge, and the detail shows each fact of the wait for dev.
  expect(age()).toBe(merged);
  expect(waitLines()).toEqual([stillNot("dev", 30), stillNot("dev", 60)]);

  // The deploy workflow of develop passed, so the commit is live on dev, and the facts of the wait for dev stop.
  world.deploys.develop?.unshift(merge);
  clock.now = merged + minutes(95);
  await poll();
  await until(() => facts().some((fact) => fact.includes("the merge commit aaaaaaa of PR 12 is live on dev.")));
  clock.now = merged + minutes(125);
  await poll();
  expect(waits()).toEqual([`wait:1:${merge}:1`, `wait:1:${merge}:2`]);

  // QA passed on dev at 09:10, and the agent opened the promotion PR 13. Its approval is the yes of the user, so the wait for prod has not started.
  const passed = merged + minutes(130);
  db.run("INSERT INTO qa_run (work_id, rung_id, commit_sha, result, reported_at) VALUES (1, 1, ?, 'pass', ?)", [merge, passed]);
  world.pulls.set(13, { number: 13, head: merge, created_at: "2026-12-10T09:10:00Z" });
  world.promotions.push(13);
  clock.now = passed + minutes(40);
  await poll();
  expect(stageOf()).toMatchObject({ kind: "qa-passed", waits: { kind: "approval", number: 13 }, reason: "waiting for an approval of promotion PR 13" });
  expect(waits()).toEqual([`wait:1:${merge}:1`, `wait:1:${merge}:2`]);

  // alice approved PR 13 at 10:00, and the wait for prod starts then.
  const approved = Date.parse("2026-12-10T10:00:00Z");
  world.reviews.set(13, [{ login: "alice", state: "APPROVED" }]);
  clock.now = approved;
  await poll();
  clock.now = approved + minutes(30) - 1;
  await poll();
  expect(waits()).toEqual([`wait:1:${merge}:1`, `wait:1:${merge}:2`]);
  clock.now = approved + minutes(30);
  await poll();
  await until(() => facts().includes(notLive("prod", 30)));
  expect(waits()).toEqual([`wait:1:${merge}:1`, `wait:1:${merge}:2`, `wait:2:${merge}:1`]);
  expect(facts().filter((fact) => fact.includes("is still not live"))).toEqual([notLive("dev", 30), notLive("dev", 60), notLive("prod", 30)]);
  expect(age()).toBe(approved);
  expect(waitLines()).toEqual([stillNot("dev", 30), stillNot("dev", 60), stillNot("prod", 30)]);
  expect(warnings).toEqual([]);
  telemetry.stop();
});

test("the Crexi data repo: a merge to develop is live on dev after the deploy workflow passes, a promotion PR to main opens, and its merge is live on prod", async () => {
  const { db, world, merge, poll, stageOf, facts, message, starts, warnings, telemetry, control } = await crexiData();
  const dev = { id: 1, name: "dev" } as const;
  const prod = { id: 2, name: "prod" } as const;
  const next = (rung: typeof dev | typeof prod) => ({ pull_request_id: 1, commit: merge, rung });

  expect(starts[0]?.prompt).toContain(
    [
      "After the merge, the merge commit climbs the rungs dev, prod. Lander tells you when it can go to a rung, and when it is live there. To promote it, the team prefers:",
      "- prod: a promotion PR from `develop` to `main`. An open promotion PR carries each new commit of `develop`, so open no second one.",
    ].join("\n"),
  );

  // PR 12 merged to develop, and the deploy workflow of develop runs. develop holds the commit, so only the workflow holds dev.
  await poll();
  expect(db.query("SELECT id, repo_id, name FROM rung ORDER BY id").all()).toEqual([
    { ...dev, repo_id: 1 },
    { ...prod, repo_id: 1 },
  ]);
  expect(stageOf()).toEqual({ kind: "merged", next: next(dev), reason: "waiting for dev" });

  world.deploys.develop?.unshift(merge);
  await poll();
  expect(stageOf()).toEqual({ kind: "qa", rung: "dev", climb: next(dev), reason: "live on dev, waiting for the QA report" });
  await until(() => facts().includes(message(`deployment:1:${merge}`, "the merge commit aaaaaaa of PR 12 is live on dev", "Run the QA, and report it with `lander qa report`", 12)));
  expect(facts().some((fact) => fact.includes("can go to dev"))).toBe(false);

  // QA passed on dev, and the gate promote_prod asks: the approval of the promotion PR is the yes, so the agent can open the PR at once.
  db.run("INSERT INTO qa_run (work_id, rung_id, commit_sha, result, reported_at) VALUES (1, 1, ?, 'pass', 2_000)", [merge]);
  await poll();
  expect(stageOf()).toEqual({ kind: "qa-passed", rung: "dev", next: next(prod), waits: { kind: "agent" }, reason: "QA passed on dev, waiting for prod" });
  await until(() => facts().includes(message(`promote:2:${merge}`, "the merge commit aaaaaaa of PR 12 can go to prod", "Promote it", 12)));

  // The agent opened the promotion PR 13 from develop to main.
  world.pulls.set(13, { number: 13, head: merge, created_at: "2026-12-10T11:00:00Z" });
  world.promotions.push(13);
  await poll();
  expect(db.query("SELECT number, role, work_id, rung_id, state FROM pull_request ORDER BY number").all()).toEqual([
    { number: 12, role: "change", work_id: 1, rung_id: null, state: "merged" },
    { number: 13, role: "promotion", work_id: null, rung_id: 2, state: "open" },
  ]);
  expect(db.query("SELECT pull_request_id, work_id FROM promotion_work").all()).toEqual([{ pull_request_id: 2, work_id: 1 }]);
  expect(stageOf()).toEqual({ kind: "qa-passed", rung: "dev", next: next(prod), waits: { kind: "approval", number: 13 }, reason: "waiting for an approval of promotion PR 13" });
  await until(() => facts().includes(message("promotion_work:2:1", "promotion PR 13 to prod carries PR 12", "Get the promotion PR ready to merge, and open no second one", 13)));
  const detail = readIssueDetail(db, control.config, 1);
  expect(detail.pullRequests).toEqual([
    { number: 13, url: "https://github.com/acme/data/pull/13", state: "open" },
    { number: 12, url: "https://github.com/acme/data/pull/12", state: "merged" },
  ]);
  expect(detail.signals.map(({ fact }) => fact)).toContain("promotion PR 13 to prod carries PR 12");

  // CI passed on the promotion PR, and alice approved it on GitHub: that is the yes of the user, so the agent gets the mergeable fact.
  world.checks.set(merge, [{ name: "test", state: "success" }]);
  await poll();
  expect(facts().some((fact) => fact.includes("PR 13 at aaaaaaa is mergeable"))).toBe(false);
  world.reviews.set(13, [{ login: "alice", state: "APPROVED" }]);
  await poll();
  expect(stageOf()).toEqual({ kind: "qa-passed", rung: "dev", next: next(prod), waits: { kind: "agent" }, reason: "QA passed on dev, waiting for prod" });
  // A promotion PR asks no merge question, because the approval was the yes of the user to the promotion.
  await until(() => facts().some((fact) => fact.includes("PR 13 at aaaaaaa is mergeable: CI passed, and each review thread has an answer.\nDo: Turn on auto-merge with `gh pr merge --auto`, and ask nothing.\nLink: https://github.com/acme/data/pull/13")));

  // PR 13 merged to main, and the deploy workflow of main passed on its merge commit, which holds the merge commit of PR 12.
  const promoted = sha("b");
  world.pulls.set(13, { number: 13, head: merge, created_at: "2026-12-10T11:00:00Z", merged: promoted });
  world.promotions = [];
  world.branches.main?.push(merge, promoted);
  await poll();
  expect(stageOf()).toEqual({ kind: "qa-passed", rung: "dev", next: next(prod), waits: { kind: "agent" }, reason: "QA passed on dev, waiting for prod" });
  world.deploys.main?.unshift(promoted);
  await poll();
  expect(stageOf()).toEqual({ kind: "qa", rung: "prod", climb: next(prod), reason: "live on prod, waiting for the QA report" });
  await until(() => facts().includes(message(`deployment:2:${merge}`, "the merge commit aaaaaaa of PR 12 is live on prod", "Run the QA, and report it with `lander qa report`", 12)));
  expect(db.query("SELECT rung_id, commit_sha FROM deployment ORDER BY rung_id").all()).toEqual([1, 2].map((rung_id) => ({ rung_id, commit_sha: merge })));
  // Each signal of the promotion PR, which is PR 2 of the database, is work after the merge, and so is each run on the merge commit of PR 12.
  const steps = "SELECT DISTINCT pull_request_id || ' ' || substr(source_id, 1, instr(source_id, ':') - 1) || ' ' || step AS step FROM signal WHERE pull_request_id IS NOT NULL ORDER BY step";
  expect(db.query(steps).values().flat()).toEqual(["1 check_run qa", "1 deployment qa", "1 promote qa", "1 pull_request merged", "2 check_run qa", "2 mergeable qa", "2 promotion_work qa", "2 pull_request qa", "2 review qa"]);
  expect(warnings).toEqual([]);
  telemetry.stop();
});

test("a merge commit of a second Issue joins the open promotion PR, a hotfix on main does not, and the agent gets the mergeable fact of the PR only when each Issue that it carries passed QA on dev", async () => {
  const { db, world, merge, poll, control, fake, telemetry } = await crexiData();
  world.deploys.develop?.unshift(merge);
  await poll();
  db.run("INSERT INTO qa_run (work_id, rung_id, commit_sha, result, reported_at) VALUES (1, 1, ?, 'pass', 2_000)", [merge]);
  world.pulls.set(13, { number: 13, head: merge, created_at: "2026-12-10T11:00:00Z" });
  world.promotions.push(13);
  world.checks.set(merge, [{ name: "test", state: "success" }]);
  world.reviews.set(13, [{ login: "alice", state: "APPROVED" }]);
  await poll();
  await poll();

  // #15 merges to develop while PR 13 is open, so PR 13 carries its merge commit too.
  db.run(
    "INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES (2, 1, 'github', 'acme/data', 'i15', '#15', 'Second Issue', '', 'https://github.com/acme/data/issues/15', 'open')",
  );
  const second = await startAgent(control, { kind: "issue", reference: "#15" });
  const merge2 = sha("c");
  world.pulls.set(15, { number: 15, head: sha("2"), created_at: "2026-12-10T12:00:00Z", merged: merge2 });
  world.branches.develop?.push(merge2);
  world.pulls.set(13, { number: 13, head: merge2, created_at: "2026-12-10T11:00:00Z" });
  world.checks.set(merge2, [{ name: "test", state: "success" }]);
  world.deploys.develop?.unshift(merge2);
  db.run(
    "INSERT INTO pull_request (github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state) VALUES ('acme/data', 15, 'change', (SELECT id FROM work WHERE agent_id = ?), 3000, ?, 3000, 'open')",
    [second.id, sha("2")],
  );
  // #16 is a hotfix that merged to main, so no promotion PR carries it.
  db.run(
    "INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES (3, 1, 'github', 'acme/data', 'i16', '#16', 'Hotfix', '', 'https://github.com/acme/data/issues/16', 'open')",
  );
  const hotfix = await startAgent(control, { kind: "issue", reference: "#16" });
  world.branches.main?.push(sha("d"));
  world.pulls.set(16, { number: 16, head: sha("3"), created_at: "2026-12-10T12:30:00Z", merged: sha("d") });
  db.run(
    "INSERT INTO pull_request (github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state) VALUES ('acme/data', 16, 'change', (SELECT id FROM work WHERE agent_id = ?), 3100, ?, 3100, 'open')",
    [hotfix.id, sha("3")],
  );
  const mergeableFacts = () => db.query<{ source_id: string }, []>("SELECT source_id FROM signal WHERE source_id LIKE 'mergeable:acme/data#13:%' ORDER BY id").all().map(({ source_id }) => source_id);
  await poll();
  expect(mergeableFacts()).toEqual([`mergeable:acme/data#13:${merge}`]);
  // The merge commit of #15 is live on dev and waits for its QA report, so the new head of PR 13 gets no mergeable fact yet.
  expect(db.query("SELECT count(*) AS n FROM deployment WHERE commit_sha = ?").get(merge2)).toEqual({ n: 1 });

  db.run("INSERT INTO qa_run (work_id, rung_id, commit_sha, result, reported_at) VALUES (2, 1, ?, 'pass', 2_000)", [merge2]);
  await poll();
  expect(db.query("SELECT number, role FROM pull_request WHERE role = 'promotion'").all()).toEqual([{ number: 13, role: "promotion" }]);
  expect(db.query("SELECT pull_request_id, work_id FROM promotion_work ORDER BY work_id").all()).toEqual([
    { pull_request_id: 2, work_id: 1 },
    { pull_request_id: 2, work_id: 2 },
  ]);
  await until(() => fake.prompts(second.agent.session).some((message) => message.includes("from Lander, for #15: promotion PR 13 to prod carries PR 15.\nDo: Get the promotion PR ready to merge, and open no second one.\nLink: https://github.com/acme/data/pull/13")));
  expect(mergeableFacts()).toEqual([`mergeable:acme/data#13:${merge}`, `mergeable:acme/data#13:${merge2}`]);
  telemetry.stop();
});

/** A Repo with the rungs of the `.lander.toml`, the agent of #14, and its PR 12, which merged as the commit `merge` at 1_500. */
async function mergedWork(landerToml: string) {
  const scenery = await scene("", landerToml);
  const { id } = await startAgent(scenery.control, { kind: "issue", reference: "#14" });
  const merge = sha("a");
  scenery.db.run(
    "INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state, merge_sha, push_runs_read) VALUES (1, 'acme/data', 12, 'change', (SELECT id FROM work WHERE agent_id = ?), 1500, ?, 1500, 'merged', ?, 1)",
    [id, sha("1"), merge],
  );
  scenery.db.run("INSERT INTO signal (source_id, step, observed_at, pull_request_id, origin, action, fact, url) VALUES (?, 'merged', 1500, 1, 'GitHub', NULL, 'PR 12 merged as aaaaaaa', 'https://github.com/acme/data/pull/12')", [
    `pull_request:acme/data#12:merged:${merge}`,
  ]);
  const stageOf = () => readWork(scenery.db, scenery.control.config).issues[0]?.stage;
  return { ...scenery, id, merge, stageOf };
}

test("the deployment kind holds when the newest deployment to the environment that succeeded contains the merge commit", async () => {
  const { db, control, merge, stageOf } = await mergedWork('[[rungs]]\nname = "dev"\nlive = [{ kind = "deployment", environment = "dev" }]\npromote = { kind = "none" }\n');
  const statuses = new Map([
    [2, "in_progress"],
    [1, "pending"],
  ]);
  const { github, warnings, failed } = fakeGitHub((request) => {
    if (request === `GET ${repo}/deployments?environment=dev&per_page=10`) {
      return [
        { id: 2, sha: sha("c"), environment: "dev" },
        { id: 1, sha: merge, environment: "dev" },
      ];
    }
    const status = /^GET \/repos\/acme\/data\/deployments\/(\d)\/statuses\?per_page=1$/.exec(request)?.[1];
    if (status !== undefined) return [{ node_id: `status-${status}`, state: statuses.get(Number(status)) }];
    if (request === `GET ${repo}/compare/${merge}...${merge}?per_page=1`) return { status: "identical" };
    return undefined;
  });
  const poll = () => pollRungs(db, github, control.config, failed, () => 2_000, noStop);
  await poll();
  expect(stageOf()).toMatchObject({ kind: "merged", reason: "waiting for dev" });
  statuses.set(1, "success");
  await poll();
  expect(stageOf()).toEqual({ kind: "qa", rung: "dev", climb: { pull_request_id: 1, commit: merge, rung: { id: 1, name: "dev" } }, reason: "live on dev, waiting for the QA report" });
  expect(warnings).toEqual([]);
});

test("the command kind holds when the command exits with 0 in the folder of the Repo, with the merge commit as its last argument", async () => {
  const { db, repo: folder, control, merge, stageOf } = await mergedWork('[[rungs]]\nname = "dev"\nlive = [{ kind = "command", command = "./is-live.sh" }]\npromote = { kind = "none" }\n');
  await Bun.write(`${folder}/is-live.sh`, '#!/bin/sh\ngrep -qx "$1" live.txt\n');
  await Bun.$`chmod +x ${folder}/is-live.sh`;
  await Bun.write(`${folder}/live.txt`, `${sha("c")}\n`);
  const { github, warnings, failed } = fakeGitHub(() => undefined);
  const poll = () => pollRungs(db, github, control.config, failed, () => 2_000, noStop);
  await poll();
  expect(stageOf()).toMatchObject({ kind: "merged", reason: "waiting for dev" });
  await Bun.write(`${folder}/live.txt`, `${sha("c")}\n${merge}\n`);
  await poll();
  expect(stageOf()).toEqual({ kind: "qa", rung: "dev", climb: { pull_request_id: 1, commit: merge, rung: { id: 1, name: "dev" } }, reason: "live on dev, waiting for the QA report" });
  expect(warnings).toEqual([]);
}, 20_000);

test('with promote_prod = "ask" and the kind command, the wait for prod starts at the yes on the board, so no fact of the wait goes out before it', async () => {
  const { db, repo: folder, control, merge, stageOf } = await mergedWork('[[rungs]]\nname = "prod"\nlive = [{ kind = "command", command = "./is-live.sh" }]\npromote = { kind = "command", command = "./promote.sh" }\n');
  await Bun.write(`${folder}/is-live.sh`, "#!/bin/sh\nexit 1\n");
  await Bun.$`chmod +x ${folder}/is-live.sh`;
  const { github, warnings, failed } = fakeGitHub(() => undefined);
  const poll = (now: number) => pollRungs(db, github, control.config, failed, () => now, noStop);
  const waits = () => db.query("SELECT source_id, step, fact FROM signal WHERE source_id LIKE 'wait:%'").all();
  const minutes = (n: number) => n * 60_000;
  // Two hours after the merge, the promotion still waits for the yes, so the agent gets no fact of the wait.
  const yes = 1_500 + minutes(120);
  await poll(yes);
  const waiting = stageOf();
  expect(waiting).toMatchObject({ kind: "merged", waits: { kind: "yes" }, reason: "press y to allow the promotion to prod" });
  expect(waits()).toEqual([]);
  expect(waiting === undefined ? undefined : sayPromoteYes(db, control.config, waiting, yes)).toBe("prod");
  await poll(yes + minutes(30) - 1);
  expect(waits()).toEqual([]);
  await poll(yes + minutes(30));
  expect(waits()).toEqual([{ source_id: `wait:1:${merge}:1`, step: "qa", fact: "the merge commit aaaaaaa of PR 12 is still not live on prod after 30 minutes" }]);
  expect(warnings).toEqual([]);
}, 20_000);

test("a live check that GitHub refuses is a failed read of the rungs, and telemetry still writes the fact that the merge commit is not live after 30 minutes", async () => {
  const { db, control, merge } = await mergedWork('[[rungs]]\nname = "dev"\nlive = [{ kind = "deployment", environment = "dev" }]\npromote = { kind = "none" }\n');
  const { github, failed, failures } = fakeGitHub(() => undefined);
  await pollRungs(db, github, control.config, failed, () => 1_500 + 30 * 60_000, noStop);
  expect(failures).toEqual([{ tracker: "github", source: "acme/data", read: "rungs", message: `GET ${repo}/deployments?environment=dev&per_page=10: GitHub answered 404.` }]);
  expect(db.query("SELECT source_id, fact FROM signal WHERE source_id LIKE 'wait:%'").all()).toEqual([
    { source_id: `wait:1:${merge}:1`, fact: "the merge commit aaaaaaa of PR 12 is still not live on dev after 30 minutes" },
  ]);
});

test("a merge commit whose work row the cleanup of a failed start removes while telemetry checks the rung gets no deployment, and the poll goes on", async () => {
  const { db, control, id, merge } = await mergedWork('[[rungs]]\nname = "dev"\nlive = [{ kind = "deployment", environment = "dev" }]\npromote = { kind = "none" }\n');
  const { github, warnings, failed } = fakeGitHub((request) => {
    if (request === `GET ${repo}/deployments?environment=dev&per_page=10`) {
      // The start of the agent failed, and its cleanup removes the agent with its work row and its PR while telemetry reads GitHub.
      forgetAgent(db, id);
      return [{ id: 1, sha: merge, environment: "dev" }];
    }
    if (request === `GET ${repo}/deployments/1/statuses?per_page=1`) return [{ node_id: "status-1", state: "success" }];
    if (request === `GET ${repo}/compare/${merge}...${merge}?per_page=1`) return { status: "identical" };
    return undefined;
  });
  await pollRungs(db, github, control.config, failed, () => 2_000, noStop);
  expect(db.query("SELECT count(*) AS n FROM deployment").get()).toEqual({ n: 0 });
  expect(warnings).toEqual([]);
});

test("a merged PR whose work row the cleanup of a failed start removes while telemetry reads a promotion PR joins no promotion PR, and the poll goes on", async () => {
  const { db, control, id, merge } = await mergedWork(crexiRungs);
  const promotion = { html_url: "https://github.com/acme/data/pull/20", created_at: "2026-12-10T10:00:00Z", title: "Promote to prod", body: null, state: "open", base: { ref: "prod" }, head: { sha: merge, ref: "main", repo: { full_name: "acme/data" } }, mergeable: true, mergeable_state: "clean", merged: false };
  const { github, warnings, failed } = fakeGitHub((request) => {
    if (request === `GET ${repo}/pulls/20/commits?per_page=100&page=1`) {
      // The start of the agent failed, and its cleanup removes the agent with its work row and its PR while telemetry reads GitHub.
      forgetAgent(db, id);
      return [{ sha: merge }];
    }
    return {
      [`GET ${repo}/pulls?state=open&head=acme%3Adevelop&base=main&per_page=100`]: [{ number: 20 }],
      [`GET ${repo}/pulls/20`]: promotion,
      [`GET ${repo}/git/commits/${merge}`]: { committer: { date: "2026-12-10T10:00:00Z" } },
    }[request];
  });
  await pollRungs(db, github, control.config, failed, () => 2_000, noStop);
  expect(db.query("SELECT number, role FROM pull_request").all()).toEqual([{ number: 20, role: "promotion" }]);
  expect(db.query("SELECT count(*) AS n FROM promotion_work").get()).toEqual({ n: 0 });
  expect(warnings).toEqual([]);
});

test("a Repo with rungs = [] has no rung rows, and its merged Issue shows no QA rungs", async () => {
  const { db, control, stageOf } = await mergedWork("rungs = []\n");
  const { github, requests } = fakeGitHub(() => undefined);
  await pollRungs(db, github, control.config, () => undefined, () => 2_000, noStop);
  expect(db.query("SELECT count(*) AS n FROM rung").get()).toEqual({ n: 0 });
  expect(stageOf()).toEqual({ kind: "no-qa-rungs", reason: "merged, and the Repo has no QA rungs" });
  expect(requests).toEqual([]);
});
