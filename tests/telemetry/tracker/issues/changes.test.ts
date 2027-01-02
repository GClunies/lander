import { afterAll, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { undeliveredSignals } from "../../../../src/core/agent.ts";
import type { Config } from "../../../../src/core/config/load.ts";
import { openDatabase } from "../../../../src/core/database.ts";
import { RateLimited } from "../../../../src/telemetry/github.ts";
import { signalMessage } from "../../../../src/telemetry/prompt.ts";
import { pollIssues, sourceMarks } from "../../../../src/telemetry/tracker/issues.ts";
import { linearBefore } from "../before.ts";
import { fakeGitHub, githubComments, issueRepository, planningStatus, recording } from "../../fake-github.ts";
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
/** The GraphQL read of the closed Issues of a GitHub repository that changed since its last full read, at `at`, less 10 minutes for the clocks. */
function closedOf(repo: string, at: number): string {
  const [owner, name] = repo.split("/");
  return `POST /graphql ${JSON.stringify({ since: new Date(at - 600_000).toISOString(), owner, name, after: null })}`;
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
/**
 * A full read of acme/a with `first` as its one open Issue: its open Issues, its closed Issues that changed since the last full read at
 * `last`, or none when the poll knows no last full read, and its Project by ID.
 */
const fullReadOfA = (last: number | null) => [newestOf("acme/a"), openOf("acme/a"), ...(last === null ? [] : [closedOf("acme/a", last)]), byId([project.id])];

const rows = (db: Database) => db.query("SELECT key, source, title, state FROM issue ORDER BY id").all();

/**
 * A new database, new marks, and a fake GitHub whose repositories give their open Issues from `given.open`, their closed Issues that
 * changed from `given.closed`, and the time of their newest change from `given.updated`, and whose read by ID gives the Issues of `given.answers`. A test changes `given` between its polls. With
 * `given.rateLimited`, the read of Projects by ID throws RateLimited.
 */
function world(open: Record<string, unknown[]>) {
  const given = {
    open,
    closed: {} as Record<string, unknown[]>,
    updated: Object.fromEntries(Object.keys(open).map((repo) => [repo, "2026-12-29T00:00:00Z"])),
    answers: new Map<string, unknown>(),
    markFails: false,
    openFails: false,
    answersFail: false,
    rateLimited: false,
  };
  const fake = fakeGitHub(
    withProjects((request) => {
      for (const repo of Object.keys(given.open)) {
        if (request === newestOf(repo)) return given.markFails ? undefined : [{ id: 1, updated_at: given.updated[repo] }];
        if (request === openOf(repo)) return given.openFails ? undefined : openRead(given.open[repo] ?? []);
        if (request.startsWith('POST /graphql {"since":') && request.endsWith(openOf(repo).slice("POST /graphql {".length))) return openRead(given.closed[repo] ?? []);
      }
      if (request.startsWith('POST /graphql {"ids":')) return given.answersFail ? undefined : { data: { nodes: askedIds(request).map((id) => given.answers.get(id) ?? null) } };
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
  expect(await requestsOf(poll(30_000))).toEqual([newestOf("acme/a"), openOf("acme/a"), byId([second.id]), closedOf("acme/a", 0), byId([project.id]), commentsOf([first.id])]);
  expect(rows(db)).toEqual([
    { key: "#1", source: "acme/a", title: "A new title", state: "open" },
    { key: "#2", source: "acme/a", title: "Issue 2 of acme/a", state: "closed" },
  ]);
  expect(signals(db).slice(-2)).toEqual(["the title of #1 changed", "#2 is closed"]);
});

test("closing the last blocker without a merge gives one ready signal, also after another poll", async () => {
  const blocked = githubNode("acme/a", 1, { blockedBy: { nodes: [{ id: second.id }] } });
  const { given, db, poll } = world({ "acme/a": [blocked, second] });
  await poll(0);
  startAgent(db, "#1");
  const count = signals(db).length;
  given.open["acme/a"] = [blocked];
  given.answers.set(second.id, { ...second, state: "CLOSED" });
  await poll(300_000);
  await poll(600_000);
  expect(signals(db).slice(count)).toEqual(["#2 is closed", "#1 is ready, because no Issue blocks it now"]);
});

test("GitHub deletes an Issue with no merge while its agent runs", async () => {
  const { given, db, poll } = world({ "acme/a": [second] });
  await poll(0);
  startAgent(db, "#2");
  db.run("UPDATE agent SET block = 'b', folder = '/agent', started_at = 1");
  given.open["acme/a"] = [];
  await poll(300_000);
  const pending = undeliveredSignals(db, 1);
  expect(signalMessage(pending)).toBe(`[Lander] Automatic message, not from the user.

Signal 2 from GitHub, for #2: #2 was deleted.
Do: Ask the user how to go on.
Link: https://github.com/acme/a/issues/2`);
});

test("5 minutes after its last full read, the poll reads the source in full with the same mark", async () => {
  const { poll, requestsOf } = world({ "acme/a": [first] });
  await poll(0);
  expect(await poll(299_999)).toEqual([{ request: newestOf("acme/a"), status: 304 }]);
  expect(await requestsOf(poll(300_000))).toEqual(fullReadOfA(0));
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
    { request: closedOf("acme/a", 0), status: 200 },
    { request: byId([project.id]), status: 200 },
  ]);
  expect(failures).toMatchObject([{ tracker: "github", source: "acme/a", read: "Issues" }]);
  given.openFails = false;
  expect(await requestsOf(poll(60_000))).toEqual(fullReadOfA(null));
  expect(await poll(90_000)).toEqual([{ request: newestOf("acme/a"), status: 304 }]);
});

test("a failed read of the mark reads the source in full in each poll and is no failed read, and after a full read that succeeds the same mark skips the source", async () => {
  const { given, poll, requestsOf, failures } = world({ "acme/a": [first] });
  await poll(0);
  given.markFails = true;
  for (const at of [30_000, 60_000]) expect(await requestsOf(poll(at))).toEqual(fullReadOfA(at - 30_000));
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
  expect(await requestsOf(poll(60_000))).toEqual(fullReadOfA(null));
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
    { request: closedOf("acme/a", 0), status: 200 },
  ]);
  expect(rows(db)).toEqual([{ key: "#1", source: "acme/a", title: "Issue 1 of acme/a", state: "closed" }]);
  expect(signals(db).at(-1)).toBe("#1 moved to acme/b as #7");
});

