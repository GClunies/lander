import { expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import fc from "fast-check";
import type { Config } from "../../src/core/config/load.ts";
import type { AbsolutePath } from "../../src/core/config/user-file.ts";
import { openDatabase } from "../../src/core/database.ts";
import { recordAgent, recordSession } from "../../src/core/agent.ts";
import { claimReview, lastReviewAgent, readReviewQueue, releaseReview, reviewAgentOf, skipPullRequest } from "../../src/core/review-queue.ts";

type Settings = Pick<Config["review_queue"], "enabled" | "rules" | "only_matching">;
type Rule = Settings["rules"][number];
type Pr = {
  number: number;
  title?: string;
  author?: string;
  opened_at?: number;
  mine?: boolean;
  requested?: boolean;
  reviewed_at?: number | null;
  teams?: string[];
  paths?: string[];
};

function add(db: Database, pr: Pr, github_repo = "acme/data"): void {
  db.query(
    "INSERT INTO review_candidate (github_repo, number, title, author, url, opened_at, mine, requested, reviewed_at, teams, paths) VALUES ($github_repo, $number, $title, $author, $url, $opened_at, $mine, $requested, $reviewed_at, $teams, $paths)",
  ).run({
    github_repo,
    number: pr.number,
    title: pr.title ?? `PR ${pr.number}`,
    author: pr.author ?? "mona",
    url: `https://github.com/${github_repo}/pull/${pr.number}`,
    opened_at: pr.opened_at ?? pr.number,
    mine: Number(pr.mine ?? false),
    requested: Number(pr.requested ?? false),
    reviewed_at: pr.reviewed_at ?? null,
    teams: JSON.stringify(pr.teams ?? []),
    paths: JSON.stringify(pr.paths ?? []),
  });
}

const repos = [{ name: "data", github: ["Acme/Data"] }];
const numbers = (db: Database, settings: Settings) => readReviewQueue(db, settings, repos).pullRequests.map((pr) => pr.number);

const rules: Rule[] = [
  { match: "title", title: /^hotfix/ },
  { match: "team", team: "Acme/Data-Eng" },
  { match: "author", author: "octocat" },
  { match: "paths", paths: ["models/**"] },
];

/** The PRs of the examples: one for each rule, two that only ask the user for a review, and three that stay out. */
function examples(): Database {
  const db = openDatabase(":memory:");
  add(db, { number: 1, paths: ["models/orders.sql", "README.md"] });
  add(db, { number: 2, title: "hotfix: totals" });
  add(db, { number: 3, teams: ["acme/data-eng"] });
  add(db, { number: 4, author: "OctoCat" });
  add(db, { number: 5, requested: true });
  add(db, { number: 6 });
  add(db, { number: 7, title: "hotfix: done", reviewed_at: 50 });
  add(db, { number: 8, requested: true, reviewed_at: 50 });
  add(db, { number: 9, paths: ["src/models/x.ts"] });
  return db;
}

const all = { enabled: true, rules, only_matching: false };

test("the rules give the order, a PR that matches no rule goes last, and a reviewed PR leaves unless GitHub asks again", () => {
  expect(numbers(examples(), all)).toEqual([2, 3, 4, 1, 5, 8]);
});

test("only_matching keeps out each PR that matches no rule, also a PR that asks the user for a review", () => {
  expect(numbers(examples(), { ...all, only_matching: true })).toEqual([2, 3, 4, 1]);
});

test("the queue leaves out each PR that the signed-in user opened", () => {
  const db = examples();
  add(db, { number: 10, title: "hotfix: mine", mine: true, requested: true });
  expect(numbers(db, all)).toEqual([2, 3, 4, 1, 5, 8]);
});

test("each PR of the queue has the Repo that names its GitHub repository, and a PR of a repository that no Repo names is not in the queue", () => {
  const db = openDatabase(":memory:");
  add(db, { number: 1, requested: true });
  add(db, { number: 2, requested: true }, "acme/web");
  expect(readReviewQueue(db, all, repos).pullRequests.map(({ repo, github_repo, number }) => ({ repo, github_repo, number }))).toEqual([
    { repo: "data", github_repo: "acme/data", number: 1 },
  ]);
});

test("in one rule, the oldest PR goes first", () => {
  const db = openDatabase(":memory:");
  add(db, { number: 10, title: "hotfix: new", opened_at: 300 });
  add(db, { number: 11, title: "hotfix: old", opened_at: 100 });
  add(db, { number: 12, title: "hotfix: mid", opened_at: 200 });
  expect(numbers(db, all)).toEqual([11, 12, 10]);
});

test("a skip moves the PR to the end of the queue, and each later skip goes after it", () => {
  const db = examples();
  skipPullRequest(db, { github_repo: "acme/data", number: 2 }, 1_000);
  expect(numbers(db, all)).toEqual([3, 4, 1, 5, 8, 2]);
  skipPullRequest(db, { github_repo: "acme/data", number: 3 }, 2_000);
  expect(numbers(db, all)).toEqual([4, 1, 5, 8, 2, 3]);
});

test("the queue leaves out each PR of an agent", () => {
  const db = examples();
  db.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO agent (id, repo_id, harness) VALUES (1, 1, 'fake');
    INSERT INTO work (id, agent_id, request) VALUES (1, 1, 'fix it');
    INSERT INTO pull_request (github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state) VALUES ('Acme/Data', 2, 'change', 1, 0, '', 0, 'open');
  `);
  expect(numbers(db, all)).toEqual([3, 4, 1, 5, 8]);
});

const tab = { repo: "data", harness: "flywheel", block: "block-1", folder: "/tmp/review" as AbsolutePath, branch: null, tab_name: null } as const;
const review = (number: number, by_hand = false) => ({ kind: "review", github_repo: "acme/data", number, by_hand }) as const;
const name = (number: number) => ({ github_repo: "acme/data", number });

test("the PR of a review agent stays first until the user skips it, so a new PR with a better rule does not take its place", () => {
  const db = openDatabase(":memory:");
  add(db, { number: 4, author: "octocat" });
  const id = recordAgent(db, { ...tab, started_at: 1_000 }, review(4));
  recordSession(db, id, "session-1");
  add(db, { number: 20, title: "hotfix: urgent" });
  const queue = readReviewQueue(db, all, repos);
  expect(queue.pullRequests.map((pr) => pr.number)).toEqual([4, 20]);
  expect(queue.agent).toMatchObject({ id, session: "session-1", block: "block-1", label: "Review of acme/data#4" });

  skipPullRequest(db, name(4), 2_000);
  const next = readReviewQueue(db, all, repos);
  expect(next.pullRequests.map((pr) => pr.number)).toEqual([20, 4]);
  expect(next.agent).toBeUndefined();
});

test("a review that starts after the skip of its PR keeps that PR first", () => {
  const db = openDatabase(":memory:");
  add(db, { number: 4, author: "octocat" });
  add(db, { number: 20, title: "hotfix: urgent" });
  skipPullRequest(db, name(20), 1_000);
  recordAgent(db, { ...tab, started_at: 2_000 }, review(20));
  expect(numbers(db, all)).toEqual([20, 4]);
});

/** Starts a review by hand of the PR at the time. */
const byHand = (db: Database, number: number, started_at: number) => recordAgent(db, { ...tab, block: `block-${number}`, started_at }, review(number, true));
const handNumbers = (db: Database, settings: Settings = all) => readReviewQueue(db, settings, repos).byHand.map(({ pr }) => pr.number);

test("a review by hand takes its PR out of the queue, no filter of the queue applies to it, and it runs with enabled = false", () => {
  const db = examples();
  add(db, { number: 10, mine: true });
  add(db, { number: 11, requested: true });
  db.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO agent (id, repo_id, harness) VALUES (1, 1, 'fake');
    INSERT INTO work (id, agent_id, request) VALUES (1, 1, 'fix it');
    INSERT INTO pull_request (github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state) VALUES ('acme/data', 11, 'change', 1, 0, '', 0, 'open');
  `);
  // A PR of the queue, a PR that the user opened, a PR of an agent, a PR that asks for no review and matches no rule, and a PR that the user reviewed before.
  for (const number of [2, 10, 11, 6, 7]) byHand(db, number, 1_000);
  expect(handNumbers(db, { ...all, only_matching: true })).toEqual([2, 10, 11, 6, 7]);
  expect(numbers(db, all)).toEqual([3, 4, 1, 5, 8]);
  expect(handNumbers(db, { ...all, enabled: false })).toEqual([2, 10, 11, 6, 7]);
  expect(numbers(db, { ...all, enabled: false })).toEqual([]);
});

