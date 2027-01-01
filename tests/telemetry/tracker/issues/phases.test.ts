import { afterAll, expect, test } from "bun:test";
import { openDatabase } from "../../../../src/core/database.ts";
import { githubIssues } from "../../../../src/telemetry/tracker/github-issues.ts";
import { pollIssues, sourceMarks } from "../../../../src/telemetry/tracker/issues.ts";
import { linearIssues } from "../../../../src/telemetry/tracker/linear-issues.ts";
import { linearBefore } from "../before.ts";
import { fakeGitHub, planningStatus, recording } from "../../fake-github.ts";
import { fakeLinear, noLinear } from "../fake-linear.ts";
import { withProjects } from "../fake-projects.ts";
import { githubNode, openRead } from "./given.ts";

// The phase and the status of an Issue, from the type that its Tracker stores with the status, through the reads of each Tracker.

const pageOf = (nodes: unknown[]) => ({ data: { issues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes } } });
const before = linearBefore(await recording("linear-DATA-issues"));
const [recorded] = before.data.issues.nodes;
/** What the fake Linear gives as the workflow state of the one open Issue of DATA. */
let state: unknown;
const linear = fakeLinear(withProjects((request) => (request.startsWith('POST /graphql {"team":"DATA"') ? pageOf([{ ...recorded, state }]) : undefined)));
afterAll(() => linear.stop());

test.each([
  ["OPEN", "none", "backlog", null],
  ["CLOSED", "none", "completed", null],
  ["OPEN", "Draft", "backlog", 0],
  ["OPEN", "Backlog", "backlog", 1],
  ["OPEN", "Todo", "planned", 2],
  ["OPEN", "In progress", "started", 3],
  ["OPEN", "In review", "started", 4],
  ["CLOSED", "Done", "completed", 5],
  ["CLOSED", "Not planned", "cancelled", 6],
  ["CLOSED", "Duplicate", "duplicate", 7],
] as const)("a GitHub Issue that is %s with the status %s is in the phase %s, and its status has its place in the order of its repository", async (state, name, phase, position) => {
  const status = name === "none" ? null : planningStatus(name);
  const { github } = fakeGitHub(() => openRead([githubNode("acme/a", 1, { state, status })]));
  const [issue] = await githubIssues(github).open("acme/a");
  expect(issue).toMatchObject({ phase, status: status === null ? null : { id: status?.id, name, position } });
});

test.each([
  ["triage", "triage", "open"],
  ["backlog", "backlog", "open"],
  ["unstarted", "planned", "open"],
  ["started", "started", "open"],
  ["completed", "completed", "closed"],
  ["canceled", "cancelled", "closed"],
  ["duplicate", "duplicate", "closed"],
] as const)("a Linear Issue in a workflow state of the type %s is in the phase %s and is %s, whatever the name of the state", async (type, phase, is) => {
  state = { id: "ws", name: "Shipping", type, position: 1.5 };
  const [issue] = await linearIssues(linear.linear).open("DATA");
  expect(issue).toMatchObject({ phase, state: is, status: { id: "ws", name: "Shipping", position: 1.5 } });
});

test("a status category that Lander does not know fails the read of the GitHub repository with an error that names it, and its rows stay", async () => {
  let category = "started";
  const github = fakeGitHub((request) => {
    const node = githubNode("acme/a", 1, { title: category, status: { id: "IS_1", name: "Waiting", category: { key: category } } });
    return request.startsWith('POST /graphql {"owner":') ? openRead([node]) : request.startsWith('POST /graphql {"ids":') ? { data: { nodes: [node] } } : undefined;
  });
  const db = openDatabase(":memory:");
  const poll = () => pollIssues(db, { github: github.github, linear: noLinear }, [{ name: "a", github: ["acme/a"], linear: [] }], sourceMarks(), github.failed, () => 1);
  const row = () => db.query("SELECT title, state, phase FROM issue").all();
  await poll();
  expect(row()).toEqual([{ title: "started", state: "open", phase: "started" }]);
  category = "paused";
  await poll();
  // The open read fails, and so does the read by ID of the row that it no longer gives.
  const failure = { tracker: "github", source: "acme/a", read: "Issues", message: expect.stringContaining('GitHub gave the unknown status category "paused".') };
  expect(github.failures).toMatchObject([failure, failure]);
  expect(row()).toEqual([{ title: "started", state: "open", phase: "started" }]);
});

test("a type of a workflow state that Lander does not know fails the read of the Linear team with an error that names it, and its rows stay", async () => {
  const db = openDatabase(":memory:");
  const github = fakeGitHub(() => undefined);
  const poll = () => pollIssues(db, { github: github.github, linear: linear.linear }, [{ name: "data", github: [], linear: ["DATA"] }], sourceMarks(), github.failed, () => 1);
  const row = () => db.query("SELECT state, phase FROM issue").all();
  state = { id: "ws", name: "Waiting", type: "started", position: 1 };
  await poll();
  state = { id: "ws", name: "Waiting", type: "paused", position: 1 };
  await poll();
  expect(github.failures[0]).toMatchObject({ tracker: "linear", source: "DATA", read: "Issues", message: expect.stringContaining('Linear gave the unknown type of a workflow state "paused".') });
  expect(row()).toEqual([{ state: "open", phase: "started" }]);
});
