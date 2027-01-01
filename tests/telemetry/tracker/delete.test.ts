import { afterAll, expect, test } from "bun:test";
import { z } from "zod";
import type { TrackerName } from "../../../src/core/config/user-file.ts";
import { addDelete, readDeleteSubject } from "../../../src/core/sync/delete.ts";
import { readIssueValues } from "../../../src/core/sync/values.ts";
import { addEdit, readWrites } from "../../../src/core/sync/write.ts";
import { NotFound, Refused } from "../../../src/telemetry/github.ts";
import { recordIssue } from "../../../src/telemetry/tracker/issue-rows.ts";
import { pollIssues, sourceMarks } from "../../../src/telemetry/tracker/issues.ts";
import { LinearRefused } from "../../../src/telemetry/tracker/linear.ts";
import type { TrackerIssue } from "../../../src/telemetry/tracker/tracker.ts";
import { commentsAsked, fakeGitHub, issueRepository } from "../fake-github.ts";
import { fakeLinear } from "./fake-linear.ts";
import { syncWorld, trackerIssue } from "./model.ts";
import { withProjects } from "./fake-projects.ts";

const repos = [{ name: "data", github: ["acme/data"], linear: ["DATA"] }];
const keyOf = (tracker: TrackerName) => (number: number) => (tracker === "github" ? `#${number}` : `DATA-${number}`);
const idOf = (tracker: TrackerName) => (number: number) => `${tracker}-${number}`;

/**
 * The sync world with six more Issues in each Tracker, as a poll wrote them: #12 (DATA-12 in Linear) is a sub-issue of #1, #3 blocks
 * it, it blocks #17, and #19 and the closed #21 are its sub-issues.
 */
function linkedWorld() {
  const world = syncWorld();
  for (const tracker of ["github", "linear"] as const) {
    const [key, id] = [keyOf(tracker), idOf(tracker)];
    const issues = [
      trackerIssue(tracker, { source_id: id(1), key: key(1), title: "Billing" }),
      trackerIssue(tracker, { source_id: id(3), key: key(3), title: "Export" }),
      trackerIssue(tracker, { source_id: id(12), key: key(12), title: "Refunds", parent: id(1), blockers: [id(3)] }),
      trackerIssue(tracker, { source_id: id(17), key: key(17), title: "Tax", blockers: [id(12)] }),
      trackerIssue(tracker, { source_id: id(19), key: key(19), title: "Invoices", parent: id(12) }),
      trackerIssue(tracker, { source_id: id(21), key: key(21), title: "Receipts", state: "closed", parent: id(12) }),
    ];
    world.db.transaction(() => {
      for (const issue of issues) {
        world[tracker].world.set(issue.source_id, issue);
        recordIssue(world.poll, tracker, issue, 1, [1]);
      }
    })();
  }
  const subjectOf = (key: string) => readDeleteSubject(world.db, { kind: "issue", id: world.idOf(key) }, repos);
  return { ...world, subjectOf };
}

test.each(["github", "linear"] as const)("a re-wired delete of a %s Issue gives each Issue that it blocks its blocker, moves each sub-issue, open or closed, to its parent, and then deletes it", async (tracker) => {
  const world = linkedWorld();
  const [key, id] = [keyOf(tracker), idOf(tracker)];
  const ids = addDelete(world.db, world.subjectOf(key(12)), "rewire", 1_000);
  await world.send();
  // The delete waits for its re-wire writes, so each one goes out first.
  expect(world.sent).toEqual([
    `${tracker} ${key(17)} blockers add {"id":"${id(3)}","key":"${key(3)}"}`,
    `${tracker} ${key(19)} parent set {"id":"${id(1)}","key":"${key(1)}"}`,
    `${tracker} ${key(21)} parent set {"id":"${id(1)}","key":"${key(1)}"}`,
    `${tracker} delete ${key(12)}`,
  ]);
  expect(readWrites(world.db, { ids }).map(({ outcome, sent_at }) => ({ outcome, sent_at }))).toEqual(ids.map(() => ({ outcome: "done", sent_at: 1_000 })));
  const model = world[tracker];
  expect(await model.writer.links({ kind: "issue", id: id(12) })).toBeNull();
  expect(model.world.get(id(17))?.blockers).toEqual([id(3)]);
  expect([model.world.get(id(19))?.parent, model.world.get(id(21))?.parent]).toEqual([id(1), id(1)]);
  // Linear trashes each sub-issue of an Issue that it deletes, also a closed one, so each sub-issue that moved first stays.
  expect([model.hidden.has(id(19)), model.hidden.has(id(21))]).toEqual([false, false]);
  expect(readIssueValues(world.db, world.idOf(key(19))).values.parent).toEqual({ id: id(1), key: key(1) });
  expect(readIssueValues(world.db, world.idOf(key(17))).values.blockers).toEqual([{ id: id(3), key: key(3) }, { id: id(12), key: key(12) }]);
  expect(world.warnings).toEqual([]);
});