test("a review by hand runs until GitHub has a review of the user from after its start, the user skips its PR, or the PR closes", () => {
  const db = examples();
  for (const number of [5, 6, 9]) byHand(db, number, 1_000);
  expect(handNumbers(db)).toEqual([5, 6, 9]);
  db.run("UPDATE review_candidate SET requested = 0, reviewed_at = 2000 WHERE number = 5");
  skipPullRequest(db, name(6), 2_000);
  db.run("DELETE FROM review_candidate WHERE number = 9");
  expect(handNumbers(db)).toEqual([]);
  // A new review by hand after the skip runs again.
  byHand(db, 6, 3_000);
  expect(handNumbers(db)).toEqual([6]);
});

test("a review by hand changes neither the review of the queue nor the PR on its line", () => {
  const db = openDatabase(":memory:");
  add(db, { number: 4, author: "octocat" });
  add(db, { number: 20, title: "hotfix: urgent" });
  add(db, { number: 21 });
  const queued = recordAgent(db, { ...tab, started_at: 1_000 }, review(4));
  const first = byHand(db, 20, 2_000);
  const second = byHand(db, 21, 3_000);
  const queue = readReviewQueue(db, all, repos);
  expect(queue.pullRequests.map((pr) => pr.number)).toEqual([4]);
  expect(queue.agent?.id).toBe(queued);
  expect(lastReviewAgent(db)?.id).toBe(queued);
  expect(queue.byHand.map(({ pr, agent }) => [pr.number, agent.id, agent.label])).toEqual([
    [20, first, "Review of acme/data#20"],
    [21, second, "Review of acme/data#21"],
  ]);
  expect([reviewAgentOf(queue, name(4))?.id, reviewAgentOf(queue, { github_repo: "Acme/Data", number: 21 })?.id, reviewAgentOf(queue, name(5))]).toEqual([queued, second, undefined]);
});