test("the same Issue in a source whose mark did not change keeps its row, because the next full read of that source decides", async () => {
  const { given, db, poll, requestsOf } = world({ "acme/a": [githubNode("acme/a", 1)], "acme/b": [] });
  await poll(0, aAndB);
  given.open["acme/a"] = [];
  given.updated["acme/a"] = "2026-12-29T01:00:00Z";
  given.answers.set("I_acme_a_1", githubNode("acme/a", 1, { repository: issueRepository("acme/b") }));
  const changes = totalChanges(db);
  expect(await requestsOf(poll(30_000, aAndB))).toEqual([newestOf("acme/a"), newestOf("acme/b"), openOf("acme/a"), byId(["I_acme_a_1"]), closedOf("acme/a", 0)]);
  expect(totalChanges(db)).toBe(changes);
  expect(rows(db)).toEqual([{ key: "#1", source: "acme/a", title: "Issue 1 of acme/a", state: "open" }]);
});

test("a source that leaves the config and comes back within 5 minutes with the same mark is read in full, so its rows open again", async () => {
  const { given, db, poll, requestsOf, failures } = world({ "acme/a": [first] });
  given.answers.set(first.id, first);
  await poll(0);
  expect(await requestsOf(poll(30_000, [{ name: "lander", github: [], linear: [] }]))).toEqual([byId([first.id])]);
  expect(rows(db)).toEqual([{ key: "#1", source: "acme/a", title: "Issue 1 of acme/a", state: "closed" }]);
  expect(await requestsOf(poll(60_000))).toEqual(fullReadOfA(null));
  expect(rows(db)).toEqual([{ key: "#1", source: "acme/a", title: "Issue 1 of acme/a", state: "open" }]);
  expect(failures).toEqual([]);
});

