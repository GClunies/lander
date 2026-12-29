import { expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { join } from "node:path";
import fc from "fast-check";
import type { AbsolutePath } from "../../src/core/config/user-file.ts";
import { connectDatabase, openDatabase } from "../../src/core/database.ts";
import { forgetAgent, readAgents, recordAgent } from "../../src/core/agent.ts";
import {
  claimProjectReview,
  endProjectReview,
  type MemberRows,
  offeredSet,
  type ProjectReview,
  pullRequestIdsOf,
  readProjectReviews,
  releaseProjectReview,
  skipProjectReview,
} from "../../src/core/project.ts";
import schema from "../../src/core/schema.sql" with { type: "text" };
import { scratchFolder } from "../scratch.ts";

const repos = [{ name: "data" }];
const config = { repos: [{ name: "data", path: "/tmp/data" as AbsolutePath, github: ["acme/data"], linear: [], rungs: [], branch_prefix: undefined, merge: undefined, post_review: undefined, promote_prod: undefined, start_project: undefined, end_agent: undefined }], review_queue: { enabled: false, rules: [], only_matching: false } };

/**
 * The Repo data with the Projects Billing and Ledger, and the Repo web, which is not in the config. #21 and #22 are in Billing, and #22 is
 * in Ledger too, as its second Project, with #31. Each Issue is open, and the agent 1 has #21, #22, and #31 with no PR yet.
 */
function world(): Database {
  const db = openDatabase(":memory:");
  db.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data'), (2, 'web');
    INSERT INTO project (id, tracker, source_id, title, url) VALUES
      (1, 'github', 'p1', 'Billing', 'https://github.com/orgs/acme/projects/1'),
      (2, 'github', 'p2', 'Ledger', 'https://github.com/orgs/acme/projects/2');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES
      (21, 1, 'github', 'acme/data', 'i21', '#21', 'Invoice table', '', 'https://github.com/acme/data/issues/21', 'open'),
      (22, 1, 'github', 'acme/data', 'i22', '#22', 'Invoice export', '', 'https://github.com/acme/data/issues/22', 'open'),
      (31, 1, 'github', 'acme/data', 'i31', '#31', 'Ledger rows', '', 'https://github.com/acme/data/issues/31', 'open');
    INSERT INTO issue_project (issue_id, project_id, position) VALUES (21, 1, 0), (22, 1, 0), (22, 2, 1), (31, 2, 0);
    INSERT INTO agent (id, repo_id, harness, block, folder, started_at) VALUES (1, 1, 'fake', 'block:1', '/tmp/one', 1);
    INSERT INTO work (id, agent_id, issue_id) VALUES (21, 1, 21), (22, 1, 22), (31, 1, 31);
  `);
  return db;
}

/** Adds the PR with the number to the work row of the Issue, opened at the time of its number. */
function pullRequest(db: Database, issueId: number, number: number, state: "open" | "closed" | "merged"): void {
  db.query(
    "INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state, merge_sha) VALUES (?1, 'acme/data', ?1, 'change', ?2, ?1, 'h', 0, ?3, ?4)",
  ).run(number, issueId, state, state === "merged" ? `m${number}` : null);
}

/** Each Project review as its Project, its Repo, whether its agent runs, and each Issue with the numbers of its merged PRs. */
function shown(db: Database) {
  return readProjectReviews(db, repos).map(({ project, repo, issues, agent }) => ({
    project: project.title,
    repo,
    agent: agent?.id,
    issues: issues.map(({ key, pullRequests }) => `${key}: ${pullRequests.map(({ number }) => number).join(" ")}`),
  }));
}

function offerOf(db: Database, title: string): ProjectReview {
  const found = readProjectReviews(db, repos).find((review) => review.project.title === title && review.agent === undefined);
  if (found === undefined) throw new Error(`No Project review of ${title} is offered.`);
  return found;
}

/** Starts the Project review of the offer as an agent, as `launch` writes it, and gives the ID of the agent. */
function start(db: Database, review: ProjectReview): number {
  const tab = { repo: review.repo, harness: "flywheel", block: `block:${review.project.id}`, folder: "/tmp/review" as AbsolutePath, started_at: 5, branch: null, tab_name: null } as const;
  return recordAgent(db, tab, { kind: "project_review", project_id: review.project.id, pull_request_ids: pullRequestIdsOf(review) });
}

test("a Project is offered one review when each of its Issues in the Repo merged, and not while one of them has no PR, an open PR, or a PR that closed with no merge", () => {
  const db = world();
  pullRequest(db, 21, 5, "merged");
  expect(shown(db)).toEqual([]);
  pullRequest(db, 22, 6, "open");
  expect(shown(db)).toEqual([]);
  db.run("UPDATE pull_request SET state = 'closed' WHERE id = 6");
  expect(shown(db)).toEqual([]);
  pullRequest(db, 22, 7, "merged");
  expect(shown(db)).toEqual([{ project: "Billing", repo: "data", agent: undefined, issues: ["#21: 5", "#22: 7"] }]);
  // The newest PR decides: a newer fix PR that is open makes the Issue not done again, also after the merge closed the Issue.
  pullRequest(db, 21, 8, "open");
  expect(shown(db)).toEqual([]);
  db.run("UPDATE issue SET state = 'closed' WHERE id = 21");
  expect(shown(db)).toEqual([]);
});

test("an Issue of two Projects counts for each, also for the Project that is not its first, and each Project is offered its own review", () => {
  const db = world();
  pullRequest(db, 21, 5, "merged");
  pullRequest(db, 22, 6, "merged");
  expect(shown(db).map(({ project }) => project)).toEqual(["Billing"]);
  pullRequest(db, 31, 7, "merged");
  expect(shown(db)).toEqual([
    { project: "Billing", repo: "data", agent: undefined, issues: ["#21: 5", "#22: 6"] },
    { project: "Ledger", repo: "data", agent: undefined, issues: ["#22: 6", "#31: 7"] },
  ]);
});

test("a closed Issue with no agent counts as done and is named with no PR, and a Project with no merged PR of an agent is offered nothing", () => {
  const db = world();
  db.exec("DELETE FROM work WHERE issue_id = 22; UPDATE issue SET state = 'closed' WHERE id IN (22, 31)");
  expect(shown(db)).toEqual([]);
  pullRequest(db, 21, 5, "merged");
  expect(shown(db)).toEqual([{ project: "Billing", repo: "data", agent: undefined, issues: ["#21: 5", "#22: "] }]);
});

test("only the Issues of the Repos of the config count, and an Issue of another Repo makes a Project neither done nor offered there", () => {
  const db = world();
  db.exec(`
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES (40, 2, 'github', 'acme/web', 'i40', '#40', 'Invoice page', '', 'https://github.com/acme/web/issues/40', 'open');
    INSERT INTO issue_project (issue_id, project_id, position) VALUES (40, 1, 0);
  `);
  pullRequest(db, 21, 5, "merged");
  pullRequest(db, 22, 6, "merged");
  expect(shown(db)).toEqual([{ project: "Billing", repo: "data", agent: undefined, issues: ["#21: 5", "#22: 6"] }]);
  expect(readProjectReviews(db, [{ name: "web" }])).toEqual([]);
});

test("a skip ends the offer, a second read offers nothing, and a new merge makes a new set and a new offer", () => {
  const db = world();
  pullRequest(db, 21, 5, "merged");
  pullRequest(db, 22, 6, "merged");
  skipProjectReview(db, offerOf(db, "Billing"), 10);
  expect([shown(db), shown(db)]).toEqual([[], []]);
  // A fix PR of #21 merges after the skip.
  pullRequest(db, 21, 8, "merged");
  expect(shown(db)).toEqual([{ project: "Billing", repo: "data", agent: undefined, issues: ["#21: 5 8", "#22: 6"] }]);
});

test("a start covers the set, so the review runs with its agent in readAgents and is offered no more, until the user ends it, and an end offers nothing", () => {
  const db = world();
  pullRequest(db, 21, 5, "merged");
  pullRequest(db, 22, 6, "merged");
  const id = start(db, offerOf(db, "Billing"));
  expect([shown(db), shown(db)]).toEqual([
    [{ project: "Billing", repo: "data", agent: id, issues: ["#21: 5", "#22: 6"] }],
    [{ project: "Billing", repo: "data", agent: id, issues: ["#21: 5", "#22: 6"] }],
  ]);
  const agents = () => readAgents(db, config).map(({ id, label }) => ({ id, label }));
  // The agent 1 of the Issues counts too, because #31 has no PR yet.
  expect(agents()).toEqual([{ id: 1, label: "#21 Invoice table" }, { id, label: "Review of the Project Billing" }]);
  endProjectReview(db, id, 20);
  expect({ reviews: shown(db), agents: agents() }).toEqual({ reviews: [], agents: [{ id: 1, label: "#21 Invoice table" }] });
  // #22 gets a new merged fix PR, so the Project has a set that no review covers.
  pullRequest(db, 22, 9, "merged");
  expect(shown(db)).toEqual([{ project: "Billing", repo: "data", agent: undefined, issues: ["#21: 5", "#22: 6 9"] }]);
});

test("a start whose harness gives no session removes its rows, so the offer comes back", () => {
  const db = world();
  pullRequest(db, 21, 5, "merged");
  pullRequest(db, 22, 6, "merged");
  forgetAgent(db, start(db, offerOf(db, "Billing")));
  expect(shown(db)).toEqual([{ project: "Billing", repo: "data", agent: undefined, issues: ["#21: 5", "#22: 6"] }]);
  expect(db.query("SELECT (SELECT count(*) FROM project_review) AS reviews, (SELECT count(*) FROM project_review_pull_request) AS links").get()).toEqual({ reviews: 0, links: 0 });
});

test("a claim of a Project review start holds the Project in the Repo for a process that runs, a stopped process loses it, and a review that runs gets no claim", () => {
  const db = world();
  pullRequest(db, 21, 5, "merged");
  pullRequest(db, 22, 6, "merged");
  const review = offerOf(db, "Billing");
  const alive = new Set([1, 2]);
  const claim = (pid: number) => claimProjectReview(db, repos, review, pid, (other) => alive.has(other)).kind;
  expect([claim(1), claim(2), claim(1)]).toEqual(["claimed", "starting", "starting"]);
  alive.delete(1);
  expect(claim(2)).toBe("claimed");
  releaseProjectReview(db, review, 1);
  expect(claim(1)).toBe("starting");
  releaseProjectReview(db, review, 2);
  expect(db.query("SELECT count(*) AS n FROM project_review_claim").get()).toEqual({ n: 0 });
  const id = start(db, review);
  expect(claimProjectReview(db, repos, review, 3, () => true)).toMatchObject({ kind: "running", agent: { id, label: "Review of the Project Billing" } });
});

test("migration 20 marks each set of merges from before it as skipped, so an upgrade offers no review, and a Project that is not done then gets its offer when its set grows", () => {
  const path = join(scratchFolder("lander-db-"), "lander.db");
  const first = connectDatabase(path);
  first.exec("PRAGMA foreign_keys = ON");
  first.exec(schema.slice(0, schema.indexOf("PRAGMA user_version = 19;\n") + "PRAGMA user_version = 19;\n".length));
  first.close();
  const old = connectDatabase(path);
  old.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO project (id, tracker, source_id, title, url) VALUES (1, 'github', 'p1', 'Billing', 'u1'), (2, 'github', 'p2', 'Ledger', 'u2');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES
      (21, 1, 'github', 'acme/data', 'i21', '#21', 'Invoice table', '', 'u21', 'closed'),
      (22, 1, 'github', 'acme/data', 'i22', '#22', 'Invoice export', '', 'u22', 'closed'),
      (31, 1, 'github', 'acme/data', 'i31', '#31', 'Ledger rows', '', 'u31', 'open');
    INSERT INTO issue_project (issue_id, project_id, position) VALUES (21, 1, 0), (22, 1, 0), (22, 2, 1), (31, 2, 0);
    INSERT INTO agent (id, repo_id, harness) VALUES (1, 1, 'fake');
    INSERT INTO work (id, agent_id, issue_id) VALUES (21, 1, 21), (22, 1, 22), (31, 1, 31);
  `);
  for (const [issue, number] of [[21, 5], [22, 6]] as const) pullRequest(old, issue, number, "merged");
  pullRequest(old, 31, 7, "open");
  old.close();
  const db = openDatabase(path);
  expect(db.query("PRAGMA user_version").get()).toEqual({ user_version: 30 });
  expect(db.query("SELECT project_id, repo_id, agent_id, made_at = ended_at AS skipped FROM project_review ORDER BY id").all()).toEqual([
    { project_id: 1, repo_id: 1, agent_id: null, skipped: 1 },
    { project_id: 2, repo_id: 1, agent_id: null, skipped: 1 },
  ]);
  expect(db.query("SELECT project_review_id, pull_request_id FROM project_review_pull_request ORDER BY project_review_id, pull_request_id").all()).toEqual([
    { project_review_id: 1, pull_request_id: 5 },
    { project_review_id: 1, pull_request_id: 6 },
    { project_review_id: 2, pull_request_id: 6 },
  ]);
  expect(shown(db)).toEqual([]);
  db.run("UPDATE pull_request SET state = 'merged', merge_sha = 'm7' WHERE id = 7");
  expect(shown(db)).toEqual([{ project: "Ledger", repo: "data", agent: undefined, issues: ["#22: 6", "#31: 7"] }]);
  expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
  db.close();
});