test.each([
  ["github", "p1", { id: "p2", name: "Roadmap" }, "#14", "i14", ['github #14 projects add {"id":"p2","name":"Roadmap"}', 'github #14 projects remove {"id":"p1","name":"Billing"}']],
  ["linear", "lp1", { id: "lp2", name: "Export" }, "DATA-7", "lin-7", ['linear DATA-7 projects set {"id":"lp2","name":"Export"}']],
] as const)("a re-wired delete of a %s Project moves each of its Issues to the Project that the user picked, and then deletes the Project", async (tracker, project, moveTo, key, issueId, rewire) => {
  const world = syncWorld();
  const row = world.db.query<{ id: number }, [string]>("SELECT id FROM project WHERE source_id = ?").get(project)?.id ?? 0;
  const ids = addDelete(world.db, readDeleteSubject(world.db, { kind: "project", id: row }, repos), { moveTo }, 1_000);
  await world.send();
  expect(world.sent).toEqual([...rewire, `${tracker} delete the Project ${project}`]);
  expect(readWrites(world.db, { ids }).map(({ outcome }) => outcome)).toEqual([...rewire, "delete"].map(() => "done"));
  const model = world[tracker];
  expect(await model.writer.links({ kind: "project", id: project })).toBeNull();
  // The Issue left the deleted Project, so Linear did not archive it with the Project.
  expect(model.world.get(issueId)?.projects.map(({ source_id }) => source_id)).toEqual([moveTo.id]);
  expect(model.hidden.has(issueId)).toBe(false);
  expect(readIssueValues(world.db, world.idOf(key)).values.projects.map(({ id }) => id)).toEqual([moveTo.id]);
});

test("a delete that the Tracker refuses, for example from a GitHub user who is not an admin, fails with the reason of the Tracker and one warning, and Lander sends it no more", async () => {
  const world = linkedWorld();
  let calls = 0;
  world.writers.github.remove = async () => {
    calls += 1;
    throw new Refused("POST /graphql", "Only admins can delete issues.", "refused");
  };
  const [id] = addDelete(world.db, world.subjectOf("#12"), "keep", 1_000);
  await world.send();
  await world.send();
  expect(calls).toBe(1);
  expect(readWrites(world.db, { ids: [id ?? 0] })[0]).toMatchObject({ outcome: "failed", reason: "GitHub refused the write: Only admins can delete issues." });
  expect(world.warnings).toEqual([`The write ${id} failed: GitHub refused the write: Only admins can delete issues.`]);
  expect(world.github.world.has("github-12")).toBe(true);
});

