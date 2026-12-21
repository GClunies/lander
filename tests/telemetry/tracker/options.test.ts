import type { Database } from "bun:sqlite";
import { afterAll, describe, expect, test } from "bun:test";
import { openDatabase } from "../../../src/core/database.ts";
import { readIssueValues, readOptions } from "../../../src/core/sync/values.ts";
import { addEdit } from "../../../src/core/sync/write.ts";
import { pollIssues } from "../../../src/telemetry/tracker/issues.ts";
import { connectOptionReads, pollOptions } from "../../../src/telemetry/tracker/options.ts";
import { fakeGitHub, recording } from "../fake-github.ts";
import { fakeLinear, noLinear } from "./fake-linear.ts";
import { withProjects } from "./fake-projects.ts";

const totalChanges = (db: Database) => db.query<{ n: number }, []>("SELECT total_changes() AS n").get()?.n;

describe("a poll of the options of GClunies/lander", async () => {
  const responses = await recording("github-GClunies-lander-issues");
  const request = 'POST /graphql {"owner":"GClunies","name":"lander"}';
  const recorded = responses[request] as { data: { repository: Record<string, { nodes: unknown[] }> } };
  let answer: unknown = recorded;
  const github = fakeGitHub(withProjects((asked) => (asked === request ? answer : responses[asked])));
  const reads = connectOptionReads(github.github, noLinear);
  const repos = [{ name: "lander", github: ["GClunies/lander"], linear: [] }];
  const db = openDatabase(":memory:");
  const poll = () => pollOptions(db, reads, repos, (message) => github.warnings.push(message));
  await poll();

  test("writes the labels, the people to assign, each open Project, and the Status options of each, in the order of GitHub", () => {
    const lander = "PVT_kwHOAbpLvs4BvSHm";
    expect(readOptions(db, "github", "gclunies/lander")).toEqual([
      ...["bug", "accessibility", "documentation", "duplicate", "enhancement", "good first issue", "help wanted", "invalid", "question", "wontfix"].map((name) => ({
        kind: "label" as const,
        parent: null,
        id: expect.stringMatching(/^LA_/),
        name,
      })),
      { kind: "person" as const, parent: null, id: "MDQ6VXNlcjI4OTg2MzAy", name: "GClunies" },
      { kind: "project" as const, parent: null, id: lander, name: "Lander" },
      { kind: "status" as const, parent: lander, id: "f75ad846", name: "Todo" },
      { kind: "status" as const, parent: lander, id: "47fc9ee4", name: "In Progress" },
      { kind: "status" as const, parent: lander, id: "98236657", name: "Done" },
    ]);
    expect(github.warnings).toEqual([]);
  });

  test("a second poll that reads the same options writes nothing", async () => {
    const changes = totalChanges(db);
    await poll();
    expect(totalChanges(db)).toBe(changes);
  });

  test("a board edit can pick a label that telemetry read", async () => {
    await pollIssues(db, { github: github.github, linear: noLinear }, repos, (message) => github.warnings.push(message), () => 1);
    const issue = db.query<{ id: number }, []>("SELECT id FROM issue WHERE key = '#15'").get()?.id ?? 0;
    const bug = readOptions(db, "github", "GClunies/lander").find(({ name }) => name === "bug");
    expect(addEdit(db, readIssueValues(db, issue), { field: "labels", kind: "add", value: { id: String(bug?.id), name: "bug" } }, 2)).toBeGreaterThan(0);
    expect(() => addEdit(db, readIssueValues(db, issue), { field: "labels", kind: "add", value: { id: "LA_none", name: "release" } }, 2)).toThrow('There is no label "release"');
  });

  test("a new milestone and a closed Project reach the options on the next poll, and the closed Project and its statuses are not options", async () => {
    const { repository } = recorded.data;
    const closed = { id: "PVT_closed", title: "Old", closed: true, field: { id: "PVTSSF_old", options: [{ id: "o1", name: "Todo" }] } };
    const last = { hasNextPage: false, endCursor: null };
    answer = { data: { repository: { ...repository, milestones: { pageInfo: last, nodes: [{ id: "MI_v1", title: "v1" }] }, projectsV2: { pageInfo: last, nodes: [...(repository.projectsV2?.nodes ?? []), closed] } } } };
    await poll();
    const options = readOptions(db, "github", "GClunies/lander");
    expect(options.filter(({ kind }) => kind === "milestone")).toEqual([{ kind: "milestone", parent: null, id: "MI_v1", name: "v1" }]);
    expect(options.filter(({ id, parent }) => id === "PVT_closed" || parent === "PVT_closed")).toEqual([]);
  });

  test("a connection with more than one page gives the options of each page", async () => {
    const { repository } = recorded.data;
    answer = { data: { repository: { ...repository, labels: { pageInfo: { hasNextPage: true, endCursor: "L1" }, nodes: [{ id: "LA_1", name: "first" }] } } } };
    const next = 'POST /graphql {"owner":"GClunies","name":"lander","after":"L1"}';
    responses[next] = { data: { repository: { connection: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [{ id: "LA_2", name: "second" }] } } } };
    await poll();
    expect(readOptions(db, "github", "GClunies/lander").filter(({ kind }) => kind === "label")).toEqual([
      { kind: "label", parent: null, id: "LA_1", name: "first" },
      { kind: "label", parent: null, id: "LA_2", name: "second" },
    ]);
    delete responses[next];
  });

  test("a read that fails keeps the options and gives a warning", async () => {
    const before = readOptions(db, "github", "GClunies/lander");
    answer = undefined;
    await poll();
    expect(readOptions(db, "github", "GClunies/lander")).toEqual(before);
    expect(github.warnings).toEqual([`${request}: GitHub answered 404.`]);
  });
});

