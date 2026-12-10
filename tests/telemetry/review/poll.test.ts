import { expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { openDatabase } from "../../../src/core/database.ts";
import { readReviewQueue } from "../../../src/core/review-queue.ts";
import { pollReviewQueue } from "../../../src/telemetry/review/poll.ts";
import { fakeGitHub, type Recording, recording } from "../fake-github.ts";

const temporal = await recording("reviews-tc39-proposal-temporal");
const lander = await recording("reviews-GClunies-lander");
const temporalPage = 'POST /graphql {"owner":"tc39","name":"proposal-temporal","after":null}';
const noRules = { rules: [], only_matching: false };
const repos = [{ name: "temporal", github: ["tc39/proposal-temporal"] }];

/** The responses of the recordings as GitHub gives them to the signed-in user `viewer`. The recordings were made as GClunies. */
function signedIn(viewer: string, recordings: Recording): (request: string) => unknown {
  return (request) => {
    const body = recordings[request];
    return body === undefined ? undefined : JSON.parse(JSON.stringify(body).replaceAll('"viewer":{"login":"GClunies"}', `"viewer":{"login":"${viewer}"}`));
  };
}

/** The recording with a change to the first page of open PRs of tc39/proposal-temporal, for example a PR that closed. */
function withPage(change: (page: { data: { repository: { pullRequests: { nodes: { number: number; files: object }[] } } } }) => void): Recording {
  const page = JSON.parse(JSON.stringify(temporal[temporalPage]));
  change(page);
  return { ...temporal, [temporalPage]: page };
}

const rows = (db: Database) => db.query<{ number: number }, []>("SELECT number FROM review_candidate ORDER BY number").all().map((row) => row.number);

test("the poll leaves out each PR that the signed-in user opened", async () => {
  const db = openDatabase(":memory:");
  await pollReviewQueue(db, fakeGitHub(signedIn("GClunies", lander)).github, { enabled: true }, ["GClunies/lander"], () => undefined);
  expect(rows(db)).toEqual([]);

  await pollReviewQueue(db, fakeGitHub(signedIn("ptomato", temporal)).github, { enabled: true }, ["tc39/proposal-temporal"], () => undefined);
  expect(rows(db)).toEqual([3317, 3318, 3334, 3343, 3344, 3346]);
});

test("a PR that asks the signed-in user for a review is in the queue, and a PR that asks only other people is not", async () => {
  const db = openDatabase(":memory:");
  await pollReviewQueue(db, fakeGitHub(signedIn("gibson042", temporal)).github, { enabled: true }, ["tc39/proposal-temporal"], () => undefined);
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
    requested: true,
    reviewed: false,
    teams: [],
  });
  expect(first?.paths).toContain("docs/cookbook-mock.md");
  expect(second?.number).toBe(1370);
});

test("a second poll that sees no change writes nothing", async () => {
  const db = openDatabase(":memory:");
  const github = fakeGitHub(signedIn("gibson042", temporal)).github;
  await pollReviewQueue(db, github, { enabled: true }, ["tc39/proposal-temporal"], () => undefined);
  const changes = () => db.query<{ count: number }, []>("SELECT total_changes() AS count").get()?.count;
  const before = changes();
  await pollReviewQueue(db, github, { enabled: true }, ["tc39/proposal-temporal"], () => undefined);
  expect(changes()).toBe(before);
});

test("a PR that closed loses its row, and each PR of a repository that left the config loses its row", async () => {
  const db = openDatabase(":memory:");
  await pollReviewQueue(db, fakeGitHub(signedIn("gibson042", temporal)).github, { enabled: true }, ["tc39/proposal-temporal"], () => undefined);
  const closed = withPage((page) => {
    const prs = page.data.repository.pullRequests;
    prs.nodes = prs.nodes.filter((pr) => pr.number !== 3317);
  });
  await pollReviewQueue(db, fakeGitHub(signedIn("gibson042", closed)).github, { enabled: true }, ["tc39/proposal-temporal"], () => undefined);
  expect(rows(db)).not.toContain(3317);
  expect(rows(db)).toHaveLength(8);

  await pollReviewQueue(db, fakeGitHub(signedIn("gibson042", closed)).github, { enabled: true }, [], () => undefined);
  expect(rows(db)).toEqual([]);
});

test("with enabled = false, telemetry reads no PR for review", async () => {
  const db = openDatabase(":memory:");
  const fake = fakeGitHub(signedIn("gibson042", temporal));
  await pollReviewQueue(db, fake.github, { enabled: false }, ["tc39/proposal-temporal"], () => undefined);
  expect(fake.requests).toEqual([]);
  expect(rows(db)).toEqual([]);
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
  await pollReviewQueue(db, fakeGitHub(signedIn("gibson042", responses)).github, { enabled: true }, ["tc39/proposal-temporal"], () => undefined);
  const queue = readReviewQueue(db, { rules: [{ match: "paths", paths: ["models/**"] }], only_matching: true }, repos).pullRequests;
  expect(queue.map((pr) => ({ number: pr.number, paths: pr.paths }))).toEqual([{ number: 3344, paths: ["polyfill/lib/calendar.mjs", "models/orders.sql"] }]);
});

test("a repository that GitHub does not give gets a warning, and the poll goes on with the next repository", async () => {
  const db = openDatabase(":memory:");
  const warnings: string[] = [];
  await pollReviewQueue(db, fakeGitHub(signedIn("gibson042", temporal)).github, { enabled: true }, ["acme/gone", "tc39/proposal-temporal"], (message) => warnings.push(message));
  expect(warnings).toEqual(['POST /graphql {"owner":"acme","name":"gone","after":null}: GitHub answered 404.']);
  expect(rows(db)).toHaveLength(9);
});
