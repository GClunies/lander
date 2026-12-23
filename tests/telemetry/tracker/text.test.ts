import { afterAll, expect, test } from "bun:test";
import { type DraftText, readDrafts, saveDraft } from "../../../src/core/sync/draft.ts";
import { readIssueValues, readProjectValues } from "../../../src/core/sync/values.ts";
import { addEdit, readWrites } from "../../../src/core/sync/write.ts";
import { LinearRefused } from "../../../src/telemetry/tracker/linear.ts";
import { sendWrites, type TextChange, type Writer, WriteRefused } from "../../../src/telemetry/tracker/send.ts";
import { connectWriters } from "../../../src/telemetry/tracker/write.ts";
import { fakeGitHub } from "../fake-github.ts";
import { fakeLinear, noLinear } from "./fake-linear.ts";
import { linearMarkdown, Stop, syncWorld } from "./model.ts";

// A text of an Issue or of a Project goes out with one mutation, and its write is done when a read by ID shows the text that the Tracker stored.

const repos = [{ name: "data", github: ["acme/data"], linear: ["DATA"] }];
const variablesOf = (request: string) => JSON.parse(request.slice("POST /graphql ".length)) as { id: string; value: string };
/** The call of a text mutation and its selection, for example `updateIssue(input: { id: $id, title: $value }) { node: issue { text: title } }`. */
const callOf = (query: string) => query.slice(query.indexOf("set: ") + "set: ".length, -" }".length);

test("each text of a GitHub Issue and Project goes out as its mutation with the text byte for byte, and gives the text that GitHub stored", async () => {
  const calls: string[] = [];
  const { github } = fakeGitHub((request, query) => {
    if (!query.startsWith("mutation")) return undefined;
    calls.push(`${callOf(query)} ${request.slice("POST /graphql ".length)}`);
    const { value } = variablesOf(request);
    // GitHub gives null for the README of a Project that it cleared.
    return { data: { set: { node: { text: value === "" ? null : value } } } };
  });
  const writer = connectWriters(github, noLinear).github;
  const body = "Line one  \r\n- two\r\nthree and four \r\n";
  const changes: TextChange[] = [
    { kind: "issue", id: "I_1", field: "title", value: "Export" },
    { kind: "issue", id: "I_1", field: "body", value: body },
    { kind: "project", id: "PVT_1", field: "summary", value: "The bills." },
    { kind: "project", id: "PVT_1", field: "body", value: "" },
  ];
  const stored = [];
  for (const change of changes) stored.push(await writer.setText(change));
  expect(stored).toEqual(["Export", body, "The bills.", ""]);
  expect(calls).toEqual([
    'updateIssue(input: { id: $id, title: $value }) { node: issue { text: title } } {"id":"I_1","value":"Export"}',
    `updateIssue(input: { id: $id, body: $value }) { node: issue { text: body } } ${JSON.stringify({ id: "I_1", value: body })}`,
    'updateProjectV2(input: { projectId: $id, shortDescription: $value }) { node: projectV2 { text: shortDescription } } {"id":"PVT_1","value":"The bills."}',
    'updateProjectV2(input: { projectId: $id, readme: $value }) { node: projectV2 { text: readme } } {"id":"PVT_1","value":""}',
  ]);
});

test("the read of GitHub Projects by ID gives each Project with its summary and README, an empty text for null, and null for a deleted Project", async () => {
  const billing = { id: "PVT_1", title: "Billing", url: "https://github.com/orgs/acme/projects/1", shortDescription: "The bills.", readme: "Each bill.", updatedAt: "2026-12-01T00:00:00Z" };
  const known = new Map([billing, { ...billing, id: "PVT_2", title: "Roadmap", shortDescription: null, readme: null }].map((node) => [node.id, node]));
  const { github, requests } = fakeGitHub((request, query) => {
    if (!query.includes("... on ProjectV2 { id title url shortDescription readme updatedAt }")) return undefined;
    const { ids } = JSON.parse(request.slice("POST /graphql ".length)) as { ids: string[] };
    // The answer of GitHub for a deleted Project: null in its place, and an error of the type NOT_FOUND.
    const errors = ids.flatMap((id, index) => (known.has(id) ? [] : [{ type: "NOT_FOUND", path: ["nodes", index], message: `Could not resolve to a node with the global id of '${id}'.` }]));
    return { data: { nodes: ids.map((id) => known.get(id) ?? null) }, errors };
  });
  const projects = await connectWriters(github, noLinear).github.projects(["PVT_1", "PVT_gone", "PVT_2"]);
  expect([...projects].toSorted(([a], [b]) => a.localeCompare(b))).toEqual([
    ["PVT_1", { source_id: "PVT_1", title: "Billing", url: "https://github.com/orgs/acme/projects/1", updated_at: "2026-12-01T00:00:00Z", summary: "The bills.", body: "Each bill." }],
    ["PVT_2", { source_id: "PVT_2", title: "Roadmap", url: "https://github.com/orgs/acme/projects/1", updated_at: "2026-12-01T00:00:00Z", summary: "", body: "" }],
    ["PVT_gone", null],
  ]);
  expect(requests.map(({ request }) => request)).toEqual(['POST /graphql {"ids":["PVT_1","PVT_2","PVT_gone"]}']);
});

