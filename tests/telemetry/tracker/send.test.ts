import type { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { join } from "node:path";
import { checkConfig } from "../../../src/core/config/load.ts";
import { openDatabase } from "../../../src/core/database.ts";
import { addDelete, readDeleteSubject } from "../../../src/core/sync/delete.ts";
import { readIssueValues } from "../../../src/core/sync/values.ts";
import type { Change } from "../../../src/core/sync/change.ts";
import { addCreate, addEdit, type NewIssue, readWrites } from "../../../src/core/sync/write.ts";
import { readWork } from "../../../src/core/work.ts";
import { GitHubError, RateLimited, Refused } from "../../../src/telemetry/github.ts";
import { pollWarnings } from "../../../src/telemetry/process/background.ts";
import { recordIssue } from "../../../src/telemetry/tracker/issue-rows.ts";
import { pollIssues, sourceMarks } from "../../../src/telemetry/tracker/issues.ts";
import { sendWrites, type Writer } from "../../../src/telemetry/tracker/send.ts";
import { connectWriters } from "../../../src/telemetry/tracker/write.ts";
import { scratchFolder } from "../../scratch.ts";
import { fakeGitHub, recording } from "../fake-github.ts";
import { linearBefore } from "./before.ts";
import { fakeLinear } from "./fake-linear.ts";
import { withProjects } from "./fake-projects.ts";
import { Stop, syncWorld } from "./model.ts";

const repos = [{ name: "data", github: ["acme/data"], linear: ["DATA"] }];
const noFields: Omit<NewIssue, "id" | "title"> = { body: "", labels: [], assignees: [], milestone: null, projects: [], status: null, priority: null, due_date: null };

test("each field of a GitHub Issue goes out with one mutation, and its write is done only when a read by ID shows the new value", async () => {
  const world = syncWorld();
  const { db, idOf, sent, send, outcomes } = world;
  const changes: [string, Change][] = [
    ["#14", { field: "title", kind: "set", value: "Export all" }],
    ["#14", { field: "body", kind: "set", value: "Each row." }],
    ["#14", { field: "status", kind: "set", value: { project: { id: "p1", name: "Billing" }, name: "QA" } }],
    ["#14", { field: "labels", kind: "add", value: { id: "l2", name: "docs" } }],
    ["#14", { field: "labels", kind: "remove", value: { id: "l1", name: "bug" } }],
    ["#14", { field: "assignees", kind: "add", value: { id: "u2", name: "hubot" } }],
    ["#14", { field: "assignees", kind: "remove", value: { id: "u1", name: "mona" } }],
    ["#14", { field: "milestone", kind: "set", value: { id: "m1", name: "v1" } }],
    ["#14", { field: "blockers", kind: "add", value: { id: "i15", key: "#15" } }],
    ["#15", { field: "projects", kind: "add", value: { id: "p2", name: "Roadmap" } }],
    ["#15", { field: "state", kind: "set", value: "closed" }],
  ];
  for (const [key, change] of changes) addEdit(db, readIssueValues(db, idOf(key)), change, 1_000);
  world.github.state.lag = true;
  await send();
  // The read right after the first mutation still gave #14 as it was, so its write waits for the next run.
  expect(outcomes().filter(({ outcome }) => outcome === null)).toEqual([{ field: "title", outcome: null, reason: null }]);
  await send();
  expect(outcomes().map(({ outcome }) => outcome)).toEqual(changes.map(() => "done"));
  expect(sent).toEqual([
    'github #14 title set "Export all"',
    'github #14 body set "Each row."',
    "github #14 status Billing QA",
    'github #14 labels add {"id":"l2","name":"docs"}',
    'github #14 labels remove {"id":"l1","name":"bug"}',
    'github #14 assignees add {"id":"u2","name":"hubot"}',
    'github #14 assignees remove {"id":"u1","name":"mona"}',
    'github #14 milestone set {"id":"m1","name":"v1"}',
    'github #14 blockers add {"id":"i15","key":"#15"}',
    'github #15 projects add {"id":"p2","name":"Roadmap"}',
    'github #15 state set "closed"',
  ]);
  // Telemetry wrote each Issue as the read gave it, so the next write of a field has the new value as its base.
  const { values } = readIssueValues(db, idOf("#14"));
  expect(values).toMatchObject({ title: "Export all", body: "Each row.", labels: ["docs"], assignees: [{ id: "u2", name: "hubot" }], milestone: { id: "m1", name: "v1" }, blockers: [{ id: "i15", key: "#15" }] });
  expect(values.status).toEqual([{ project: null, option: null }, { project: { id: "p1", name: "Billing" }, option: { id: "st2", name: "QA" } }]);
  expect(readIssueValues(db, idOf("#15")).values).toMatchObject({ state: "closed", projects: [{ id: "p2", name: "Roadmap" }] });
  await send();
  expect(sent).toHaveLength(changes.length);
});

test("each field of a Linear Issue goes out with one mutation, and its write is done only when a read by ID shows the new value", async () => {
  const { db, idOf, sent, send, outcomes } = syncWorld();
  const changes: [string, Change][] = [
    ["DATA-7", { field: "title", kind: "set", value: "Import all" }],
    ["DATA-7", { field: "body", kind: "set", value: "Each file." }],
    ["DATA-7", { field: "status", kind: "set", value: { project: null, name: "In Progress" } }],
    ["DATA-7", { field: "labels", kind: "add", value: { id: "ll1", name: "Bug" } }],
    ["DATA-7", { field: "assignees", kind: "set", value: { id: "lu1", name: "Mona Lisa" } }],
    ["DATA-7", { field: "milestone", kind: "set", value: { id: "lm1", name: "Beta" } }],
    ["DATA-7", { field: "priority", kind: "set", value: 1 }],
    ["DATA-7", { field: "due_date", kind: "set", value: "2026-12-31" }],
    ["DATA-7", { field: "estimate", kind: "set", value: null }],
    ["DATA-7", { field: "blockers", kind: "add", value: { id: "lin-8", key: "DATA-8" } }],
    ["DATA-8", { field: "projects", kind: "set", value: { id: "lp2", name: "Export" } }],
    ["DATA-8", { field: "estimate", kind: "set", value: { id: "5", name: "L" } }],
  ];
  for (const [key, change] of changes) addEdit(db, readIssueValues(db, idOf(key)), change, 1_000);
  await send();
  expect(outcomes().map(({ outcome }) => outcome)).toEqual(changes.map(() => "done"));
  expect(sent).toEqual([
    'linear DATA-7 title set "Import all"',
    'linear DATA-7 body set "Each file."',
    "linear DATA-7 status In Progress",
    'linear DATA-7 labels add {"id":"ll1","name":"Bug"}',
    'linear DATA-7 assignees set {"id":"lu1","name":"Mona Lisa"}',
    'linear DATA-7 milestone set {"id":"lm1","name":"Beta"}',
    "linear DATA-7 priority set 1",
    'linear DATA-7 due_date set "2026-12-31"',
    "linear DATA-7 estimate set null",
    'linear DATA-7 blockers add {"id":"lin-8","key":"DATA-8"}',
    'linear DATA-8 projects set {"id":"lp2","name":"Export"}',
    'linear DATA-8 estimate set {"id":"5","name":"L"}',
  ]);
  expect(readIssueValues(db, idOf("DATA-7")).values).toMatchObject({
    title: "Import all",
    status: [{ project: null, option: { id: "ws2", name: "In Progress" } }],
    assignees: [{ id: "lu1", name: "Mona Lisa" }],
    priority: 1,
    due_date: "2026-12-31",
    estimate: null,
  });
  expect(readIssueValues(db, idOf("DATA-8")).values.estimate).toEqual({ id: "5", name: "L" });
});

test("a move of a Linear Issue waits for each earlier write of its Issue, each later write of its Issue waits for the move, and the writes of another Issue go out", async () => {
  const { db, idOf, sent, send, outcomes, linear } = syncWorld();
  db.run("INSERT INTO option (tracker, source, kind, parent, source_id, name) VALUES ('linear', 'DATA', 'team', NULL, 't1', 'Data'), ('linear', 'OPS', 'team', NULL, 't2', 'Operations')");
  const changes: [string, Change][] = [
    ["DATA-7", { field: "priority", kind: "set", value: 1 }],
    ["DATA-7", { field: "team", kind: "set", value: "OPS" }],
    ["DATA-7", { field: "labels", kind: "add", value: { id: "ll1", name: "Bug" } }],
    ["DATA-8", { field: "priority", kind: "set", value: 2 }],
  ];
  for (const [key, change] of changes) addEdit(db, readIssueValues(db, idOf(key)), change, 1_000);
  // The read right after the first mutation still gives DATA-7 as it was, so its priority stays pending in the first run.
  linear.state.lag = true;
  // A run tells whether a move settled, so telemetry polls at once for the moved Issue.
  expect(await send()).toBe(false);
  expect(sent).toEqual(["linear DATA-7 priority set 1", "linear DATA-8 priority set 2"]);
  expect(outcomes().map(({ field, outcome }) => [field, outcome])).toEqual([
    ["priority", null],
    ["team", null],
    ["labels", null],
    ["priority", "done"],
  ]);
  expect(await send()).toBe(true);
  expect(sent.slice(2)).toEqual(['linear OPS-1 team set "OPS"', 'linear OPS-1 labels add {"id":"ll1","name":"Bug"}']);
  expect(outcomes().map(({ outcome }) => outcome)).toEqual(["done", "done", "done", "done"]);
});

test("a create makes one Issue in its source, and its write links to the row of the Issue when a read by ID gives it", async () => {
  const { db, sent, send } = syncWorld();
  const github = addCreate(db, repos, { repo: "data", tracker: "github", source: "acme/data" }, { ...noFields, title: "Audit", labels: [{ id: "l2", name: "docs" }] }, 1_000);
  const linear = addCreate(db, repos, { repo: "data", tracker: "linear", source: "DATA" }, { ...noFields, title: "Audit", priority: 2 }, 1_000);
  await send();
  expect(sent).toEqual(["github create Audit", "linear create Audit"]);
  const [made, madeInLinear] = readWrites(db, { ids: [github, linear] });
  expect(made).toMatchObject({ outcome: "done", sent_at: 1_000 });
  // Telemetry records the ID that GitHub gave as soon as the create returns.
  expect(made?.kind === "create" ? made.value.id : undefined).toBe("I_100");
  expect(madeInLinear).toMatchObject({ outcome: "done", sent_at: 1_000 });
  expect(readIssueValues(db, made?.issue_id ?? 0)).toMatchObject({ key: "#100", values: { title: "Audit", labels: ["docs"] } });
  expect(readIssueValues(db, madeInLinear?.issue_id ?? 0)).toMatchObject({ source_id: madeInLinear?.kind === "create" ? madeInLinear.value.id : "", key: "DATA-100" });
});

/** The writer, with a stop of telemetry right after each mutation and each create reaches the Tracker, before telemetry has its answer. */
function stopsAfterEachCall(writer: Writer): Writer {
  return {
    ...writer,
    send: async (issue, change) => {
      await writer.send(issue, change);
      throw new Stop();
    },
    setText: async (change) => {
      await writer.setText(change);
      throw new Stop();
    },
    create: async (source, value) => {
      await writer.create(source, value);
      throw new Stop();
    },
  };
}

test("a stop of telemetry between the call to the Tracker and the record of the write applies each change one time, and a create makes one Issue", async () => {
  const { db, poll, idOf, sent, send, writers, github, linear } = syncWorld();
  addEdit(db, readIssueValues(db, idOf("#14")), { field: "title", kind: "set", value: "Export all" }, 1_000);
  addEdit(db, readIssueValues(db, idOf("DATA-7")), { field: "priority", kind: "set", value: 1 }, 1_000);
  const creates = [
    addCreate(db, repos, { repo: "data", tracker: "github", source: "acme/data" }, { ...noFields, title: "Audit" }, 1_000),
    addCreate(db, repos, { repo: "data", tracker: "linear", source: "DATA" }, { ...noFields, title: "Audit" }, 1_000),
  ];
  const stopping = { github: stopsAfterEachCall(writers.github), linear: stopsAfterEachCall(writers.linear) };
  // A stop ends the run, as it ends the process. Each run that starts again reads each Issue that a run before it changed, finds the
  // change, and settles its write with no second call, and then the next write stops it.
  for (let run = 0; run < 4; run += 1) await expect(sendWrites(poll, stopping, repos)).rejects.toThrow(Stop);
  expect(sent).toEqual(['github #14 title set "Export all"', "linear DATA-7 priority set 1", "github create Audit", "linear create Audit"]);
  expect(readWrites(db, "pending").map(({ field, tracker }) => `${tracker} ${field}`)).toEqual(["linear issue"]);
  await send();
  expect(sent).toHaveLength(4);
  expect(readWrites(db, { issue: idOf("#14") }).concat(readWrites(db, { issue: idOf("DATA-7") })).map(({ outcome }) => outcome)).toEqual(["done", "done"]);
  const made = readWrites(db, { ids: creates });
  expect(made.map(({ outcome }) => outcome)).toEqual(["done", "done"]);
  expect([...github.world.values(), ...linear.world.values()].filter(({ title }) => title === "Audit")).toHaveLength(2);
  expect(made.map(({ issue_id }) => readIssueValues(db, issue_id ?? 0).key)).toEqual(["#100", "DATA-100"]);
});

test("a create that goes out again after a stop links its Issue, and makes no second Issue, also when a delete of that Issue waits for it", async () => {
  const { db, poll, idOf, sent, send, writers, github } = syncWorld();
  const create = addCreate(db, repos, { repo: "data", tracker: "github", source: "acme/data" }, { ...noFields, title: "Audit" }, 1_000);
  await expect(sendWrites(poll, { ...writers, github: stopsAfterEachCall(writers.github) }, repos)).rejects.toThrow(Stop);
  // A poll reads the new Issue before the create settles, and the user deletes the Issue.
  const made = github.world.get("I_100");
  if (made === undefined) throw new Error("The create made I_100.");
  db.transaction(() => recordIssue(poll, "github", made, 1, [1]))();
  const [remove] = addDelete(db, readDeleteSubject(db, { kind: "issue", id: idOf("#100") }, repos), "keep", 1_000);
  await send();
  expect(sent).toEqual(["github create Audit", "github delete #100"]);
  expect(readWrites(db, { ids: [create, remove ?? 0] }).map(({ outcome }) => outcome)).toEqual(["done", "done"]);
});

test("a GitHub create whose read by ID did not give the Issue yet reads the Issue by the ID that GitHub gave on the next run, with no search and no second create", async () => {
  const { db, sent, send, writers } = syncWorld();
  const id = addCreate(db, repos, { repo: "data", tracker: "github", source: "acme/data" }, { ...noFields, title: "Audit" }, 1_000);
  const { made, current } = writers.github;
  const searches: (string | null)[] = [];
  writers.github.made = async (source, value, sentAt) => {
    searches.push(value.id);
    return made(source, value, sentAt);
  };
  // The first read by ID after the create does not give the new Issue yet, as a read right after a write of GitHub can.
  let late = true;
  writers.github.current = async (ids) => {
    const answers = await current(ids);
    if (late && answers.has("I_100")) {
      late = false;
      return new Map([...answers].map(([each, answer]) => [each, each === "I_100" ? null : answer]));
    }
    return answers;
  };
  await send();
  expect(readWrites(db, { ids: [id] })[0]).toMatchObject({ outcome: null, value: { id: "I_100" } });
  await send();
  expect(sent).toEqual(["github create Audit"]);
  expect(searches).toEqual([null, "I_100"]);
  expect(readWrites(db, { ids: [id] })[0]).toMatchObject({ outcome: "done" });
});

test("a write of a field that a person changed in the Tracker after the last read of Lander is skipped with the value of the Tracker, and Lander sends nothing", async () => {
  const { db, idOf, sent, send, outcomes, github, linear } = syncWorld();
  addEdit(db, readIssueValues(db, idOf("#14")), { field: "title", kind: "set", value: "Export all" }, 1_000);
  addEdit(db, readIssueValues(db, idOf("#14")), { field: "status", kind: "set", value: { project: { id: "p1", name: "Billing" }, name: "QA" } }, 1_000);
  addEdit(db, readIssueValues(db, idOf("DATA-7")), { field: "priority", kind: "set", value: 1 }, 1_000);
  addEdit(db, readIssueValues(db, idOf("DATA-7")), { field: "estimate", kind: "set", value: { id: "5", name: "L" } }, 1_000);
  const issue14 = github.world.get("i14");
  const data7 = linear.world.get("lin-7");
  if (issue14 === undefined || data7 === undefined) throw new Error("The world has #14 and DATA-7.");
  issue14.title = "Export rows";
  const [billing] = issue14.projects;
  if (billing !== undefined) billing.status = { id: "st3", name: "Done" };
  data7.priority = 4;
  data7.estimate = 8;
  await send();
  expect(sent).toEqual([]);
  expect(outcomes()).toEqual([
    { field: "title", outcome: "skipped", reason: 'The title of #14 changed in GitHub to "Export rows" after Lander read it, so Lander kept it.' },
    { field: "status", outcome: "skipped", reason: 'The status of #14 in the GitHub Project "Billing" changed to "Done" after Lander read it, so Lander kept it.' },
    { field: "priority", outcome: "skipped", reason: 'The priority of DATA-7 changed in Linear to low after Lander read it, so Lander kept it.' },
    { field: "estimate", outcome: "skipped", reason: 'The estimate of DATA-7 changed in Linear to 8 after Lander read it, so Lander kept it.' },
  ]);
  expect(readIssueValues(db, idOf("#14")).values.title).toBe("Export rows");
});

test("an edit keeps as its base the value that the user saw, so a value that a poll stored while the form was open wins", async () => {
  const { db, idOf, sent, send, outcomes, github, poll } = syncWorld();
  const seen = readIssueValues(db, idOf("#14"));
  const issue14 = github.world.get("i14");
  if (issue14 === undefined) throw new Error("The world has #14.");
  issue14.title = "Export rows";
  db.transaction(() => recordIssue(poll, "github", issue14, 1, [1]))();
  addEdit(db, seen, { field: "title", kind: "set", value: "Export all" }, 1_000);
  await send();
  expect(sent).toEqual([]);
  expect(outcomes()).toEqual([{ field: "title", outcome: "skipped", reason: 'The title of #14 changed in GitHub to "Export rows" after Lander read it, so Lander kept it.' }]);
});

test("a write takes the value of the write of its field before it as a base only when Lander sent that write, so a value that a person set wins", async () => {
  const { db, idOf, sent, send, outcomes, github } = syncWorld();
  addEdit(db, readIssueValues(db, idOf("#14")), { field: "title", kind: "set", value: "Export all" }, 1_000);
  addEdit(db, readIssueValues(db, idOf("#14")), { field: "title", kind: "set", value: "Export each row" }, 1_000);
  const issue14 = github.world.get("i14");
  if (issue14 === undefined) throw new Error("The world has #14.");
  // A person set the value of the first write before it went out, so the first write is done with no send.
  issue14.title = "Export all";
  await send();
  expect(sent).toEqual([]);
  expect(outcomes()).toEqual([
    { field: "title", outcome: "done", reason: null },
    { field: "title", outcome: "skipped", reason: 'The title of #14 changed in GitHub to "Export all" after Lander read it, so Lander kept it.' },
  ]);
});

test("a second write of a field that the user made before the first one went out is not skipped for the value of the first", async () => {
  const { db, idOf, sent, send, outcomes } = syncWorld();
  addEdit(db, readIssueValues(db, idOf("#14")), { field: "title", kind: "set", value: "Export all" }, 1_000);
  addEdit(db, readIssueValues(db, idOf("#14")), { field: "title", kind: "set", value: "Export each row" }, 1_000);
  await send();
  expect(sent).toEqual(['github #14 title set "Export all"', 'github #14 title set "Export each row"']);
  expect(outcomes().map(({ outcome }) => outcome)).toEqual(["done", "done"]);
});

test("a write that the Tracker refuses fails with the reason and one warning, and Lander sends it no more", async () => {
  const { db, idOf, sent, send, outcomes, warnings, writers, github } = syncWorld();
  addEdit(db, readIssueValues(db, idOf("#14")), { field: "milestone", kind: "set", value: { id: "m1", name: "v1" } }, 1_000);
  addEdit(db, readIssueValues(db, idOf("#15")), { field: "title", kind: "set", value: "Report all" }, 1_000);
  const { send: sendChange } = writers.github;
  writers.github.send = async (issue, change) => {
    if (change.field === "milestone") throw new Refused("POST /graphql", "Resource not accessible by integration", "refused");
    return sendChange(issue, change);
  };
  github.world.delete("i15");
  await send();
  await send();
  expect(sent).toEqual([]);
  expect(outcomes()).toEqual([
    { field: "milestone", outcome: "failed", reason: "GitHub refused the write: Resource not accessible by integration" },
    { field: "title", outcome: "failed", reason: "#15 was deleted in GitHub." },
  ]);
  expect(warnings).toEqual([
    "The write 1 failed: GitHub refused the write: Resource not accessible by integration",
    "The write 2 failed: #15 was deleted in GitHub.",
  ]);
});

test("a write that a failure of the network stops stays pending, with one warning for each run of failures, and goes out when the failure ends", async () => {
  const world = syncWorld();
  const { db, idOf, sent, send, outcomes, writers, poll } = world;
  const lines: string[] = [];
  const { warn, endPoll } = pollWarnings((line) => lines.push(line), () => undefined, () => 0);
  poll.warn = warn;
  addEdit(db, readIssueValues(db, idOf("#14")), { field: "title", kind: "set", value: "Export all" }, 1_000);
  addEdit(db, readIssueValues(db, idOf("#14")), { field: "title", kind: "set", value: "Export each row" }, 1_000);
  addEdit(db, readIssueValues(db, idOf("DATA-7")), { field: "priority", kind: "set", value: 1 }, 1_000);
  const { current } = writers.github;
  let failure: Error | undefined = new GitHubError("POST /graphql", "GitHub answered 502.", "unavailable");
  writers.github.current = (ids) => (failure === undefined ? current(ids) : Promise.reject(failure));
  for (let run = 0; run < 3; run += 1) {
    await send();
    endPoll();
  }
  failure = new RateLimited(5_000);
  await send();
  endPoll();
  // The second write of the title waits for the first, and Linear does not wait for GitHub.
  expect(sent).toEqual(["linear DATA-7 priority set 1"]);
  expect(outcomes().map(({ outcome }) => outcome)).toEqual([null, null, "done"]);
  failure = undefined;
  await send();
  endPoll();
  expect(outcomes().map(({ outcome }) => outcome)).toEqual(["done", "done", "done"]);
  expect(lines).toEqual([
    "Lander could not send the write 1 to #14, so it tries again. GitHub answered 502.",
    "GitHub rate limit: telemetry waits until 1970-01-01T00:00:05.000Z.",
    "stopped after 2 more polls: Lander could not send the write 1 to #14, so it tries again. GitHub answered 502.",
  ]);
});

// A move of DATA-155 to the Linear team OPS, through the writer of Linear and the polls of telemetry, against a fake Linear that answers
// with the recorded Issues of the team DATA. Linear keeps the ID of the Issue on a move and gives it the key OPS-12.

const page = (nodes: unknown[]) => ({ data: { issues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes } } });

