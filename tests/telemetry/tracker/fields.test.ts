import type { Database } from "bun:sqlite";
import { afterAll, describe, expect, test } from "bun:test";
import { openDatabase } from "../../../src/core/database.ts";
import { type IssueRef, type ProjectValues, readIssueValues } from "../../../src/core/sync/values.ts";
import type { FailedRead } from "../../../src/telemetry/process/background.ts";
import { pollIssues, sourceMarks } from "../../../src/telemetry/tracker/issues.ts";
import { failureOf, fakeGitHub, planningStatus, recording } from "../fake-github.ts";
import { githubEdited, linearEdited } from "./before.ts";
import { fakeLinear, noLinear } from "./fake-linear.ts";
import { withProjects } from "./fake-projects.ts";

// A change that the user makes to a field of an Issue in its Tracker shows in Lander after one poll.

const totalChanges = (db: Database) => db.query<{ n: number }, []>("SELECT total_changes() AS n").get()?.n;
const lastSignal = (db: Database) => db.query<{ fact: string }, []>("SELECT fact FROM signal ORDER BY id DESC LIMIT 1").get()?.fact;
const valuesOf = (db: Database, key: string) => readIssueValues(db, db.query<{ id: number }, [string]>("SELECT id FROM issue WHERE key = ?").get(key)?.id ?? 0).values;

describe("a change of each field of a GitHub Issue in GitHub", async () => {
  const responses = await recording("github-GClunies-lander-issues");
  const lander = { id: "PVT_kwHOAbpLvs4BvSHm", name: "Lander" };
  const roadmap = { id: "PVT_roadmap", name: "Roadmap" };
  const urls = { [lander.id]: "https://github.com/users/GClunies/projects/2", [roadmap.id]: "https://github.com/users/GClunies/projects/3" };
  const item = (id: string, project: { id: string; name: string }, status: { name: string; optionId: string } | null) => ({
    id,
    project: { id: project.id, title: project.name, url: urls[project.id], updatedAt: "2026-12-17T00:00:00Z" },
    fieldValueByName: status,
  });
  const edited = githubEdited(responses, 15, {
    title: "Board chat input, with history",
    body: "The new body.",
    status: planningStatus("In progress"),
    labels: { nodes: [{ id: "LA_kwDOWNlZO88AAAADH4zGCA", name: "bug" }] },
    assignees: { nodes: [{ id: "MDQ6VXNlcjI4OTg2MzAy", login: "GClunies" }] },
    milestone: { id: "MI_v1", title: "v1" },
    projectItems: { nodes: [item("PVTI_lander_15", lander, { name: "In Progress", optionId: "47fc9ee4" }), item("PVTI_roadmap_15", roadmap, null)] },
    blockedBy: { nodes: [{ id: "I_kwDOWNlZO88AAAABnB8yNQ" }] },
    parent: { id: "I_kwDOWNlZO88AAAABnB8yNQ" },
  });
  const cleared = githubEdited(responses, 15, { labels: { nodes: [] }, assignees: { nodes: [] }, milestone: null, projectItems: { nodes: [] }, blockedBy: { nodes: [] }, parent: null });
  let view: unknown;
  const github = fakeGitHub(withProjects((request) => (request.startsWith('POST /graphql {"owner":"GClunies","name":"lander","after":') && view !== undefined ? view : responses[request])));
  const db = openDatabase(":memory:");
  let now = 1;
  const poll = () => pollIssues(db, { github: github.github, linear: noLinear }, [{ name: "lander", github: ["GClunies/lander"], linear: [] }], sourceMarks(), ({ error }) => github.warnings.push(error.message), () => now);
  await poll();

  test("a poll writes each field as GitHub gives it, with the Status of each Project item", () => {
    expect(valuesOf(db, "#15")).toEqual({
      title: "Board chat input",
      body: expect.any(String),
      state: "open",
      status: [
        { project: null, option: null },
        { project: lander, option: { id: "98236657", name: "Done" } },
      ],
      phase: "backlog",
      labels: [],
      projects: [lander],
      blockers: [],
      parent: null,
      assignees: [],
      milestone: null,
      priority: null,
      due_date: null,
      estimate: null,
    });
  });

  test("the next poll shows a new title, body, status, Status of a Project, label, Project, blocker, parent, assignee, and milestone, with one signal of each change, and the poll after it writes nothing", async () => {
    view = edited;
    now = 2;
    await poll();
    expect(valuesOf(db, "#15")).toEqual({
      title: "Board chat input, with history",
      body: "The new body.",
      state: "open",
      status: [
        { project: null, option: { id: "IS_kgAE", name: "In progress" } },
        { project: lander, option: { id: "47fc9ee4", name: "In Progress" } },
        { project: roadmap, option: null },
      ],
      phase: "started",
      labels: ["bug"],
      projects: [lander, roadmap],
      blockers: [{ id: "I_kwDOWNlZO88AAAABnB8yNQ", key: "#16" }],
      parent: { id: "I_kwDOWNlZO88AAAABnB8yNQ", key: "#16" },
      assignees: [{ id: "MDQ6VXNlcjI4OTg2MzAy", name: "GClunies" }],
      milestone: { id: "MI_v1", name: "v1" },
      priority: null,
      due_date: null,
      estimate: null,
    });
    expect(db.query("SELECT step, fact FROM signal WHERE observed_at = 2 AND fact LIKE '%#15%' ORDER BY id").all()).toEqual([{ step: "opened", fact: "the title and body of #15 changed" }, { step: "ready", fact: "#16 blocks #15" }, { step: "opened", fact: "#15 is a sub-issue of #16" }]);
    // The board shows #15 under its first Project only, so the read of the text of the Projects by ID leaves out Roadmap.
    const asked = github.requests.findLast(({ request }) => request.startsWith('POST /graphql {"ids":'))?.request;
    expect(asked).toBe(`POST /graphql {"ids":["${lander.id}"]}`);
    const changes = totalChanges(db);
    await poll();
    expect(totalChanges(db)).toBe(changes);
    expect(github.warnings).toEqual([]);
  });

  test("the next poll shows the removal of each label, assignee, milestone, Project, blocker, and parent", async () => {
    view = cleared;
    now = 3;
    await poll();
    expect(valuesOf(db, "#15")).toMatchObject({ status: [{ project: null, option: null }], phase: "backlog", labels: [], projects: [], blockers: [], parent: null, assignees: [], milestone: null });
    expect(lastSignal(db)).toBe("#15 is no longer a sub-issue of #16");
    expect(db.query("SELECT count(*) AS n FROM issue_project JOIN issue ON issue.id = issue_project.issue_id WHERE issue.key = '#15'").get()).toEqual({ n: 0 });
    expect(github.warnings).toEqual([]);
  });
});