test("a claim of a review start holds the PR for a process that runs, a stopped process loses it, and a PR whose review runs gets no claim", () => {
  const db = examples();
  const alive = new Set([1, 2]);
  const claim = (pid: number, pr = name(5)) => claimReview(db, all, repos, pr, pid, (other) => alive.has(other)).kind;
  expect(claim(1)).toBe("claimed");
  expect([claim(2), claim(1), claim(2, { github_repo: "Acme/Data", number: 5 })]).toEqual(["starting", "starting", "starting"]);
  // The process 1 stopped during its start, so its claim is stale.
  alive.delete(1);
  expect(claim(2)).toBe("claimed");
  releaseReview(db, name(5), 1);
  expect(claim(1)).toBe("starting");
  releaseReview(db, name(5), 2);
  expect(db.query("SELECT count(*) AS n FROM review_claim").get()).toEqual({ n: 0 });
  byHand(db, 6, 1_000);
  expect(claimReview(db, all, repos, name(6), 2, () => true)).toMatchObject({ kind: "running", agent: { label: "Review of acme/data#6" } });
});

// An oracle for the rules of the property test, with string methods in place of the regular expressions and the globs.
const titles = ["fix the bug", "docs update", "feat new"];
const authors = ["ann", "bob", "cid"];
const teamNames = ["acme/a", "acme/b"];
const pathNames = ["src/x.ts", "docs/a.md", "README.md"];
const ruleOracle: [Rule, (pr: Required<Pr>) => boolean][] = [
  [{ match: "title", title: /^fix/ }, (pr) => pr.title.startsWith("fix")],
  [{ match: "title", title: /docs/ }, (pr) => pr.title.includes("docs")],
  [{ match: "team", team: "acme/a" }, (pr) => pr.teams.includes("acme/a")],
  [{ match: "author", author: "bob" }, (pr) => pr.author === "bob"],
  [{ match: "paths", paths: ["src/**"] }, (pr) => pr.paths.some((path) => path.startsWith("src/"))],
  [{ match: "paths", paths: ["docs/*.md", "*.md"] }, (pr) => pr.paths.some((path) => /^(docs\/)?[^/]*\.md$/.test(path))],
];

const candidate = fc.record({
  title: fc.constantFrom(...titles),
  author: fc.constantFrom(...authors),
  opened_at: fc.nat(1_000),
  mine: fc.boolean(),
  requested: fc.boolean(),
  reviewed_at: fc.option(fc.nat(1_000)),
  /** The start of a review by hand of the PR, or null for none. */
  hand: fc.option(fc.nat(1_000)),
  teams: fc.subarray(teamNames),
  paths: fc.subarray(pathNames),
});

test("for any PRs, reviews by hand, and rules, the queue holds each asked or matching PR of another person with no review by hand, in the order of the first rule that matches", () => {
  // Each run rolls back, so it starts from the empty database and the migrations run one time.
  const db = openDatabase(":memory:");
  fc.assert(
    fc.property(fc.array(candidate, { maxLength: 12 }), fc.subarray(ruleOracle), fc.boolean(), (drawn, picked, only_matching) => {
      db.exec("BEGIN");
      const prs = drawn.map((pr, index) => ({ ...pr, number: index + 1 }));
      for (const pr of prs) {
        add(db, pr);
        if (pr.hand !== null) byHand(db, pr.number, pr.hand);
      }
      const rankOf = (pr: Required<Pr>) => {
        const found = picked.findIndex(([, oracle]) => oracle(pr));
        return found === -1 ? picked.length : found;
      };
      const runs = (pr: (typeof prs)[number]) => pr.hand !== null && (pr.reviewed_at === null || pr.reviewed_at < pr.hand);
      const expected = prs.filter((pr) => {
        const matched = rankOf(pr) < picked.length;
        return !runs(pr) && !pr.mine && (matched || !only_matching) && (pr.requested || (matched && pr.reviewed_at === null));
      });
      const shown = readReviewQueue(db, { enabled: true, rules: picked.map(([rule]) => rule), only_matching }, repos);
      expect(shown.byHand.map(({ pr }) => pr.number)).toEqual(prs.filter(runs).map((pr) => pr.number));
      const queue = shown.pullRequests.map(({ number }) => prs.find((pr) => pr.number === number));
      expect(queue.map((pr) => pr?.number).toSorted((a = 0, b = 0) => a - b)).toEqual(expected.map((pr) => pr.number));
      for (const [index, pr] of queue.entries()) {
        const before = queue[index - 1];
        if (before !== undefined && pr !== undefined) expect(rankOf(before) < rankOf(pr) || (rankOf(before) === rankOf(pr) && before.opened_at <= pr.opened_at)).toBe(true);
      }
    }).afterEach(() => db.exec("ROLLBACK")),
  );
});