/** The config of the Repos with the Linear teams, each Repo by the name of its team in lower case. */
async function configOf(teams: string[]) {
  const root = scratchFolder("lander-move-");
  const names = teams.map((team) => team.toLowerCase());
  for (const name of names) await Bun.write(join(root, name, ".lander.toml"), "rungs = []\n");
  return checkConfig(join(root, "config.toml"), teams.map((team, at) => `[[repos]]\npath = "${join(root, names[at] ?? "")}"\nlinear = ["${team}"]\n`).join("\n"));
}

/**
 * A fake Linear with the recorded Issues of DATA, the teams DATA and OPS, and the mutations that move an Issue and set its priority. The
 * move of DATA-155 goes out with a write of its priority, made after it, when `priority` is true.
 */
async function moveWorld(teams: string[], priority = false) {
  const before = linearBefore(await recording("linear-DATA-issues"));
  const found = before.data.issues.nodes.find((each) => each.identifier === "DATA-155");
  if (found === undefined) throw new Error("The recording has no DATA-155.");
  const sourceId = found["id"];
  const node = { ...found, trashed: null, archivedAt: null };
  const moved = { ...node, identifier: "OPS-12", url: "https://linear.app/acme/issue/OPS-12", team: { key: "OPS" } };
  const others = before.data.issues.nodes.filter((each) => each.identifier !== "DATA-155");
  const state = { moved: false, priority: Number(found["priority"]) };
  const current = () => ({ ...(state.moved ? moved : node), priority: state.priority });
  const queries: string[] = [];
  const linear = fakeLinear(
    withProjects((request, query) => {
      queries.push(query);
      const variables = JSON.parse(request.slice("POST /graphql ".length));
      if (variables.team === "DATA") return page(state.moved ? others : [...others, current()]);
      if (variables.team === "OPS") return page(state.moved ? [current()] : []);
      if (Array.isArray(variables.ids)) return page(variables.ids.includes(sourceId) ? [current()] : []);
      if (variables.key === "OPS") return { data: { teams: { nodes: [{ id: "team-ops", states: { nodes: [] } }] } } };
      if (variables.id === sourceId && variables.value === "team-ops" && query.includes("teamId: $value")) {
        state.moved = true;
        return { data: { issueUpdate: { success: true } } };
      }
      if (variables.id === sourceId && query.includes("priority: $value")) {
        state.priority = variables.value;
        return { data: { issueUpdate: { success: true } } };
      }
      return undefined;
    }),
  );
  const db = openDatabase(":memory:");
  const config = await configOf(teams);
  const warnings: string[] = [];
  const github = fakeGitHub(() => undefined).github;
  const poll = () => pollIssues(db, { github, linear: linear.linear }, config.repos, sourceMarks(), ({ error }) => warnings.push(error.message), () => 1);
  await poll();
  db.run("INSERT INTO option (tracker, source, kind, parent, source_id, name) VALUES ('linear', 'DATA', 'team', NULL, 'team-data', 'Data'), ('linear', 'OPS', 'team', NULL, 'team-ops', 'Operations')");
  const id = db.query<{ id: number }, []>("SELECT id FROM issue WHERE key = 'DATA-155'").get()?.id ?? 0;
  const write = addEdit(db, readIssueValues(db, id), { field: "team", kind: "set", value: "OPS" }, 1);
  if (priority) addEdit(db, readIssueValues(db, id), { field: "priority", kind: "set", value: state.priority === 1 ? 2 : 1 }, 1);
  const settledMove = await sendWrites({ db, github, warn: (message) => warnings.push(message), now: () => 2 }, connectWriters(github, linear.linear), config.repos);
  const row = () => db.query("SELECT issue.id, repo.name AS repo, issue.source, issue.key, issue.state FROM issue JOIN repo ON repo.id = issue.repo_id WHERE issue.id = ?").get(id);
  return { db, config, queries, warnings, poll, id, write, settledMove, row, state, [Symbol.dispose]: () => linear.stop() };
}