describe("a poll of the options of the Linear team DATA", async () => {
  const named = (id: string) => ({ id, name: `Name ${id}` });
  const last = { hasNextPage: false, endCursor: null };
  const team = {
    members: { pageInfo: { hasNextPage: true, endCursor: "M1" }, nodes: [named("u1")] },
    projects: { pageInfo: last, nodes: [{ ...named("p1"), projectMilestones: { nodes: [named("m1"), named("m2")] } }, { ...named("p2"), projectMilestones: { nodes: [] } }] },
    states: {
      nodes: [
        { ...named("done"), type: "completed", position: 0 },
        { ...named("review"), type: "started", position: 2 },
        { ...named("todo"), type: "unstarted", position: 0 },
        { ...named("doing"), type: "started", position: 1 },
      ],
    },
  };
  let teams = [team];
  const linear = fakeLinear((request) => {
    if (request === 'POST /graphql {"team":"DATA"}') return { data: { teams: { nodes: teams }, issueLabels: { pageInfo: last, nodes: [named("l1")] } } };
    // The members come in two pages.
    if (request === 'POST /graphql {"team":"DATA","after":"M1"}') return { data: { teams: { nodes: [{ connection: { pageInfo: last, nodes: [named("u2")] } }] } } };
    return undefined;
  });
  afterAll(() => linear.stop());
  const db = openDatabase(":memory:");
  const warnings: string[] = [];
  const poll = () => pollOptions(db, connectOptionReads(fakeGitHub(() => undefined).github, linear.linear), [{ github: [], linear: ["DATA"] }], (message) => warnings.push(message));
  await poll();

  test("writes the labels, the active members of each page, each Project with its milestones, and the workflow states in the order of their types", () => {
    expect(readOptions(db, "linear", "DATA").map(({ kind, parent, id }) => [kind, parent, id])).toEqual([
      ["label", null, "l1"],
      ["person", null, "u1"],
      ["person", null, "u2"],
      ["project", null, "p1"],
      ["project", null, "p2"],
      ["milestone", "p1", "m1"],
      ["milestone", "p1", "m2"],
      ["status", null, "todo"],
      ["status", null, "doing"],
      ["status", null, "review"],
      ["status", null, "done"],
    ]);
    expect(warnings).toEqual([]);
  });

  test("a team key that no team has keeps the options and gives a warning", async () => {
    const before = readOptions(db, "linear", "DATA");
    teams = [];
    await poll();
    expect(readOptions(db, "linear", "DATA")).toEqual(before);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toStartWith('Linear {"team":"DATA"}: the response does not fit its shape.');
  });
});
