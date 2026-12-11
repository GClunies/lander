import { expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../../../src/core/database.ts";
import { recordMission } from "../../../src/core/mission.ts";
import { readReviewQueue } from "../../../src/core/review-queue.ts";
import type { AbsolutePath } from "../../../src/core/config/user-file.ts";
import { pollReviewQueue } from "../../../src/telemetry/review/poll.ts";
import { fakeGitHub, type Recording, recording, signedIn } from "../fake-github.ts";

const temporal = await recording("reviews-tc39-proposal-temporal");
const lander = await recording("reviews-GClunies-lander");
const temporalPage = 'POST /graphql {"owner":"tc39","name":"proposal-temporal","after":null}';
const noRules = { enabled: true, rules: [], only_matching: false };
const repos = [{ name: "temporal", github: ["tc39/proposal-temporal"] }];
const landerRepos = [{ name: "lander", github: ["GClunies/lander"] }];

type Node = { number: number; files: object; viewerLatestReview: object | null };

/** The recording with a change to the first page of open PRs of tc39/proposal-temporal, for example a PR that closed. */
function withPage(change: (page: { data: { repository: { pullRequests: { nodes: Node[] } } } }) => void): Recording {
  const page = JSON.parse(JSON.stringify(temporal[temporalPage]));
  change(page);
  return { ...temporal, [temporalPage]: page };
}

const rows = (db: Database) => db.query<{ number: number }, []>("SELECT number FROM review_candidate ORDER BY number").all().map((row) => row.number);

const mine = (db: Database) => db.query<{ number: number }, []>("SELECT number FROM review_candidate WHERE mine = 1 ORDER BY number").all().map((row) => row.number);

test("the poll writes each PR that the signed-in user opened as mine, and the queue leaves it out", async () => {
  const db = openDatabase(":memory:");
  await pollReviewQueue(db, fakeGitHub(signedIn("GClunies", lander)).github, { enabled: true }, landerRepos, () => undefined);
  expect(rows(db).length).toBeGreaterThan(0);
  expect(mine(db)).toEqual(rows(db));
  expect(readReviewQueue(db, noRules, landerRepos).pullRequests).toEqual([]);

  await pollReviewQueue(db, fakeGitHub(signedIn("ptomato", temporal)).github, { enabled: true }, repos, () => undefined);
  expect(rows(db)).toEqual([1367, 1370, 2894, 3317, 3318, 3334, 3343, 3344, 3346]);
  expect(mine(db)).toEqual([1367, 1370, 2894]);
});

test("a PR that asks the signed-in user for a review is in the queue, and a PR that asks only other people is not", async () => {
  const db = openDatabase(":memory:");
  await pollReviewQueue(db, fakeGitHub(signedIn("gibson042", temporal)).github, { enabled: true }, repos, () => undefined);
  expect(rows(db)).toHaveLength(9);
  const [first, second, ...rest] = readReviewQueue(db, noRules, repos).pullRequests;
  expect(rest).toEqual([]);
  expect(first).toMatchObject({
    repo: "temporal",
    github_repo: "tc39/proposal-temporal",
    number: 1367,
    title: 'cookbook: Add "Locked-down Temporal" example',
    author: "ptomato",
    url: "https://github.com/tc39/proposal-temporal/pull/1367",
    opened_at: Date.parse("2021-02-17T16:53:05Z"),
    mine: false,
    of_mission: false,
    requested: true,
    reviewed_at: null,
    teams: [],
  });
  expect(first?.paths).toContain("docs/cookbook-mock.md");
  expect(second?.number).toBe(1370);
});

test("a second poll that sees no change writes nothing", async () => {
  const db = openDatabase(":memory:");
  const github = fakeGitHub(signedIn("gibson042", temporal)).github;
  await pollReviewQueue(db, github, { enabled: true }, repos, () => undefined);
  const changes = () => db.query<{ count: number }, []>("SELECT total_changes() AS count").get()?.count;
  const before = changes();
  await pollReviewQueue(db, github, { enabled: true }, repos, () => undefined);
  expect(changes()).toBe(before);
});

test("a PR that closed loses its row, and each PR of a repository that left the config loses its row", async () => {
  const db = openDatabase(":memory:");
  await pollReviewQueue(db, fakeGitHub(signedIn("gibson042", temporal)).github, { enabled: true }, repos, () => undefined);
  const closed = withPage((page) => {
    const prs = page.data.repository.pullRequests;
    prs.nodes = prs.nodes.filter((pr) => pr.number !== 3317);
  });
  await pollReviewQueue(db, fakeGitHub(signedIn("gibson042", closed)).github, { enabled: true }, repos, () => undefined);
  expect(rows(db)).not.toContain(3317);
  expect(rows(db)).toHaveLength(8);

  await pollReviewQueue(db, fakeGitHub(signedIn("gibson042", closed)).github, { enabled: true }, [], () => undefined);
  expect(rows(db)).toEqual([]);
});

test("with enabled = false, telemetry reads only each repository with a review by hand that runs", async () => {
  const db = openDatabase(":memory:");
  const fake = fakeGitHub(signedIn("gibson042", { ...temporal, ...lander }));
  const both = [...landerRepos, ...repos];
  await pollReviewQueue(db, fake.github, { enabled: false }, both, () => undefined);
  expect(fake.requests).toEqual([]);
  await pollReviewQueue(db, fake.github, { enabled: true }, both, () => undefined);
  const tab = { repo: "temporal", harness: "flywheel", start: "manual", block: "block-1", folder: "/tmp/review" as AbsolutePath, started_at: 1_000, branch: null } as const;
  recordMission(db, tab, { kind: "review", github_repo: "tc39/proposal-temporal", number: 2894, by_hand: true });
  const before = fake.requests.length;

  await pollReviewQueue(db, fake.github, { enabled: false }, both, () => undefined);
  expect(fake.requests.slice(before).map(({ request }) => request)).toEqual([temporalPage]);
  expect(db.query("SELECT DISTINCT github_repo FROM review_candidate").all()).toEqual([{ github_repo: "tc39/proposal-temporal" }]);

  // The PR 2894 closed, so its review by hand ends, and the next poll reads nothing.
  const closed = withPage((page) => {
    const prs = page.data.repository.pullRequests;
    prs.nodes = prs.nodes.filter((pr) => pr.number !== 2894);
  });
  await pollReviewQueue(db, fakeGitHub(signedIn("gibson042", closed)).github, { enabled: false }, both, () => undefined);
  const after = fakeGitHub(signedIn("gibson042", closed));
  await pollReviewQueue(db, after.github, { enabled: false }, both, () => undefined);
  expect(after.requests).toEqual([]);
  expect(rows(db)).toEqual([]);
});

test("the time of a submitted review of the user is reviewed_at, and a pending or dismissed review gives none", async () => {
  const reviewed = withPage((page) => {
    for (const pr of page.data.repository.pullRequests.nodes) {
      if (pr.number === 3317) pr.viewerLatestReview = { state: "APPROVED", submittedAt: "2026-12-01T10:00:00Z" };
      if (pr.number === 3318) pr.viewerLatestReview = { state: "PENDING", submittedAt: null };
      if (pr.number === 3334) pr.viewerLatestReview = { state: "DISMISSED", submittedAt: "2026-12-01T10:00:00Z" };
    }
  });
  const db = openDatabase(":memory:");
  await pollReviewQueue(db, fakeGitHub(signedIn("gibson042", reviewed)).github, { enabled: true }, repos, () => undefined);
  expect(db.query("SELECT number, reviewed_at FROM review_candidate WHERE number IN (3317, 3318, 3334) ORDER BY number").all()).toEqual([
    { number: 3317, reviewed_at: Date.parse("2026-12-01T10:00:00Z") },
    { number: 3318, reviewed_at: null },
    { number: 3334, reviewed_at: null },
  ]);
});

test("a PR that changes more than 100 paths gets each page of its paths", async () => {
  const filesPage = (after: string | null) => `POST /graphql {"owner":"tc39","name":"proposal-temporal","number":3344,"after":${JSON.stringify(after)}}`;
  const paths = (names: string[], next: string | null) => ({
    data: { repository: { pullRequest: { files: { pageInfo: { hasNextPage: next !== null, endCursor: next }, nodes: names.map((path) => ({ path })) } } } },
  });
  const big = withPage((page) => {
    const pr = page.data.repository.pullRequests.nodes.find(({ number }) => number === 3344);
    if (pr !== undefined) pr.files = { pageInfo: { hasNextPage: true, endCursor: "page-1" }, nodes: [{ path: "polyfill/lib/calendar.mjs" }] };
  });
  const responses = { ...big, [filesPage(null)]: paths(["polyfill/lib/calendar.mjs"], "page-1"), [filesPage("page-1")]: paths(["models/orders.sql"], null) };
  const db = openDatabase(":memory:");
  await pollReviewQueue(db, fakeGitHub(signedIn("gibson042", responses)).github, { enabled: true }, repos, () => undefined);
  const queue = readReviewQueue(db, { enabled: true, rules: [{ match: "paths", paths: ["models/**"] }], only_matching: true }, repos).pullRequests;
  expect(queue.map((pr) => ({ number: pr.number, paths: pr.paths }))).toEqual([{ number: 3344, paths: ["polyfill/lib/calendar.mjs", "models/orders.sql"] }]);
});

test("a repository that GitHub does not give gets a warning, and the poll goes on with the next repository", async () => {
  const db = openDatabase(":memory:");
  const warnings: string[] = [];
  await pollReviewQueue(db, fakeGitHub(signedIn("gibson042", temporal)).github, { enabled: true }, [{ name: "gone", github: ["acme/gone"] }, ...repos], (message) => warnings.push(message));
  expect(warnings).toEqual(['POST /graphql {"owner":"acme","name":"gone","after":null}: GitHub answered 404.']);
  expect(rows(db)).toHaveLength(9);
});

test("a poll waits while another process holds the write lock, as a second telemetry process does in its claim, and then writes", async () => {
  const folder = mkdtempSync(join(tmpdir(), "lander-"));
  const file = join(folder, "lander.db");
  const db = openDatabase(file);
  await pollReviewQueue(db, fakeGitHub(signedIn("gibson042", temporal)).github, { enabled: true }, repos, () => undefined);
  const lock = `const db = new (require("bun:sqlite").Database)(${JSON.stringify(file)}); db.exec("BEGIN IMMEDIATE"); console.log("locked"); setTimeout(() => db.exec("COMMIT"), 500);`;
  const writer = Bun.spawn([process.execPath, "-e", lock], { stdout: "pipe" });
  try {
    await writer.stdout.getReader().read();
    // The repository left the config, so the poll removes its rows when the other process lets it write.
    await pollReviewQueue(db, fakeGitHub(signedIn("gibson042", temporal)).github, { enabled: true }, [], () => undefined);
    expect(rows(db)).toEqual([]);
    expect(await writer.exited).toBe(0);
  } finally {
    await writer.exited;
    db.close();
    rmSync(folder, { recursive: true, force: true });
  }
});
