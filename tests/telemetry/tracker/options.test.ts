import type { Database } from "bun:sqlite";
import { afterAll, describe, expect, test } from "bun:test";
import { openDatabase } from "../../../src/core/database.ts";
import { readIssueValues, readOptions, readTeams } from "../../../src/core/sync/values.ts";
import { addEdit } from "../../../src/core/sync/write.ts";
import { pollIssues, sourceMarks } from "../../../src/telemetry/tracker/issues.ts";
import { connectOptionReads, pollOptions } from "../../../src/telemetry/tracker/options.ts";
import type { FailedRead } from "../../../src/telemetry/process/background.ts";
import { failureOf, fakeGitHub, recording } from "../fake-github.ts";
import { fakeLinear, noLinear } from "./fake-linear.ts";
import { withProjects } from "./fake-projects.ts";
import { linearComplexity } from "./linear-complexity.ts";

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
  const failures: FailedRead[] = [];
  const poll = () => pollOptions(db, reads, repos, (failure) => failures.push(failure));
  await poll();

  test("writes the labels, the people to assign, each open Project, the issue statuses of the repository without Duplicate, with a mark on the first started one, and the Status options of each Project, in the order of GitHub", () => {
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
      { kind: "status" as const, parent: null, id: "IS_kgAA", name: "Draft" },
      { kind: "status" as const, parent: null, id: "IS_kgAC", name: "Backlog" },
      { kind: "status" as const, parent: null, id: "IS_kgAD", name: "Todo" },
      { kind: "status" as const, parent: null, id: "IS_kgAE", name: "In progress", start: true as const },
      { kind: "status" as const, parent: null, id: "IS_kgAI", name: "In review" },
      { kind: "status" as const, parent: null, id: "IS_kgAF", name: "Done" },
      { kind: "status" as const, parent: null, id: "IS_kgAG", name: "Not planned" },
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
    await pollIssues(db, { github: github.github, linear: noLinear }, repos, sourceMarks(), ({ error }) => github.warnings.push(error.message), () => 1);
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
    expect(failures.map(failureOf)).toEqual([{ tracker: "github", source: "GClunies/lander", read: "options", message: `${request}: GitHub answered 404.` }]);
  });
});

