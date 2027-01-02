import { describe, expect, test } from "bun:test";
import { recordMergeableFacts } from "../../../src/core/merge.ts";
import { readWorkRows } from "../../../src/core/rows.ts";
import { stage } from "../../../src/core/stage.ts";
import { readWork } from "../../../src/core/work.ts";
import { prepareAgent } from "../../../src/telemetry/agent.ts";
import { linkPullRequest, pollPullRequests } from "../../../src/telemetry/pull-request/pull-request.ts";
import { fakeGitHub } from "../fake-github.ts";
import { held, madeIn, pendingSessions, scene, settled, startAgent } from "../scene.ts";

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
      base: { ref: "main" },
      head: { sha: head, ref: "fix-migration-race", repo: { full_name: "bob/data" } },
      merged: false,
      mergeable: true, mergeable_state: "clean",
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
          data: { repository: { pullRequest: { ...text("pr7", "Run each migration in one transaction."), comments: { nodes: [] }, reviewThreads: { nodes: world.threads ?? [] } } } },
        },
        [`get /repos/acme/data/actions/runs?head_sha=${head}&per_page=100`]: { workflow_runs: [] },
        [`get /repos/acme/data/actions/runs?head_sha=${merge}&event=push&per_page=100`]: { workflow_runs: [] },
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
    // A PR has no Issue pane, so its closing report names what is still open, and no command adds a follow-up.
    expect(starts[0]?.prompt).toContain("then what is still open, one line each.");
    expect(starts[0]?.prompt).not.toContain("lander follow-up");
    expect(db.query("SELECT id, agent_id, issue_id, request FROM work").all()).toEqual([{ id: 1, agent_id: id, issue_id: null, request: "Acme/Data#7 Fix the migration race" }]);
    // The work row and the PR row have the name of the GitHub repository as the config gives it, as the PRs of the branch of an agent have.
    expect(db.query("SELECT id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state, merge_sha FROM pull_request").all()).toEqual([
      { id: 1, github_repo: "Acme/Data", number: 7, role: "change", work_id: 1, opened_at: Date.parse("2026-12-10T10:00:00Z"), head_sha: head, head_committed_at: Date.parse("2026-12-10T10:00:00Z"), state: "open", merge_sha: null },
    ]);
    // The facts of the head come with the row, each observed at the start, so the agent gets each one, and no reconcile before the
    // first poll finds the PR mergeable.
    expect(db.query("SELECT source_id, step, observed_at, pull_request_id, fact FROM signal ORDER BY id").all()).toEqual([
      { source_id: `pull_request:Acme/Data#7:open:${head}`, step: "pr", observed_at: 1_000, pull_request_id: 1, fact: "PR 7 is open, with the head commit aaaaaaa" },
      { source_id: "check_run:Acme/Data#7:1:failed", step: "ci", observed_at: 1_000, pull_request_id: 1, fact: "check `test` failed on PR 7" },
      { source_id: "thread:t1:open:1", step: "review", observed_at: 1_000, pull_request_id: 1, fact: "a review thread on PR 7 is open" },
      { source_id: "comment:c1:2026-12-10T10:05:00Z", step: "review", observed_at: 1_000, pull_request_id: 1, fact: "carol commented in a review thread on PR 7" },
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
    expect(db.query("SELECT step, fact FROM signal WHERE observed_at = 2000 ORDER BY id").all()).toEqual([
      { step: "ci", fact: "check `test` passed on PR 7" },
      { step: "review", fact: "a review thread on PR 7 is resolved" },
      { step: "merged", fact: "PR 7 is mergeable: CI passed, and each review thread has an answer. Ask the user whether to turn on auto-merge, with the answers this PR only, every PR of this Repo, and no, then record the answer with `lander merge answer https://github.com/Acme/Data/pull/7 pr|repo|no`" },
    ]);

    world.pull = pull7({ state: "closed", merged: true, merge_commit_sha: merge, merged_at: "2026-12-10T11:00:00Z" });
    const afterTheMerge = Date.parse("2026-12-10T11:01:00Z");
    await pollPullRequests(db, github.github, () => undefined, () => afterTheMerge);
    expect(db.query("SELECT step, fact FROM signal WHERE observed_at = ?").all(afterTheMerge)).toEqual([{ step: "merged", fact: "PR 7 merged as bbbbbbb" }]);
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
    world.pull = pull7({ state: "closed", merged: true, merge_commit_sha: merge, merged_at: "2026-12-10T11:00:00Z" });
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