test("a delete is skipped with a reason that names each new link when the target got a link in a source of the config after Lander showed its links, also to an Issue that no poll read yet, and a link that is gone, or that joins an Issue outside the config, changes nothing", async () => {
  const world = linkedWorld();
  const [github] = addDelete(world.db, world.subjectOf("#12"), "keep", 1_000);
  const [linear] = addDelete(world.db, world.subjectOf("DATA-12"), "keep", 1_000);
  const model = (tracker: TrackerName, id: string) => {
    const issue = world[tracker].world.get(id);
    if (issue === undefined) throw new Error(`The world has ${id}.`);
    return issue;
  };
  model("github", "i15").blockers.push("github-12");
  model("github", "github-12").blockers = [];
  world.github.world.set("github-99", trackerIssue("github", { source_id: "github-99", key: "#99", source: "acme/web", blockers: ["github-12"] }));
  // A person adds a sub-issue in the Linear team DATA after the prompt, and no poll has read it yet.
  world.linear.world.set("linear-50", trackerIssue("linear", { source_id: "linear-50", key: "DATA-50", parent: "linear-12" }));
  await world.send();
  expect(world.sent).toEqual([]);
  expect(readWrites(world.db, { ids: [github ?? 0, linear ?? 0] }).map(({ outcome, reason }) => ({ outcome, reason }))).toEqual([
    { outcome: "skipped", reason: "#12 blocks #15 now in GitHub, after Lander showed its links, so Lander kept #12." },
    { outcome: "skipped", reason: "DATA-50 is a sub-issue of DATA-12 now in Linear, after Lander showed its links, so Lander kept DATA-12." },
  ]);
});

test("a delete whose re-wire write failed is skipped with the reason of that write, and Lander deletes nothing", async () => {
  const world = linkedWorld();
  const { send } = world.writers.github;
  world.writers.github.send = async (issue, change) => {
    if (change.field === "blockers") throw new Refused("POST /graphql", "Resource not accessible by integration", "refused");
    return send(issue, change);
  };
  const ids = addDelete(world.db, world.subjectOf("#12"), "rewire", 1_000);
  await world.send();
  expect(world.sent).toEqual(['github #19 parent set {"id":"github-1","key":"#1"}', 'github #21 parent set {"id":"github-1","key":"#1"}']);
  expect(readWrites(world.db, { ids }).map(({ outcome, reason }) => ({ outcome, reason }))).toEqual([
    { outcome: "failed", reason: "GitHub refused the write: Resource not accessible by integration" },
    { outcome: "done", reason: null },
    { outcome: "done", reason: null },
    { outcome: "skipped", reason: `Lander kept #12, because its re-wire write ${ids[0]} (#17 add blocker #3) failed: GitHub refused the write: Resource not accessible by integration` },
  ]);
  expect(world.github.world.has("github-12")).toBe(true);
});

test("a delete waits with no read while an older write of its Tracker is pending, and a delete in the other Tracker does not wait for it", async () => {
  const world = linkedWorld();
  addEdit(world.db, readIssueValues(world.db, world.idOf("#15")), { field: "title", kind: "set", value: "Report all" }, 1_000);
  const [github] = addDelete(world.db, world.subjectOf("#12"), "keep", 1_000);
  const [linear] = addDelete(world.db, world.subjectOf("DATA-12"), "keep", 1_000);
  const reads: string[] = [];
  const { links } = world.writers.github;
  world.writers.github.links = (target) => {
    reads.push(target.id);
    return links(target);
  };
  // The read right after the title goes out still gives the old title, so the title stays pending in this run.
  world.github.state.lag = true;
  await world.send();
  expect(world.sent).toEqual(['github #15 title set "Report all"', "linear delete DATA-12"]);
  expect(reads).toEqual([]);
  expect(readWrites(world.db, { ids: [github ?? 0, linear ?? 0] }).map(({ outcome }) => outcome)).toEqual([null, "done"]);
  await world.send();
  expect(world.sent.slice(2)).toEqual(["github delete #12"]);
  expect(readWrites(world.db, { ids: [github ?? 0] })[0]?.outcome).toBe("done");
});