const member = fc.record({
  closed: fc.boolean(),
  pullRequests: fc.array(fc.record({ opened_at: fc.nat(3), state: fc.constantFrom("open" as const, "closed" as const, "merged" as const) }), { maxLength: 3 }),
});
const members: fc.Arbitrary<MemberRows[]> = fc.array(member, { maxLength: 4 }).map((issues) => {
  let next = 1;
  return issues.map(({ closed, pullRequests }) => ({ closed, pullRequests: pullRequests.map((pr) => ({ ...pr, id: next++ })) }));
});

const reviewSets = fc.array(fc.subarray([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]).map((ids) => new Set(ids)), { maxLength: 3 });

test("for any Issues and reviews, an offered set is each merged PR, a review that covers it ends the offer, and a review that misses one of its PRs does not", () => {
  fc.assert(
    fc.property(members, reviewSets, (issues, reviewed) => {
      const set = offeredSet(issues, reviewed);
      if (set === undefined) return;
      expect(set).toEqual(issues.flatMap(({ pullRequests }) => pullRequests.filter(({ state }) => state === "merged").map(({ id }) => id)));
      expect(offeredSet(issues, [...reviewed, new Set(set)])).toBeUndefined();
      expect(offeredSet(issues, [...reviewed, new Set(set.slice(1))])).toEqual(set);
    }),
  );
});

