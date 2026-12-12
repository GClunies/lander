import { afterAll, expect, test } from "bun:test";
import { openDatabase } from "../../../src/core/database.ts";
import { GitHubError } from "../../../src/telemetry/github.ts";
import { closeLanded, type Closers, connectClosers } from "../../../src/telemetry/tracker/close.ts";
import { fakeGitHub } from "../fake-github.ts";
import { fakeLinear, noLinear } from "./fake-linear.ts";

/** A database with the payloads of the GitHub Issue #14 and the Linear Issue DATA-7. Each one merged as its commit, and passed QA on dev, the one rung. */
function landed() {
  const db = openDatabase(":memory:");
  db.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO rung (id, repo_id, name) VALUES (1, 1, 'dev');
    INSERT INTO mission (id, repo_id, harness) VALUES (1, 1, 'fake');
    INSERT INTO issue (id, repo_id, tracker, source_id, key, title, body, url, state) VALUES
      (1, 1, 'github', 'i14', '#14', 'Export', '', 'https://github.com/acme/data/issues/14', 'open'),
      (2, 1, 'linear', 'lin-7', 'DATA-7', 'Import', '', 'https://linear.app/acme/issue/DATA-7', 'open');
    INSERT INTO payload (id, mission_id, issue_id) VALUES (1, 1, 1), (2, 1, 2);
    INSERT INTO pull_request (id, github_repo, number, role, payload_id, opened_at, head_sha, head_committed_at, state, merge_sha) VALUES
      (1, 'acme/data', 12, 'change', 1, 0, 'h1', 0, 'merged', 'm1'),
      (2, 'acme/data', 13, 'change', 2, 0, 'h2', 0, 'merged', 'm2');
    INSERT INTO deployment (rung_id, commit_sha) VALUES (1, 'm1'), (1, 'm2');
    INSERT INTO qa_run (payload_id, rung_id, commit_sha, result, reported_at) VALUES (1, 1, 'm1', 'pass', 0), (2, 1, 'm2', 'pass', 0);
  `);
  return db;
}

const facts = (db: ReturnType<typeof openDatabase>) => db.query<{ source_id: string; fact: string }, []>("SELECT source_id, fact FROM signal ORDER BY id").all();

test("Lander closes each landed Issue that its Tracker did not close one time, and an Issue that the user opens again stays open", async () => {
  const db = landed();
  const closed: string[] = [];
  const warnings: string[] = [];
  let fails = true;
  const closers: Closers = {
    github: async (id) => {
      if (fails) throw new GitHubError("POST /graphql", "GitHub answered 502.");
      closed.push(id);
    },
    linear: async (id) => void closed.push(id),
  };
  const close = () => closeLanded(db, closers, (message) => warnings.push(message), () => 5);
  await close();
  expect(closed).toEqual(["lin-7"]);
  expect(warnings).toEqual(["Lander could not close #14, so the next poll tries again. POST /graphql: GitHub answered 502."]);
  fails = false;
  await close();
  expect(closed).toEqual(["lin-7", "i14"]);
  expect(facts(db)).toEqual([
    { source_id: "closed:linear:lin-7", fact: "Lander closed DATA-7, because it landed" },
    { source_id: "closed:github:i14", fact: "Lander closed #14, because it landed" },
  ]);
  // The poll of the Issues saw nothing yet, so the rows are still open. The signals keep each close to one time.
  await close();
  expect(closed).toEqual(["lin-7", "i14"]);
});

test("Lander closes no Issue that its Tracker closed, and no Issue whose payload is not landed", async () => {
  const db = landed();
  db.run("UPDATE issue SET state = 'closed' WHERE key = '#14'");
  db.run("DELETE FROM qa_run WHERE payload_id = 2");
  const closers: Closers = { github: () => Promise.reject(new Error("no close")), linear: () => Promise.reject(new Error("no close")) };
  await closeLanded(db, closers, () => undefined, () => 5);
  expect(facts(db)).toEqual([]);
});

test("a GitHub Issue closes as completed with one GraphQL request", async () => {
  const { github, requests } = fakeGitHub((request) => (request === 'POST /graphql {"id":"i14"}' ? { data: { closeIssue: { issue: { state: "CLOSED" } } } } : undefined));
  await connectClosers(github, noLinear).github("i14");
  expect(requests.map(({ request, status }) => ({ request, status }))).toEqual([{ request: 'POST /graphql {"id":"i14"}', status: 200 }]);
});

const linear = fakeLinear((request) => {
  if (request === 'POST /graphql {"id":"lin-7"}') return { data: { issue: { team: { states: { nodes: [{ id: "released", position: 2 }, { id: "done", position: 1 }] } } } } };
  if (request === 'POST /graphql {"id":"lin-7","state":"done"}') return { data: { issueUpdate: { success: true } } };
  return undefined;
});
afterAll(() => linear.stop());

test("a Linear Issue moves to the first done state of its team", async () => {
  await connectClosers(fakeGitHub(() => undefined).github, linear.linear).linear("lin-7");
  expect(linear.requests).toEqual(['POST /graphql {"id":"lin-7"}', 'POST /graphql {"id":"lin-7","state":"done"}']);
});
