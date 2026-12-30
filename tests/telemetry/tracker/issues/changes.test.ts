import { afterAll, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import type { Config } from "../../../../src/core/config/load.ts";
import { openDatabase } from "../../../../src/core/database.ts";
import { RateLimited } from "../../../../src/telemetry/github.ts";
import { pollIssues, sourceMarks } from "../../../../src/telemetry/tracker/issues.ts";
import { linearBefore } from "../before.ts";
import { fakeGitHub, githubComments, recording } from "../../fake-github.ts";
import { fakeLinear, linearComments, noLinear } from "../fake-linear.ts";
import { withProjects } from "../fake-projects.ts";
import { askedIds, githubNode, openRead, signals, startAgent, totalChanges } from "./given.ts";

type Repos = Pick<Config["repos"][number], "name" | "github" | "linear">[];

/** The REST read of the mark of a GitHub repository. */
const newestOf = (repo: string) => `GET /repos/${repo}/issues?state=all&sort=updated&direction=desc&per_page=1`;
/** The GraphQL read of the first page of the open Issues of a GitHub repository. */
function openOf(repo: string): string {
  const [owner, name] = repo.split("/");
  return `POST /graphql ${JSON.stringify({ owner, name, after: null })}`;
}
/** The GraphQL read of Issues or Projects by ID. */
const byId = (ids: string[]) => `POST /graphql ${JSON.stringify({ ids })}`;
/** The GraphQL read of the comments of Issues. */
const commentsOf = (issues: string[]) => `POST /graphql ${JSON.stringify({ issues })}`;

const onlyA: Repos = [{ name: "lander", github: ["acme/a"], linear: [] }];
const aAndB: Repos = [{ name: "lander", github: ["acme/a", "acme/b"], linear: [] }];
const project = { id: "PVT_a", title: "Lander", url: "https://github.com/users/acme/projects/1", updatedAt: "2026-12-17T00:00:00Z" };
const first = githubNode("acme/a", 1, { projectItems: { nodes: [{ id: "PVTI_a1", project, fieldValueByName: null }] } });
const second = githubNode("acme/a", 2);
/** A full read of acme/a with `first` as its one open Issue: its Issues, and its Project by ID. */
const fullReadOfA = [newestOf("acme/a"), openOf("acme/a"), byId([project.id])];

const rows = (db: Database) => db.query("SELECT key, source, title, state FROM issue ORDER BY id").all();

/**
 * A new database, new marks, and a fake GitHub whose repositories give their open Issues from `given.open` and the time of their newest
 * change from `given.updated`, and whose read by ID gives the Issues of `given.answers`. A test changes `given` between its polls. With
 * `given.rateLimited`, the read of Projects by ID throws RateLimited.
 */
function world(open: Record<string, unknown[]>) {
  const given = {
    open,
    updated: Object.fromEntries(Object.keys(open).map((repo) => [repo, "2026-12-29T00:00:00Z"])),
    answers: new Map<string, unknown>(),
    markFails: false,
    openFails: false,
    rateLimited: false,
  };
  const fake = fakeGitHub(
    withProjects((request) => {
      for (const repo of Object.keys(given.open)) {
        if (request === newestOf(repo)) return given.markFails ? undefined : [{ id: 1, updated_at: given.updated[repo] }];
        if (request === openOf(repo)) return given.openFails ? undefined : openRead(given.open[repo] ?? []);
      }
      if (request.startsWith('POST /graphql {"ids":')) return { data: { nodes: askedIds(request).map((id) => given.answers.get(id) ?? null) } };
      return githubComments(request);
    }),
  );
  const graphql: typeof fake.github.graphql = (query, variables, shape, options) =>
    given.rateLimited && query.includes("... on ProjectV2 {") ? Promise.reject(new RateLimited(1)) : fake.github.graphql(query, variables, shape, options);
  const github = { ...fake.github, graphql };
  const db = openDatabase(":memory:");
  const marks = sourceMarks();
  /** Polls the Issues of `repos` at `now`, and gives each request of the poll with its status. */
  const poll = async (now: number, repos: Repos = onlyA) => {
    const count = fake.requests.length;
    await pollIssues(db, { github, linear: noLinear }, repos, marks, fake.failed, () => now);
    return fake.requests.slice(count).map(({ request, status }) => ({ request, status }));
  };
  /** The requests of a poll, with no status. */
  const requestsOf = async (polled: Promise<{ request: string }[]>) => (await polled).map(({ request }) => request);
  return { given, db, poll, requestsOf, failures: fake.failures };
}

test("an unchanged source gets a 304 for its mark and no GraphQL request: no read of its Issues, by ID, of their comments, or of the Projects, and no row of it closes", async () => {
  const { given, db, poll } = world({ "acme/a": [first, second] });
  await poll(0);
  startAgent(db, "#1");
  // GitHub gives #1 with a new title and #2 no longer open, with no change of the mark, so a full read would change both rows.
  given.open["acme/a"] = [{ ...first, title: "A new title" }];
  const changes = totalChanges(db);
  expect(await poll(30_000)).toEqual([{ request: newestOf("acme/a"), status: 304 }]);
  expect(totalChanges(db)).toBe(changes);
  expect(rows(db)).toEqual([
    { key: "#1", source: "acme/a", title: "Issue 1 of acme/a", state: "open" },
    { key: "#2", source: "acme/a", title: "Issue 2 of acme/a", state: "open" },
  ]);
});

test("a new mark reads the source in full: its Issues, the rows that left the open read by ID, the comments, and the Projects", async () => {
  const { given, db, poll, requestsOf } = world({ "acme/a": [first, second] });
  given.answers.set(second.id, { ...second, state: "CLOSED" });
  await poll(0);
  startAgent(db, "#1");
  given.open["acme/a"] = [{ ...first, title: "A new title" }];
  given.updated["acme/a"] = "2026-12-29T01:00:00Z";
  expect(await requestsOf(poll(30_000))).toEqual([newestOf("acme/a"), openOf("acme/a"), byId([second.id]), byId([project.id]), commentsOf([first.id])]);
  expect(rows(db)).toEqual([
    { key: "#1", source: "acme/a", title: "A new title", state: "open" },
    { key: "#2", source: "acme/a", title: "Issue 2 of acme/a", state: "closed" },
  ]);
  expect(signals(db).slice(-2)).toEqual(["#1 changed", "#2 is closed"]);
});

test("5 minutes after its last full read, the poll reads the source in full with the same mark", async () => {
  const { poll, requestsOf } = world({ "acme/a": [first] });
  await poll(0);
  expect(await poll(299_999)).toEqual([{ request: newestOf("acme/a"), status: 304 }]);
  expect(await requestsOf(poll(300_000))).toEqual(fullReadOfA);
});

test("a failed read of the Issues keeps no mark, so the next poll reads the source in full again", async () => {
  const { given, poll, requestsOf, failures } = world({ "acme/a": [first] });
  await poll(0);
  given.updated["acme/a"] = "2026-12-29T01:00:00Z";
  given.openFails = true;
  expect(await poll(30_000)).toEqual([
    { request: newestOf("acme/a"), status: 200 },
    { request: openOf("acme/a"), status: 404 },
    { request: byId([first.id]), status: 200 },
    { request: byId([project.id]), status: 200 },
  ]);
  expect(failures).toMatchObject([{ tracker: "github", source: "acme/a", read: "Issues" }]);
  given.openFails = false;
  expect(await requestsOf(poll(60_000))).toEqual(fullReadOfA);
  expect(await poll(90_000)).toEqual([{ request: newestOf("acme/a"), status: 304 }]);
});

test("a failed read of the mark reads the source in full in each poll and is no failed read, and after a full read that succeeds the same mark skips the source", async () => {
  const { given, poll, requestsOf, failures } = world({ "acme/a": [first] });
  await poll(0);
  given.markFails = true;
  for (const at of [30_000, 60_000]) expect(await requestsOf(poll(at))).toEqual(fullReadOfA);
  expect(failures).toEqual([]);
  given.markFails = false;
  expect(await poll(90_000)).toEqual([{ request: newestOf("acme/a"), status: 304 }]);
});

test("a failed read of the mark and a failed full read forget the mark, so the next poll with the same mark reads the source in full", async () => {
  const { given, poll, requestsOf } = world({ "acme/a": [first] });
  await poll(0);
  given.markFails = true;
  given.openFails = true;
  await poll(30_000);
  given.markFails = false;
  given.openFails = false;
  expect(await requestsOf(poll(60_000))).toEqual(fullReadOfA);
  expect(await poll(90_000)).toEqual([{ request: newestOf("acme/a"), status: 304 }]);
});

test("an Issue that moved from a source that the poll reads into a source whose mark did not change, with another ID, closes its old row with the move", async () => {
  const { given, db, poll } = world({ "acme/a": [githubNode("acme/a", 1)], "acme/b": [] });
  await poll(0, aAndB);
  given.open["acme/a"] = [];
  given.updated["acme/a"] = "2026-12-29T01:00:00Z";
  given.answers.set("I_acme_a_1", githubNode("acme/b", 7));
  expect(await poll(30_000, aAndB)).toEqual([
    { request: newestOf("acme/a"), status: 200 },
    { request: newestOf("acme/b"), status: 304 },
    { request: openOf("acme/a"), status: 200 },
    { request: byId(["I_acme_a_1"]), status: 200 },
  ]);
  expect(rows(db)).toEqual([{ key: "#1", source: "acme/a", title: "Issue 1 of acme/a", state: "closed" }]);
  expect(signals(db).at(-1)).toBe("#1 moved to acme/b as #7");
});

test("the same Issue in a source whose mark did not change keeps its row, because the next full read of that source decides", async () => {
  const { given, db, poll, requestsOf } = world({ "acme/a": [githubNode("acme/a", 1)], "acme/b": [] });
  await poll(0, aAndB);
  given.open["acme/a"] = [];
  given.updated["acme/a"] = "2026-12-29T01:00:00Z";
  given.answers.set("I_acme_a_1", githubNode("acme/a", 1, { repository: { nameWithOwner: "acme/b" } }));
  const changes = totalChanges(db);
  expect(await requestsOf(poll(30_000, aAndB))).toEqual([newestOf("acme/a"), newestOf("acme/b"), openOf("acme/a"), byId(["I_acme_a_1"])]);
  expect(totalChanges(db)).toBe(changes);
  expect(rows(db)).toEqual([{ key: "#1", source: "acme/a", title: "Issue 1 of acme/a", state: "open" }]);
});

test("a source that leaves the config and comes back within 5 minutes with the same mark is read in full, so its rows open again", async () => {
  const { given, db, poll, requestsOf, failures } = world({ "acme/a": [first] });
  given.answers.set(first.id, first);
  await poll(0);
  expect(await requestsOf(poll(30_000, [{ name: "lander", github: [], linear: [] }]))).toEqual([byId([first.id])]);
  expect(rows(db)).toEqual([{ key: "#1", source: "acme/a", title: "Issue 1 of acme/a", state: "closed" }]);
  expect(await requestsOf(poll(60_000))).toEqual(fullReadOfA);
  expect(rows(db)).toEqual([{ key: "#1", source: "acme/a", title: "Issue 1 of acme/a", state: "open" }]);
  expect(failures).toEqual([]);
});

test("a new Repo reads each other source in full in that poll, so its blockers and parents follow the new config", async () => {
  const { poll, requestsOf } = world({ "acme/a": [first], "acme/b": [] });
  await poll(0);
  const requests = await requestsOf(poll(30_000, [...onlyA, { name: "other", github: ["acme/b"], linear: [] }]));
  expect(requests).toEqual([newestOf("acme/a"), newestOf("acme/b"), openOf("acme/a"), openOf("acme/b"), byId([project.id])]);
});

test("a RateLimited in the poll after a source left the config keeps no mark of that source, so its rows open again when it comes back", async () => {
  const { given, db, poll, requestsOf } = world({ "acme/a": [first], "acme/b": [githubNode("acme/b", 3)] });
  given.answers.set("I_acme_b_3", githubNode("acme/b", 3));
  await poll(0, aAndB);
  // The poll closes the row of acme/b, which left the config, and then stops at the read of the Projects.
  given.rateLimited = true;
  await expect(poll(30_000)).rejects.toBeInstanceOf(RateLimited);
  expect(rows(db)).toContainEqual({ key: "#3", source: "acme/b", title: "Issue 3 of acme/b", state: "closed" });
  given.rateLimited = false;
  expect(await requestsOf(poll(60_000, aAndB))).toContain(openOf("acme/b"));
  expect(rows(db)).toContainEqual({ key: "#3", source: "acme/b", title: "Issue 3 of acme/b", state: "open" });
});

test("each poll reads each Linear team in full, because Linear gives no mark", async () => {
  const before = linearBefore(await recording("linear-DATA-issues"));
  const linear = fakeLinear(withProjects((request) => (request.startsWith('POST /graphql {"team":') ? before : linearComments(request))));
  afterAll(() => linear.stop());
  const db = openDatabase(":memory:");
  const marks = sourceMarks();
  const warnings: string[] = [];
  const poll = () => pollIssues(db, { github: fakeGitHub(() => undefined).github, linear: linear.linear }, [{ name: "data", github: [], linear: ["DATA"] }], marks, ({ error }) => warnings.push(error.message), () => 1);
  await poll();
  await poll();
  expect(linear.requests.filter((request) => request.startsWith('POST /graphql {"team":'))).toHaveLength(2);
  expect(warnings).toEqual([]);
});
