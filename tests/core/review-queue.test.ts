import { expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import fc from "fast-check";
import type { Config } from "../../src/core/config/load.ts";
import type { AbsolutePath } from "../../src/core/config/user-file.ts";
import { openDatabase } from "../../src/core/database.ts";
import { recordMission, recordSession } from "../../src/core/mission.ts";
import { readReviewQueue, skipPullRequest } from "../../src/core/review-queue.ts";

type Settings = Pick<Config["review_queue"], "rules" | "only_matching">;
type Rule = Settings["rules"][number];
type Pr = { number: number; title?: string; author?: string; opened_at?: number; requested?: boolean; reviewed?: boolean; teams?: string[]; paths?: string[] };

function add(db: Database, pr: Pr, github_repo = "acme/data"): void {
  db.query(
    "INSERT INTO review_candidate (github_repo, number, title, author, url, opened_at, requested, reviewed, teams, paths) VALUES ($github_repo, $number, $title, $author, $url, $opened_at, $requested, $reviewed, $teams, $paths)",
  ).run({
    github_repo,
    number: pr.number,
    title: pr.title ?? `PR ${pr.number}`,
    author: pr.author ?? "mona",
    url: `https://github.com/${github_repo}/pull/${pr.number}`,
    opened_at: pr.opened_at ?? pr.number,
    requested: Number(pr.requested ?? false),
    reviewed: Number(pr.reviewed ?? false),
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
  add(db, { number: 7, title: "hotfix: done", reviewed: true });
  add(db, { number: 8, requested: true, reviewed: true });
  add(db, { number: 9, paths: ["src/models/x.ts"] });
  return db;
}

test("the rules give the order, a PR that matches no rule goes last, and a reviewed PR leaves unless GitHub asks again", () => {
  expect(numbers(examples(), { rules, only_matching: false })).toEqual([2, 3, 4, 1, 5, 8]);
});

test("only_matching keeps out each PR that matches no rule, also a PR that asks the user for a review", () => {
  expect(numbers(examples(), { rules, only_matching: true })).toEqual([2, 3, 4, 1]);
});

test("each PR of the queue has the Repo that names its GitHub repository, and a PR of a repository that no Repo names is not in the queue", () => {
  const db = openDatabase(":memory:");
  add(db, { number: 1, requested: true });
  add(db, { number: 2, requested: true }, "acme/web");
  expect(readReviewQueue(db, { rules, only_matching: false }, repos).pullRequests.map(({ repo, github_repo, number }) => ({ repo, github_repo, number }))).toEqual([
    { repo: "data", github_repo: "acme/data", number: 1 },
  ]);
});

test("in one rule, the oldest PR goes first", () => {
  const db = openDatabase(":memory:");
  add(db, { number: 10, title: "hotfix: new", opened_at: 300 });
  add(db, { number: 11, title: "hotfix: old", opened_at: 100 });
  add(db, { number: 12, title: "hotfix: mid", opened_at: 200 });
  expect(numbers(db, { rules, only_matching: false })).toEqual([11, 12, 10]);
});

test("a skip moves the PR to the end of the queue, and each later skip goes after it", () => {
  const db = examples();
  skipPullRequest(db, { github_repo: "acme/data", number: 2 }, 1_000);
  expect(numbers(db, { rules, only_matching: false })).toEqual([3, 4, 1, 5, 8, 2]);
  skipPullRequest(db, { github_repo: "acme/data", number: 3 }, 2_000);
  expect(numbers(db, { rules, only_matching: false })).toEqual([4, 1, 5, 8, 2, 3]);
});

test("the queue leaves out each PR of a mission", () => {
  const db = examples();
  db.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO mission (id, repo_id, harness) VALUES (1, 1, 'fake');
    INSERT INTO payload (id, mission_id, request) VALUES (1, 1, 'fix it');
    INSERT INTO pull_request (github_repo, number, role, payload_id, opened_at, head_sha, head_committed_at, state) VALUES ('Acme/Data', 2, 'change', 1, 0, '', 0, 'open');
  `);
  expect(numbers(db, { rules, only_matching: false })).toEqual([3, 4, 1, 5, 8]);
});

const tab = { repo: "data", harness: "flywheel", start: "manual", block: "block-1", folder: "/tmp/review" as AbsolutePath, branch: null } as const;
const review = (number: number) => ({ kind: "review", github_repo: "acme/data", number }) as const;

test("the PR of a review mission stays first until the user skips it, so a new PR with a better rule does not take its place", () => {
  const db = openDatabase(":memory:");
  add(db, { number: 4, author: "octocat" });
  const id = recordMission(db, { ...tab, started_at: 1_000 }, review(4));
  recordSession(db, id, "session-1");
  add(db, { number: 20, title: "hotfix: urgent" });
  const queue = readReviewQueue(db, { rules, only_matching: false }, repos);
  expect(queue.pullRequests.map((pr) => pr.number)).toEqual([4, 20]);
  expect(queue.mission).toMatchObject({ id, session: "session-1", block: "block-1", label: "Review of acme/data#4" });

  skipPullRequest(db, { github_repo: "acme/data", number: 4 }, 2_000);
  const next = readReviewQueue(db, { rules, only_matching: false }, repos);
  expect(next.pullRequests.map((pr) => pr.number)).toEqual([20, 4]);
  expect(next.mission).toBeUndefined();
});

test("a review that starts after the skip of its PR keeps that PR first", () => {
  const db = openDatabase(":memory:");
  add(db, { number: 4, author: "octocat" });
  add(db, { number: 20, title: "hotfix: urgent" });
  skipPullRequest(db, { github_repo: "acme/data", number: 20 }, 1_000);
  recordMission(db, { ...tab, started_at: 2_000 }, review(20));
  expect(numbers(db, { rules, only_matching: false })).toEqual([20, 4]);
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
  requested: fc.boolean(),
  reviewed: fc.boolean(),
  teams: fc.subarray(teamNames),
  paths: fc.subarray(pathNames),
});

test("for any PRs and rules, the queue holds each asked or matching PR, and its order follows the first rule that matches", () => {
  fc.assert(
    fc.property(fc.array(candidate, { maxLength: 12 }), fc.subarray(ruleOracle), fc.boolean(), (drawn, picked, only_matching) => {
      const db = openDatabase(":memory:");
      const prs = drawn.map((pr, index) => ({ ...pr, number: index + 1 }));
      for (const pr of prs) add(db, pr);
      const rankOf = (pr: Required<Pr>) => {
        const found = picked.findIndex(([, oracle]) => oracle(pr));
        return found === -1 ? picked.length : found;
      };
      const expected = prs.filter((pr) => {
        const matched = rankOf(pr) < picked.length;
        return (matched || !only_matching) && (pr.requested || (matched && !pr.reviewed));
      });
      const shown = readReviewQueue(db, { rules: picked.map(([rule]) => rule), only_matching }, repos).pullRequests;
      const queue = prs.filter((pr) => shown.some(({ number }) => number === pr.number)).toSorted(
        (a, b) => shown.findIndex(({ number }) => number === a.number) - shown.findIndex(({ number }) => number === b.number),
      );
      expect(queue.map((pr) => pr.number).toSorted((a, b) => a - b)).toEqual(expected.map((pr) => pr.number));
      for (const [index, pr] of queue.entries()) {
        const before = queue[index - 1];
        if (before !== undefined) expect(rankOf(before) < rankOf(pr) || (rankOf(before) === rankOf(pr) && before.opened_at <= pr.opened_at)).toBe(true);
      }
    }),
  );
});