// A fake Linear that stores the Markdown of each text mutation as Linear does, takes no change of the Issue "refused", and refuses a
// summary of a Project over 255 characters with the error of Linear.
const calls: string[] = [];
const linear = fakeLinear((request, query) => {
  if (query.includes("projects(first: 100")) {
    const nodes = [
      { id: "lp1", name: "Import", url: "https://linear.app/acme/project/import", description: "The imports.", content: null, updatedAt: "2026-12-01T00:00:00Z", trashed: null },
      { id: "lp2", name: "Export", url: "https://linear.app/acme/project/export", description: "", content: "Each row.", updatedAt: "2026-12-01T00:00:00Z", trashed: true },
    ];
    return { data: { projects: { pageInfo: { hasNextPage: false, endCursor: null }, nodes } } };
  }
  if (!query.includes("set: ")) return undefined;
  calls.push(`${callOf(query)} ${request.slice("POST /graphql ".length)}`);
  const { id, value } = variablesOf(request);
  if (id === "refused") return { data: { set: { success: false } } };
  if (value.length > 255 && query.includes("projectUpdate(id: $id, input: { description: $value })")) {
    const message = "description must be shorter than or equal to 255 characters.";
    return Response.json({ errors: [{ message: "Argument Validation Error", extensions: { type: "invalid input", userError: true, userPresentableMessage: message } }], data: null }, { status: 400 });
  }
  return { data: { set: { success: true, node: { text: query.includes("text: title") ? value : linearMarkdown(value) } } } };
});
afterAll(() => linear.stop());

test("each text of a Linear Issue and Project goes out as its mutation with the text byte for byte, and gives the text that Linear stored", async () => {
  calls.length = 0;
  const writer = connectWriters(fakeGitHub(() => undefined).github, linear.linear).linear;
  const body = "Intro\n* one\n* two and three\n- four  ";
  const changes: TextChange[] = [
    { kind: "issue", id: "lin-7", field: "title", value: "Import all" },
    { kind: "issue", id: "lin-7", field: "body", value: body },
    { kind: "project", id: "lp1", field: "summary", value: "All imports." },
    { kind: "project", id: "lp1", field: "body", value: "- Each import\r\n- of each day" },
  ];
  const stored = [];
  for (const change of changes) stored.push(await writer.setText(change));
  expect(stored).toEqual(["Import all", "Intro\n* one\n* two and three\n* four", "All imports.", "* Each import\n* of each day"]);
  expect(calls).toEqual([
    'issueUpdate(id: $id, input: { title: $value }) { success node: issue { text: title } } {"id":"lin-7","value":"Import all"}',
    `issueUpdate(id: $id, input: { description: $value }) { success node: issue { text: description } } ${JSON.stringify({ id: "lin-7", value: body })}`,
    'projectUpdate(id: $id, input: { description: $value }) { success node: project { text: description } } {"id":"lp1","value":"All imports."}',
    `projectUpdate(id: $id, input: { content: $value }) { success node: project { text: content } } ${JSON.stringify({ id: "lp1", value: "- Each import\r\n- of each day" })}`,
  ]);
  await expect(writer.setText({ kind: "issue", id: "refused", field: "title", value: "x" })).rejects.toThrow(new WriteRefused("Linear did not take the change."));
  const refusal = await writer.setText({ kind: "project", id: "lp1", field: "summary", value: "x".repeat(256) }).catch((error: unknown) => error);
  expect(refusal).toBeInstanceOf(LinearRefused);
  expect(refusal).toHaveProperty("problem", "Argument Validation Error - description must be shorter than or equal to 255 characters.");
});

test("the read of Linear Projects by ID gives each Project with its summary and content, an empty text for null, and null for a Project in the trash or that Linear does not have", async () => {
  linear.requests.length = 0;
  const projects = await connectWriters(fakeGitHub(() => undefined).github, linear.linear).linear.projects(["lp1", "lp2", "lp3"]);
  expect([...projects]).toEqual([
    ["lp1", { source_id: "lp1", title: "Import", url: "https://linear.app/acme/project/import", updated_at: "2026-12-01T00:00:00Z", summary: "The imports.", body: "" }],
    ["lp2", null],
    ["lp3", null],
  ]);
  expect(linear.requests).toEqual(['POST /graphql {"ids":["lp1","lp2","lp3"],"after":null}']);
});