describe("a change of the summary or the body of a Project in its Tracker", async () => {
  const [githubResponses, linearResponses] = await Promise.all([recording("github-GClunies-lander-issues"), recording("linear-DATA-issues")]);
  const texts = new Map<string, ProjectValues>();
  const github = fakeGitHub(withProjects((request) => githubResponses[request], texts));
  const linear = fakeLinear(withProjects((request) => linearResponses[request], texts));
  afterAll(() => linear.stop());
  const db = openDatabase(":memory:");
  const warnings: string[] = [];
  const repos = [
    { name: "lander", github: ["GClunies/lander"], linear: [] },
    { name: "data", github: [], linear: ["DATA"] },
  ];
  const poll = () => pollIssues(db, { github: github.github, linear: linear.linear }, repos, sourceMarks(), ({ error }) => warnings.push(error.message), () => 1);
  const projectOf = (tracker: string) => db.query<{ source_id: string; title: string }, [string]>("SELECT source_id, title FROM project WHERE tracker = ? ORDER BY id LIMIT 1").get(tracker);
  const textOf = (sourceId: string) => db.query<ProjectValues, [string]>("SELECT summary, body FROM project WHERE source_id = ?").get(sourceId);
  const signalCount = () => db.query<{ n: number }, []>("SELECT count(*) AS n FROM signal").get()?.n ?? 0;
  await poll();

  test("a poll writes the summary and the body of each GitHub and Linear Project from the read by ID, a change shows after one poll with one signal, and the next poll writes nothing", async () => {
    const [lander, data] = [projectOf("github"), projectOf("linear")];
    if (lander === null || data === null) throw new Error("The recordings have a GitHub and a Linear Project.");
    // Neither Tracker gave a summary or a body yet: GitHub gives null for each, and Linear gives null for the content.
    expect([textOf(lander.source_id), textOf(data.source_id)]).toEqual([
      { summary: "", body: "" },
      { summary: "", body: "" },
    ]);
    texts.set(lander.source_id, { summary: "The board of Lander.", body: "Each Issue of Lander.\r\n" });
    texts.set(data.source_id, { summary: "The data work.", body: "* Each import\n* Each export" });
    const count = signalCount();
    await poll();
    expect([textOf(lander.source_id), textOf(data.source_id)]).toEqual([
      { summary: "The board of Lander.", body: "Each Issue of Lander.\r\n" },
      { summary: "The data work.", body: "* Each import\n* Each export" },
    ]);
    expect(db.query("SELECT step, fact FROM signal ORDER BY id").all().slice(count)).toEqual([{ step: "opened", fact: `the Project ${lander.title} changed` }, { step: "opened", fact: `the Project ${data.title} changed` }]);
    const changes = totalChanges(db);
    await poll();
    expect(totalChanges(db)).toBe(changes);
    expect([...github.warnings, ...warnings]).toEqual([]);
  });
});

test("when the read of the Projects of the board fails, it is a failed read of the Projects of each source whose Issues show a Project", async () => {
  const responses = await recording("github-GClunies-lander-issues");
  const projects = withProjects((request) => responses[request]);
  const github = fakeGitHub((request, query) => (query.includes("shortDescription") ? undefined : projects(request, query)));
  const db = openDatabase(":memory:");
  const failures: FailedRead[] = [];
  await pollIssues(db, { github: github.github, linear: noLinear }, [{ name: "lander", github: ["GClunies/lander"], linear: [] }], sourceMarks(), (failure) => failures.push(failure), () => 2);
  expect(failures.map(failureOf)).toMatchObject([{ tracker: "github", source: "GClunies/lander", read: "Projects" }]);
  expect(failures[0]?.error.message).toStartWith('POST /graphql {"ids":');
});