test("for any Issues, an open Issue whose newest PR is not merged, or that has no PR, or a closed Issue whose newest PR is open, makes the Project not done, and closing each Issue with no open PR offers each set of merged PRs that no review covers", () => {
  fc.assert(
    fc.property(members, reviewSets, fc.constantFrom<"open" | "closed" | undefined>("open", "closed", undefined), (issues, reviewed, newest) => {
      const pullRequests = newest === undefined ? [] : [{ id: 99, opened_at: 9, state: newest }];
      expect(offeredSet([...issues, { closed: false, pullRequests }], reviewed)).toBeUndefined();
      expect(offeredSet([...issues, { closed: true, pullRequests: [{ id: 99, opened_at: 9, state: "open" }] }], reviewed)).toBeUndefined();
      const closed = issues.map(({ pullRequests }) => ({ closed: true, pullRequests: pullRequests.map((pr) => (pr.state === "open" ? { ...pr, state: "closed" as const } : pr)) }));
      const merged = closed.flatMap((issue) => issue.pullRequests.filter(({ state }) => state === "merged").map(({ id }) => id));
      const covered = reviewed.some((ids) => merged.every((id) => ids.has(id)));
      expect(offeredSet(closed, reviewed)).toEqual(merged.length > 0 && !covered ? merged : undefined);
    }),
  );
});