test("the summary and the body of a GitHub and a Linear Project go out with one mutation each, and each write is done only when a read by ID shows the text that the Tracker stored", async () => {
  const world = syncWorld();
  const { db, projectIdOf, sent, send, outcomes } = world;
  const billing = () => readProjectValues(db, projectIdOf("p1"));
  const imports = () => readProjectValues(db, projectIdOf("lp1"));
  addEdit(db, billing(), { field: "summary", kind: "set", value: "All bills." }, 1_000);
  addEdit(db, billing(), { field: "body", kind: "set", value: "Each bill of each week." }, 1_000);
  addEdit(db, imports(), { field: "summary", kind: "set", value: "All imports." }, 1_000);
  const body = addEdit(db, imports(), { field: "body", kind: "set", value: "- Each import\n- of each hour" }, 1_000);
  world.github.state.lag = true;
  await send();
  // The read right after the first mutation still gave Billing as it was, so its write waits for the next run, and the body of Billing,
  // in a lane of its own, goes out.
  expect(outcomes().map(({ field, outcome }) => `${field} ${outcome}`)).toEqual(["summary null", "body done", "summary done", "body done"]);
  await send();
  expect(outcomes().map(({ outcome }) => outcome)).toEqual(["done", "done", "done", "done"]);
  expect(sent).toEqual([
    'github the Project Billing summary set "All bills."',
    'github the Project Billing body set "Each bill of each week."',
    'linear the Project Import summary set "All imports."',
    'linear the Project Import body set "- Each import\\n- of each hour"',
  ]);
  expect(billing().values).toEqual({ summary: "All bills.", body: "Each bill of each week." });
  expect(imports().values).toEqual({ summary: "All imports.", body: "* Each import\n* of each hour" });
  expect(readWrites(db, { ids: [body] })[0]).toMatchObject({ value: "* Each import\n* of each hour", outcome: "done" });
  await send();
  expect(sent).toHaveLength(4);
});

test("a text that changed in the Tracker after the user started the edit is skipped and not sent, the row gets the text of the Tracker, and the draft keeps the text of the user", async () => {
  const { db, projectIdOf, idOf, sent, send, outcomes, github, linear } = syncWorld();
  const drafts: DraftText[] = [
    { target: { kind: "project", id: projectIdOf("p1") }, field: "summary", base: "The bills.", text: "All bills." },
    { target: { kind: "issue", id: idOf("DATA-7") }, field: "body", base: "", text: "Each file." },
  ];
  for (const draft of drafts) saveDraft(db, draft, 1_000);
  const [billing, data7] = [github.projects.get("p1"), linear.world.get("lin-7")];
  if (billing === undefined || data7 === undefined) throw new Error("The world has Billing and DATA-7.");
  billing.summary = "The bills of the team.";
  data7.body = "Each row of each file.";
  await send();
  expect(sent).toEqual([]);
  expect(outcomes()).toEqual([
    { field: "summary", outcome: "skipped", reason: 'The summary of the Project "Billing" changed in GitHub after Lander read it, so Lander kept it.' },
    { field: "body", outcome: "skipped", reason: "The body of DATA-7 changed in Linear after Lander read it, so Lander kept it." },
  ]);
  expect(readProjectValues(db, projectIdOf("p1")).values.summary).toBe("The bills of the team.");
  expect(readIssueValues(db, idOf("DATA-7")).values.body).toBe("Each row of each file.");
  for (const draft of drafts) expect(readDrafts(db, draft.target)).toMatchObject([{ base: draft.base, text: draft.text, write: { outcome: "skipped" } }]);
});

test("a save that the Tracker refuses, or to a Project that the Tracker deleted, fails with the reason and one warning, and keeps the draft", async () => {
  const { db, projectIdOf, send, outcomes, warnings, writers, github } = syncWorld();
  const drafts: DraftText[] = [
    { target: { kind: "project", id: projectIdOf("lp1") }, field: "summary", base: "The imports.", text: "x".repeat(256) },
    { target: { kind: "project", id: projectIdOf("p1") }, field: "body", base: "Each bill of each month.", text: "Each bill." },
  ];
  for (const draft of drafts) saveDraft(db, draft, 1_000);
  writers.linear.setText = async () => {
    throw new LinearRefused("POST /graphql", "Argument Validation Error - description must be shorter than or equal to 255 characters.", "refused");
  };
  github.projects.delete("p1");
  await send();
  await send();
  expect(outcomes()).toEqual([
    { field: "summary", outcome: "failed", reason: "Linear refused the write: Argument Validation Error - description must be shorter than or equal to 255 characters." },
    { field: "body", outcome: "failed", reason: 'The Project "Billing" was deleted in GitHub.' },
  ]);
  expect(warnings).toEqual([
    "The write 1 failed: Linear refused the write: Argument Validation Error - description must be shorter than or equal to 255 characters.",
    'The write 2 failed: The Project "Billing" was deleted in GitHub.',
  ]);
  for (const draft of drafts) expect(readDrafts(db, draft.target)).toMatchObject([{ text: draft.text, write: { outcome: "failed" } }]);
});