test("a delete whose re-wire write is pending waits with no read, also for a newer write, and a delete that names a re-wire write that Lander does not have is skipped", async () => {
  const world = linkedWorld();
  const [waits] = addDelete(world.db, world.subjectOf("#15"), "keep", 1_000);
  const [missing] = addDelete(world.db, world.subjectOf("DATA-8"), "keep", 1_000);
  const title = addEdit(world.db, readIssueValues(world.db, world.idOf("#14")), { field: "title", kind: "set", value: "Export all" }, 1_000);
  const rewire = (id: number | undefined, rewires: number[]) => world.db.run("UPDATE write SET value = json_set(value, '$.rewire', json(?)) WHERE id = ?", [JSON.stringify(rewires), id ?? 0]);
  rewire(waits, [title]);
  rewire(missing, [999]);
  const reads: string[] = [];
  const { links } = world.writers.github;
  world.writers.github.links = (target) => {
    reads.push(target.id);
    return links(target);
  };
  await world.send();
  expect(world.sent).toEqual(['github #14 title set "Export all"']);
  expect(reads).toEqual([]);
  expect(readWrites(world.db, { ids: [waits ?? 0, missing ?? 0] }).map(({ outcome, reason }) => ({ outcome, reason }))).toEqual([
    { outcome: null, reason: null },
    { outcome: "skipped", reason: "Lander kept DATA-8, because Lander has no write 999, which the delete names as a re-wire write." },
  ]);
  await world.send();
  expect(world.sent.slice(1)).toEqual(["github delete #15"]);
  expect(readWrites(world.db, { ids: [waits ?? 0] })[0]?.outcome).toBe("done");
});

test.each([
  ["github", "#12", "github-12", new NotFound("POST /graphql", "Could not resolve to a node with the global id of 'github-12'.")],
  ["linear", "DATA-12", "linear-12", new LinearRefused("Linear", "Entity not found: Issue", "refused")],
] as const)("a %s delete whose call fails because a person deleted the target first is done, with no warning", async (tracker, key, id, error) => {
  const world = linkedWorld();
  const model = world[tracker];
  world.writers[tracker].remove = async () => {
    if (tracker === "github") model.world.delete(id);
    else model.hidden.set(id, "trashed");
    throw error;
  };
  const [remove] = addDelete(world.db, world.subjectOf(key), "keep", 1_000);
  await world.send();
  expect(readWrites(world.db, { ids: [remove ?? 0] })[0]).toMatchObject({ outcome: "done", reason: null, sent_at: 1_000 });
  expect(world.warnings).toEqual([]);
});

/** The node of a GitHub Issue as GitHub gives it, from the Issue of the made-up Tracker. */
function githubNode(issue: TrackerIssue) {
  return {
    id: issue.source_id,
    number: Number(issue.key.slice(1)),
    title: issue.title,
    body: issue.body,
    url: issue.url,
    state: issue.state === "open" ? "OPEN" : "CLOSED",
    // No Issue of the linked world has an issue status.
    status: null,
    updatedAt: issue.updated_at,
    repository: issueRepository(issue.source),
    labels: { nodes: issue.labels },
    assignees: { nodes: issue.assignees.map(({ id, name }) => ({ id, login: name })) },
    milestone: issue.milestone === null ? null : { id: issue.milestone.id, title: issue.milestone.name },
    projectItems: {
      nodes: issue.projects.map((project) => ({
        id: project.item_id,
        project: { id: project.source_id, title: project.title, url: project.url, updatedAt: project.updated_at },
        fieldValueByName: project.status === null ? null : { name: project.status.name, optionId: project.status.id },
      })),
    },
    blockedBy: { nodes: issue.blockers.map((id) => ({ id })) },
    parent: issue.parent === null ? null : { id: issue.parent },
    closedByPullRequestsReferences: { nodes: [] },
  };
}

/** The node of a Linear Issue as Linear gives it to a read by ID, from the Issue of the made-up Tracker and the reason that it hides the Issue. */
function linearNode(issue: TrackerIssue, hidden: "trashed" | "archived" | undefined) {
  const [project] = issue.projects;
  return {
    id: issue.source_id,
    identifier: issue.key,
    title: issue.title,
    description: issue.body,
    url: issue.url,
    updatedAt: issue.updated_at,
    priority: issue.priority,
    estimate: issue.estimate,
    dueDate: issue.due_date,
    state: { ...issue.status, type: issue.state === "open" ? "unstarted" : "completed" },
    team: { key: issue.source },
    labels: { nodes: issue.labels },
    assignee: issue.assignees[0] ?? null,
    projectMilestone: issue.milestone,
    project: project === undefined ? null : { id: project.source_id, name: project.title, url: project.url, updatedAt: project.updated_at },
    inverseRelations: { nodes: issue.blockers.map((id) => ({ type: "blocks", issue: { id } })) },
    parent: issue.parent === null ? null : { id: issue.parent },
    attachments: { nodes: [] },
    trashed: hidden === "trashed" ? true : null,
    archivedAt: hidden === undefined ? null : "2026-12-20T00:00:00.000Z",
  };
}