/** The state, the name and the place of the status, and the phase of each row, by the key of its Issue. */
const statusRows = (db: Database) =>
  db
    .query<Record<string, string | number | null>, []>("SELECT key, state, json_extract(status, '$.name') AS status, status_position, phase FROM issue ORDER BY id")
    .all()
    .map((row) => Object.values(row).filter((value) => value !== null).join(" "));

test("a status that changed in GitHub shows after one poll when the mark moved, and after the full read of 5 minutes when it did not, with one signal", async () => {
  const { given, db, poll } = world({ "acme/a": [first] });
  await poll(0);
  const count = signals(db).length;
  given.open["acme/a"] = [{ ...first, status: planningStatus("Todo"), updatedAt: "2026-12-29T01:00:00Z" }];
  given.updated["acme/a"] = "2026-12-29T01:00:00Z";
  await poll(30_000);
  expect(statusRows(db)).toEqual(["#1 open Todo 2 planned"]);
  expect(signals(db).slice(count)).toEqual(["#1 changed"]);
  given.open["acme/a"] = [{ ...first, status: planningStatus("In progress"), updatedAt: "2026-12-29T01:00:00Z" }];
  await poll(329_999);
  expect(statusRows(db)).toEqual(["#1 open Todo 2 planned"]);
  await poll(330_000);
  expect(statusRows(db)).toEqual(["#1 open In progress 3 started"]);
  expect(signals(db).slice(count)).toEqual(["#1 changed", "#1 changed"]);
});

test("a change of only the place or the category of a status changes the row of its Issue and gives no signal", async () => {
  const { given, db, poll } = world({ "acme/a": [githubNode("acme/a", 1, { status: planningStatus("Todo") })] });
  await poll(0);
  const count = signals(db).length;
  const repository = { ...issueRepository("acme/a"), planningStatuses: { nodes: issueRepository("acme/a").planningStatuses.nodes.toReversed() } };
  given.open["acme/a"] = [githubNode("acme/a", 1, { status: { ...planningStatus("Todo"), category: { key: "started" } }, repository })];
  await poll(300_000);
  expect(statusRows(db)).toEqual(["#1 open Todo 5 started"]);
  expect(signals(db)).toHaveLength(count);
});

/** The rows as migration 34 leaves the rows of GitHub Issues from before it: with no status and no phase. */
const asMigrated = (db: Database) => db.run("UPDATE issue SET status = NULL, status_position = NULL, phase = NULL");

test("the first read of an open Issue after migration 34 writes its status and its phase with no signal, and a change of another field with it gives its signal", async () => {
  const { given, db, poll } = world({ "acme/a": [first, second] });
  await poll(0);
  asMigrated(db);
  const count = signals(db).length;
  given.open["acme/a"] = [{ ...first, status: planningStatus("Todo") }, { ...second, title: "A new title", status: planningStatus("In review") }];
  await poll(300_000);
  expect(statusRows(db)).toEqual(["#1 open Todo 2 planned", "#2 open In review 4 started"]);
  expect(signals(db).slice(count)).toEqual(["the title of #2 changed"]);
});

test("the first poll of a run reads each closed Issue of its sources by ID, one that moved too, and writes only its status and its phase with no signal, and a deleted Issue keeps its row", async () => {
  const nodes = [1, 2, 3, 4].map((number) => githubNode("acme/a", number));
  const { given, db, poll, requestsOf, failures } = world({ "acme/a": nodes, "acme/b": [] });
  await poll(0);
  asMigrated(db);
  db.run("UPDATE issue SET state = 'closed' WHERE key <> '#1'");
  given.open["acme/a"] = nodes.slice(0, 1);
  given.answers.set("I_acme_a_2", githubNode("acme/a", 2, { title: "A new title", state: "CLOSED", status: planningStatus("Not planned") }));
  given.answers.set("I_acme_a_4", githubNode("acme/b", 7, { state: "CLOSED" }));
  const count = signals(db).length;
  // Another set of sources forgets what the run read, as a new run does.
  expect(await requestsOf(poll(30_000, aAndB))).toContain(byId(["I_acme_a_2", "I_acme_a_3", "I_acme_a_4"]));
  expect(statusRows(db)).toEqual(["#1 open backlog", "#2 closed Not planned 6 cancelled", "#3 closed", "#4 closed completed"]);
  expect(rows(db)).toContainEqual({ key: "#2", source: "acme/a", title: "Issue 2 of acme/a", state: "closed" });
  expect(signals(db)).toHaveLength(count);
  const changes = totalChanges(db);
  expect(await requestsOf(poll(330_000, aAndB))).not.toContain(byId(["I_acme_a_2", "I_acme_a_3", "I_acme_a_4"]));
  expect(totalChanges(db)).toBe(changes);
  expect(failures).toEqual([]);
});