describe("a poll of the options of the Linear team DATA", async () => {
  const named = (id: string) => ({ id, name: `Name ${id}` });
  const milestone = (id: string, project: string) => ({ ...named(id), project: { id: project } });
  const state = (id: string, type: string, position: number) => ({ ...named(id), type, position });
  const more = (endCursor: string) => ({ hasNextPage: true, endCursor });
  const last = { hasNextPage: false, endCursor: null };
  const request = (after?: string) => `POST /graphql ${JSON.stringify({ team: "DATA", after })}`;
  // The estimate settings of the real team DATA: a T-shirt scale, with no zero and no extended values.
  let estimation = { issueEstimationType: "tShirt", issueEstimationAllowZero: false, issueEstimationExtended: false };
  const rule = (event: string, to: string | null, branch: string | null = null) => ({ event, targetBranch: branch === null ? null : { id: branch }, state: to === null ? null : { id: to } });
  /** The rules of the second page, which is the last one. */
  let rules = [rule("start", "doing")];
  // Each connection comes in two pages.
  const team = () => ({
    ...estimation,
    members: { pageInfo: more("M1"), nodes: [named("u1")] },
    states: { pageInfo: more("S1"), nodes: [state("done", "completed", 0), state("review", "started", 2)] },
    gitAutomationStates: { pageInfo: more("G1"), nodes: [rule("merge", "done"), rule("start", "review", "b1")] },
  });
  let teams: unknown[] | undefined;
  const ofTeam = (nodes: unknown[]) => ({ data: { teams: { nodes: [{ connection: { pageInfo: last, nodes } }] } } });
  const ofRoot = (nodes: unknown[]) => ({ data: { connection: { pageInfo: last, nodes } } });
  const responses: Record<string, () => unknown> = {
    [request()]: () => ({
      data: {
        teams: { nodes: teams ?? [team()] },
        issueLabels: { pageInfo: more("L1"), nodes: [named("l1")] },
        projects: { pageInfo: more("P1"), nodes: [named("p1")] },
        projectMilestones: { pageInfo: more("PM1"), nodes: [milestone("m1", "p1")] },
      },
    }),
    [request("M1")]: () => ofTeam([named("u2")]),
    [request("S1")]: () => ofTeam([state("todo", "unstarted", 0), state("doing", "started", 1)]),
    [request("G1")]: () => ofTeam(rules),
    [request("L1")]: () => ofRoot([named("l2")]),
    [request("P1")]: () => ofRoot([named("p2")]),
    [request("PM1")]: () => ofRoot([milestone("m2", "p2"), milestone("m3", "p1")]),
    // The teams of the workspace come in two pages too.
    'POST /graphql {"after":null}': () => workspace ?? { data: { teams: { pageInfo: more("T1"), nodes: [{ id: "t-ops", key: "OPS", name: "Operations" }] } } },
    'POST /graphql {"after":"T1"}': () => ({ data: { teams: { pageInfo: last, nodes: [{ id: "t-data", key: "DATA", name: "Data" }, { id: "t-ads", key: "ADS", name: "Ads" }] } } }),
  };
  /** The answer to the first page of the teams in place of the two pages, or undefined for the two pages. */
  let workspace: unknown;
  const queries: string[] = [];
  const linear = fakeLinear((asked, query) => {
    queries.push(query);
    return responses[asked]?.();
  });
  afterAll(() => linear.stop());
  const db = openDatabase(":memory:");
  const failures: FailedRead[] = [];
  const poll = () => pollOptions(db, connectOptionReads(fakeGitHub(() => undefined).github, linear.linear), [{ github: [], linear: ["DATA"] }], (failure) => failures.push(failure));
  await poll();

  test("writes the labels, the active members, each Project, the milestones with the Project of each, the workflow states in the order of their types, from each page, and the estimate scale", () => {
    expect(readOptions(db, "linear", "DATA").map(({ kind, parent, id }) => [kind, parent, id])).toEqual([
      ["label", null, "l1"],
      ["label", null, "l2"],
      ["person", null, "u1"],
      ["person", null, "u2"],
      ["project", null, "p1"],
      ["project", null, "p2"],
      ["milestone", "p1", "m1"],
      ["milestone", "p2", "m2"],
      ["milestone", "p1", "m3"],
      ["status", null, "todo"],
      ["status", null, "doing"],
      ["status", null, "review"],
      ["status", null, "done"],
      ...["1", "2", "3", "5", "8"].map((id) => ["estimate", null, id]),
    ]);
    expect(failures).toEqual([]);
  });

  test("marks the state of the rule of the team for a start, and not that of a rule of one branch, stores a change of only the rule on the next poll, and marks no state with no rule or a rule with no state", async () => {
    const marked = () => readOptions(db, "linear", "DATA").flatMap(({ id, start }) => (start === undefined ? [] : [id]));
    expect(marked()).toEqual(["doing"]);
    for (const [next, start] of [[[rule("start", "todo")], ["todo"]], [[], []], [[rule("start", "todo")], ["todo"]], [[rule("start", null)], []], [[rule("start", "doing")], ["doing"]]] as const) {
      rules = [...next];
      await poll();
      expect(marked()).toEqual([...start]);
    }
    expect(failures).toEqual([]);
  });

  /** The number and the label of each value of the estimate scale of DATA that telemetry stored. */
  const scale = () => readOptions(db, "linear", "DATA").flatMap(({ kind, id, name }) => (kind === "estimate" ? [`${id} ${name}`] : []));

  test("a T-shirt scale gives each size with the number that Linear stores on the Fibonacci scale", () => {
    expect(scale()).toEqual(["1 XS", "2 S", "3 M", "5 L", "8 XL"]);
  });

  test("a change of the estimate settings replaces the scale on the next poll: the zero and the extended values, and none when estimates are off", async () => {
    estimation = { issueEstimationType: "fibonacci", issueEstimationAllowZero: true, issueEstimationExtended: true };
    await poll();
    expect(scale()).toEqual(["0 0", "1 1", "2 2", "3 3", "5 5", "8 8", "13 13", "21 21"]);
    estimation = { issueEstimationType: "tShirt", issueEstimationAllowZero: false, issueEstimationExtended: true };
    await poll();
    expect(scale()).toEqual(["1 XS", "2 S", "3 M", "5 L", "8 XL", "13 XXL", "21 XXXL"]);
    estimation = { issueEstimationType: "notUsed", issueEstimationAllowZero: false, issueEstimationExtended: false };
    await poll();
    expect(scale()).toEqual([]);
    expect(readOptions(db, "linear", "DATA").filter(({ kind }) => kind === "status")).toHaveLength(4);
    estimation = { issueEstimationType: "tShirt", issueEstimationAllowZero: false, issueEstimationExtended: false };
    await poll();
    expect(failures).toEqual([]);
  });

  test("writes the teams of the workspace from each page, which the options of the team DATA leave out, with the team of the Repo first and then each other team by name", () => {
    expect(readTeams(db, [{ name: "data", linear: ["DATA"] }])).toEqual([
      { key: "DATA", id: "t-data", name: "Data", repo: "data" },
      { key: "ADS", id: "t-ads", name: "Ads", repo: null },
      { key: "OPS", id: "t-ops", name: "Operations", repo: null },
    ]);
    expect(readOptions(db, "linear", "DATA").some(({ id }) => id.startsWith("t-"))).toBe(false);
  });

  test("a second poll with the same answers writes nothing, and a change of the options of DATA keeps the rows of the teams", async () => {
    const changes = totalChanges(db);
    await poll();
    expect(totalChanges(db)).toBe(changes);
    const teamRows = () => db.query("SELECT id, source, source_id, name FROM option WHERE kind = 'team' ORDER BY id").all();
    const teamsBefore = teamRows();
    responses[request("L1")] = () => ofRoot([named("l3")]);
    await poll();
    expect(readOptions(db, "linear", "DATA").filter(({ kind }) => kind === "label").map(({ id }) => id)).toEqual(["l1", "l3"]);
    expect(teamRows()).toEqual(teamsBefore);
    expect(failures).toEqual([]);
  });

  test("a read of the teams that fails keeps them, and is a failed read of the options of DATA", async () => {
    const teamsBefore = readTeams(db, []);
    workspace = { data: { teams: null } };
    await poll();
    expect(readTeams(db, [])).toEqual(teamsBefore);
    expect(failures.map(failureOf)).toMatchObject([{ tracker: "linear", source: "DATA", read: "options" }]);
    expect(failures[0]?.error.message).toStartWith('Linear {"after":null}: the response does not fit its shape.');
    workspace = undefined;
    failures.length = 0;
  });

  test("each request of the read is below the maximum complexity of Linear", () => {
    const sent = [...new Set(queries)];
    // The first request, a page of each of the six connections, and the one query of each page of the teams.
    expect(sent).toHaveLength(8);
    for (const query of sent) expect(linearComplexity(query)).toBeLessThan(10_000);
  });

  test("the complexity model gives the score that Linear gave the query that it refused", () => {
    const refused = `query ($team: String!) {
  teams(filter: { key: { eq: $team } }) { nodes { members(first: 250, filter: { active: { eq: true } }) { pageInfo { hasNextPage endCursor } nodes { id name } } projects(first: 100) { pageInfo { hasNextPage endCursor } nodes { id name projectMilestones(first: 250) { nodes { id name } } } } states(first: 250) { nodes { id name type position } } } }
  issueLabels(first: 250, filter: { isGroup: { eq: false }, or: [{ team: { key: { eq: $team } } }, { team: { null: true } }] }) { pageInfo { hasNextPage endCursor } nodes { id name } }
}`;
    // Linear answered "Query too complex. Complexity: 1560149.9999999998. Maximum allowed complexity: 10000."
    expect(linearComplexity(refused)).toBe(1_560_150);
  });

  test("a team key that no team has keeps the options and gives a warning", async () => {
    const before = readOptions(db, "linear", "DATA");
    teams = [];
    await poll();
    expect(readOptions(db, "linear", "DATA")).toEqual(before);
    expect(failures.map(failureOf)).toMatchObject([{ tracker: "linear", source: "DATA", read: "options" }]);
    expect(failures[0]?.error.message).toStartWith('Linear {"team":"DATA"}: the response does not fit its shape.');
  });
});