/** The keys of the Issues of the Repo on the board. */
function shownKeys(db: Database, config: Awaited<ReturnType<typeof configOf>>, repo: string): string[] {
  const { repos, issues } = readWork(db, config);
  const repoId = repos.find(({ name }) => name === repo)?.id;
  return issues.filter(({ repo_id }) => repo_id === repoId).map(({ key }) => key);
}

test("a move to the team of another Repo sends issueUpdate with the ID of the team, is done when the read by ID gives the Issue in OPS with no write of its row, and the next poll shows the same row under that Repo with its new key", async () => {
  await using world = await moveWorld(["DATA", "OPS"]);
  expect([world.state.moved, world.settledMove]).toEqual([true, true]);
  expect(world.queries.filter((query) => query.includes("issueUpdate"))).toEqual(["mutation ($id: String!, $value: String!) { issueUpdate(id: $id, input: { teamId: $value }) { success } }"]);
  expect(readWrites(world.db, { ids: [world.write] })).toMatchObject([{ field: "team", base: "DATA", value: "OPS", outcome: "done", reason: null }]);
  expect(world.row()).toEqual({ id: world.id, repo: "data", source: "DATA", key: "DATA-155", state: "open" });
  await world.poll();
  expect(world.row()).toEqual({ id: world.id, repo: "ops", source: "OPS", key: "OPS-12", state: "open" });
  expect(shownKeys(world.db, world.config, "ops")).toEqual(["OPS-12"]);
  expect(shownKeys(world.db, world.config, "data")).not.toContain("DATA-155");
  expect(world.warnings).toEqual([]);
});

test("a move to a team that no Repo names is done, a later write of the Issue writes no row of the moved Issue, and the next poll closes the row with the fact of the move, so the Issue leaves the board", async () => {
  await using world = await moveWorld(["DATA"], true);
  expect(readWrites(world.db, { issue: world.id }).map(({ field, outcome }) => [field, outcome])).toEqual([["team", "done"], ["priority", "done"]]);
  expect(world.row()).toEqual({ id: world.id, repo: "data", source: "DATA", key: "DATA-155", state: "open" });
  expect(shownKeys(world.db, world.config, "data")).toContain("DATA-155");
  await world.poll();
  expect(world.row()).toEqual({ id: world.id, repo: "data", source: "DATA", key: "DATA-155", state: "closed" });
  expect(world.db.query("SELECT step, fact FROM signal WHERE issue_id = ? ORDER BY id DESC LIMIT 1").get(world.id)).toEqual({ step: "opened", fact: "DATA-155 moved to OPS as OPS-12" });
  expect(shownKeys(world.db, world.config, "data")).not.toContain("DATA-155");
  expect(world.warnings).toEqual([]);
});