test("a one-line change of a multi-line text sends each other line byte for byte, and a write of a body that Linear rewrites is done with the text that Linear stored", async () => {
  const { db, idOf, projectIdOf, send, outcomes, writers, github, linear } = syncWorld();
  const sentValues: string[] = [];
  for (const writer of Object.values(writers)) {
    const { setText } = writer;
    writer.setText = (change) => {
      sentValues.push(change.value);
      return setText(change);
    };
  }
  const githubBase = "Line one  \r\n- two\r\nthree \r\n";
  const githubText = githubBase.replace("three \r\n", "three and four \r\n");
  const linearBase = "Intro\n* one\n* two";
  const [issue14, data7] = [github.world.get("i14"), linear.world.get("lin-7")];
  if (issue14 === undefined || data7 === undefined) throw new Error("The world has #14 and DATA-7.");
  issue14.body = githubBase;
  data7.body = linearBase;
  const drafts: DraftText[] = [
    { target: { kind: "issue", id: idOf("#14") }, field: "body", base: githubBase, text: githubText },
    { target: { kind: "issue", id: idOf("DATA-7") }, field: "body", base: linearBase, text: `${linearBase} and three\n- four  ` },
    { target: { kind: "project", id: projectIdOf("lp1") }, field: "body", base: "Each import of each day.", text: "Each import of each day.\r\n- Each export" },
  ];
  const ids = drafts.map((draft) => saveDraft(db, draft, 1_000));
  await send();
  expect(sentValues).toEqual(drafts.map(({ text }) => text));
  expect(outcomes().map(({ outcome }) => outcome)).toEqual(["done", "done", "done"]);
  expect(readWrites(db, { ids }).map(({ value }) => value)).toEqual([githubText, "Intro\n* one\n* two and three\n* four", "Each import of each day.\n* Each export"]);
  expect(readIssueValues(db, idOf("#14")).values.body).toBe(githubText);
  expect(readIssueValues(db, idOf("DATA-7")).values.body).toBe("Intro\n* one\n* two and three\n* four");
  expect(readProjectValues(db, projectIdOf("lp1")).values.body).toBe("Each import of each day.\n* Each export");
});

test("the settle of a done write deletes its draft in the same transaction, and a write that waits for a lagging read keeps its draft", async () => {
  const world = syncWorld();
  const { db, projectIdOf, send } = world;
  const target = { kind: "project", id: projectIdOf("p1") } as const;
  const id = saveDraft(db, { target, field: "body", base: "Each bill of each month.", text: "Each bill." }, 1_000);
  world.github.state.lag = true;
  await send();
  expect(readDrafts(db, target)).toMatchObject([{ text: "Each bill.", write: { id, outcome: null } }]);
  // A settle that fails rolls back the delete of the draft with it.
  db.run("CREATE TEMP TRIGGER no_settle BEFORE UPDATE OF outcome ON write BEGIN SELECT RAISE(ABORT, 'no settle'); END");
  await expect(send()).rejects.toThrow("no settle");
  expect(readDrafts(db, target)).toHaveLength(1);
  db.run("DROP TRIGGER no_settle");
  await send();
  expect(readWrites(db, { ids: [id] })[0]?.outcome).toBe("done");
  expect(readDrafts(db, target)).toEqual([]);
});

test("a stop of telemetry after Linear stored a rewrite of the text and before Lander committed it skips the write on the next run, and the draft keeps the text of the user", async () => {
  const { db, poll, projectIdOf, sent, send, outcomes, writers } = syncWorld();
  const target = { kind: "project", id: projectIdOf("lp1") } as const;
  saveDraft(db, { target, field: "body", base: "Each import of each day.", text: "- one\n- two" }, 1_000);
  const stopping: Writer = {
    ...writers.linear,
    setText: async (change) => {
      await writers.linear.setText(change);
      throw new Stop();
    },
  };
  await expect(sendWrites(poll, { ...writers, linear: stopping }, repos)).rejects.toThrow(Stop);
  await send();
  expect(sent).toEqual(['linear the Project Import body set "- one\\n- two"']);
  expect(outcomes()).toEqual([{ field: "body", outcome: "skipped", reason: 'The body of the Project "Import" changed in Linear after Lander read it, so Lander kept it.' }]);
  expect(readProjectValues(db, target.id).values.body).toBe("* one\n* two");
  expect(readDrafts(db, target)).toMatchObject([{ text: "- one\n- two", write: { outcome: "skipped" } }]);
});