test("after a delete, the next poll closes the row of each Issue that the Tracker deleted or trashed, keeps its work, and deletes no row", async () => {
  const world = linkedWorld();
  world.db.run("INSERT INTO agent (id, repo_id, harness) VALUES (1, 1, 'fake')");
  world.db.run("INSERT INTO work (agent_id, issue_id) VALUES (1, ?)", [world.idOf("#12")]);
  addDelete(world.db, world.subjectOf("#12"), "keep", 1_000);
  addDelete(world.db, world.subjectOf("DATA-12"), "keep", 1_000);
  await world.send();
  expect(world.sent).toEqual(["github delete #12", "linear delete DATA-12"]);
  const page = (nodes: unknown[]) => ({ pageInfo: { hasNextPage: false, endCursor: null }, nodes });
  const asked = (request: string) => z.object({ ids: z.array(z.string()) }).parse(JSON.parse(request.slice("POST /graphql ".length))).ids;
  // The answer of GitHub for the IDs: null in the place of each deleted Issue, with an error of the type NOT_FOUND.
  const nodesOf = (ids: string[], node: (issue: TrackerIssue) => unknown) => {
    const nodes = ids.map((id) => {
      const issue = world.github.world.get(id);
      return issue === undefined ? null : node(issue);
    });
    return { data: { nodes }, errors: ids.flatMap((id, index) => (nodes[index] === null ? [{ type: "NOT_FOUND", path: ["nodes", index], message: `Could not resolve to a node with the global id of '${id}'.` }] : [])) };
  };
  const github = fakeGitHub(withProjects((request) => {
    if (request === 'POST /graphql {"owner":"acme","name":"data","after":null}') return { data: { repository: { issues: page([...world.github.world.values()].map(githubNode)) } } };
    const commented = commentsAsked(request);
    if (commented !== undefined) return nodesOf(commented, () => ({ comments: { nodes: [] } }));
    return request.startsWith('POST /graphql {"ids":') ? nodesOf(asked(request), githubNode) : undefined;
  }));
  const open = [...world.linear.world.values()].filter(({ source_id }) => !world.linear.hidden.has(source_id));
  const linear = fakeLinear(withProjects((request) => {
    if (request.startsWith('POST /graphql {"team":"DATA"')) return { data: { issues: page(open.map((issue) => linearNode(issue, undefined))) } };
    if (!request.startsWith('POST /graphql {"ids":')) return undefined;
    return { data: { issues: page(asked(request).flatMap((id) => world.linear.world.get(id) ?? []).map((issue) => linearNode(issue, world.linear.hidden.get(issue.source_id)))) } };
  }));
  afterAll(() => linear.stop());
  const rows = () => world.db.query("SELECT count(*) AS n FROM issue").get();
  const before = rows();
  await pollIssues(world.db, { github: github.github, linear: linear.linear }, repos, sourceMarks(), ({ error }) => world.warnings.push(error.message), () => 2_000);
  expect(rows()).toEqual(before);
  const facts = world.db.query<{ fact: string }, []>("SELECT fact FROM signal WHERE observed_at = 2000 AND fact LIKE '%was%' ORDER BY id").all().map(({ fact }) => fact);
  expect(facts).toEqual(["#12 was deleted", "DATA-12 was trashed", "DATA-19 was trashed"]);
  expect(world.db.query("SELECT key, state FROM issue WHERE key IN ('#12', 'DATA-12', 'DATA-19') ORDER BY id").all()).toEqual([
    { key: "#12", state: "closed" },
    { key: "DATA-12", state: "closed" },
    { key: "DATA-19", state: "closed" },
  ]);
  expect(world.db.query("SELECT count(*) AS n FROM work WHERE issue_id = ?").get(world.idOf("#12"))).toEqual({ n: 1 });
  expect(world.warnings).toEqual([]);
});