describe("a change of each field of a Linear Issue in Linear", async () => {
  const responses = await recording("linear-DATA-issues");
  const uuid = (rank: number) => `00000000-0000-4000-8000-${String(rank).padStart(12, "0")}`;
  const project9 = { id: uuid(17), name: "Project 9" };
  const edited = linearEdited(responses, "DATA-132", {
    title: "Export the refunds",
    description: "The new body.",
    state: { id: uuid(123), name: "In Progress", type: "started", position: 2 },
    labels: { nodes: [{ id: uuid(128), name: "Label 2" }] },
    project: { ...project9, url: "https://linear.app/acme/project/project-9", updatedAt: "2026-12-17T00:00:00.000Z" },
    assignee: { id: uuid(140), name: "Person 1" },
    projectMilestone: { id: uuid(141), name: "Milestone 1" },
    priority: 2,
    estimate: 5,
    dueDate: "2026-12-31",
  });
  const cleared = linearEdited(responses, "DATA-132", { description: null, project: null, assignee: null, projectMilestone: null, priority: 0, estimate: null, dueDate: null });
  let view: unknown;
  const linear = fakeLinear(withProjects((request) => (request.startsWith('POST /graphql {"team":') && view !== undefined ? view : responses[request])));
  afterAll(() => linear.stop());
  const db = openDatabase(":memory:");
  const warnings: string[] = [];
  let now = 1;
  const poll = () => pollIssues(db, { github: fakeGitHub(() => undefined).github, linear: linear.linear }, [{ name: "data", github: [], linear: ["DATA"] }], sourceMarks(), ({ error }) => warnings.push(error.message), () => now);
  await poll();

  test("a poll writes each field as Linear gives it, with the workflow state as the status", () => {
    expect(valuesOf(db, "DATA-132")).toEqual({
      title: "Issue DATA-132",
      body: "The body of the Issue.",
      state: "open",
      status: [{ project: null, option: { id: uuid(121), name: "Backlog" } }],
      phase: "backlog",
      labels: ["Label 1", "Label 4", "Label 3"],
      projects: [{ id: uuid(101), name: "Project 2" }],
      blockers: [],
      parent: null,
      assignees: [],
      milestone: null,
      priority: 0,
      due_date: null,
      // Telemetry has read no estimate scale of DATA here, so the label of the estimate is its number.
      estimate: { id: "3", name: "3" },
    });
  });

  test("the next poll shows a new title, body, workflow state, label, Project, assignee, milestone, priority, estimate, and due date, and the poll after it writes nothing", async () => {
    view = edited;
    now = 2;
    await poll();
    expect(valuesOf(db, "DATA-132")).toEqual({
      title: "Export the refunds",
      body: "The new body.",
      state: "open",
      status: [{ project: null, option: { id: uuid(123), name: "In Progress" } }],
      phase: "started",
      labels: ["Label 2"],
      projects: [project9],
      blockers: [],
      parent: null,
      assignees: [{ id: uuid(140), name: "Person 1" }],
      milestone: { id: uuid(141), name: "Milestone 1" },
      priority: 2,
      due_date: "2026-12-31",
      estimate: { id: "5", name: "5" },
    });
    expect(lastSignal(db)).toBe("the title and body of DATA-132 changed");
    const changes = totalChanges(db);
    await poll();
    expect(totalChanges(db)).toBe(changes);
    expect(warnings).toEqual([]);
  });

  test("the next poll shows the removal of the body, Project, assignee, milestone, priority, estimate, and due date", async () => {
    view = cleared;
    now = 3;
    await poll();
    expect(valuesOf(db, "DATA-132")).toMatchObject({ body: "", projects: [], assignees: [], milestone: null, priority: 0, due_date: null, estimate: null });
    expect(warnings).toEqual([]);
  });

  test("the next poll shows a new parent, with its signal, and a parent with no row in a Repo of the config is no parent", async () => {
    const parent = db.query<IssueRef, []>("SELECT source_id AS id, key FROM issue WHERE tracker = 'linear' AND key != 'DATA-132' AND state = 'open' LIMIT 1").get();
    view = linearEdited(responses, "DATA-132", { parent: { id: parent?.id } });
    now = 4;
    await poll();
    expect(valuesOf(db, "DATA-132").parent).toEqual(parent);
    expect(lastSignal(db)).toBe(`DATA-132 is a sub-issue of ${parent?.key}`);
    view = linearEdited(responses, "DATA-132", { parent: { id: "lin-outside" }, updatedAt: "2026-12-20T00:00:00.000Z" });
    now = 5;
    await poll();
    expect(valuesOf(db, "DATA-132").parent).toBeNull();
    expect(lastSignal(db)).toBe(`DATA-132 is no longer a sub-issue of ${parent?.key}`);
    expect(warnings).toEqual([]);
  });
});