test("a closed Issue that no agent works on shows a status that changes in GitHub, with no signal, and a closed Issue that is no row gets none", async () => {
  const { given, db, poll } = world({ "acme/a": [first, second] });
  given.answers.set(second.id, { ...second, state: "CLOSED", status: planningStatus("Done") });
  await poll(0);
  given.open["acme/a"] = [first];
  given.updated["acme/a"] = "2026-12-29T01:00:00Z";
  await poll(30_000);
  expect(statusRows(db)).toEqual(["#1 open backlog", "#2 closed Done 5 completed"]);
  const count = signals(db).length;
  given.closed["acme/a"] = [{ ...second, state: "CLOSED", status: planningStatus("Not planned") }, githubNode("acme/a", 9, { state: "CLOSED", status: planningStatus("Done") })];
  given.updated["acme/a"] = "2026-12-29T02:00:00Z";
  await poll(60_000);
  expect(statusRows(db)).toEqual(["#1 open backlog", "#2 closed Not planned 6 cancelled"]);
  expect(signals(db)).toHaveLength(count);
});

test("a failed read of the closed Issues is a failed read of their source, and the next poll reads each of them again", async () => {
  const { given, db, poll, failures } = world({ "acme/a": [second] });
  await poll(0);
  asMigrated(db);
  db.run("UPDATE issue SET state = 'closed'");
  given.open["acme/a"] = [];
  given.open["acme/b"] = [];
  given.answers.set(second.id, { ...second, state: "CLOSED" });
  given.answersFail = true;
  await poll(30_000, aAndB);
  expect(failures).toMatchObject([{ tracker: "github", source: "acme/a", read: "Issues" }]);
  expect(statusRows(db)).toEqual(["#2 closed"]);
  given.answersFail = false;
  await poll(60_000, aAndB);
  expect(statusRows(db)).toEqual(["#2 closed completed"]);
});

test("a Linear status that changed while Lander moved from version 33 to 34 gives its signal, and the status that the row had gives none", async () => {
  const before = linearBefore(await recording("linear-DATA-issues"));
  const [node, other] = before.data.issues.nodes;
  let updatedAt = node?.updatedAt;
  const open = () => ({ data: { issues: { ...before.data.issues, nodes: [{ ...node, updatedAt }, other] } } });
  const linear = fakeLinear(withProjects((request) => (request.startsWith('POST /graphql {"team":') ? open() : request.startsWith('POST /graphql {"since":') ? { data: { issues: { ...before.data.issues, nodes: [] } } } : undefined)));
  afterAll(() => linear.stop());
  const db = openDatabase(":memory:");
  const poll = () => pollIssues(db, { github: fakeGitHub(() => undefined).github, linear: linear.linear }, [{ name: "data", github: [], linear: ["DATA"] }], sourceMarks(), ({ error }) => { throw error; }, () => 1);
  await poll();
  db.run("UPDATE issue SET status_position = NULL, phase = NULL");
  db.run("UPDATE issue SET status = json_object('id', 'ws_old', 'name', 'Doing') WHERE source_id = ?", [String(node?.id)]);
  const count = signals(db).length;
  updatedAt = "2026-12-30T00:00:00.000Z";
  await poll();
  expect(signals(db).slice(count)).toEqual([`${node?.identifier} changed`]);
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
  const linear = fakeLinear(withProjects((request) => (request.startsWith('POST /graphql {"team":') ? before : request.startsWith('POST /graphql {"since":') ? { data: { issues: { ...before.data.issues, nodes: [] } } } : linearComments(request))));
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
