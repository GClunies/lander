import { afterAll, expect, test } from "bun:test";
import { closeChanges } from "../../../src/core/sync/change.ts";
import { readIssueValues } from "../../../src/core/sync/values.ts";
import { addEdit } from "../../../src/core/sync/write.ts";
import { GitHubError } from "../../../src/telemetry/github.ts";
import { type FieldChange, WriteRefused } from "../../../src/telemetry/tracker/send.ts";
import { connectWriters, inTurn, oneAtATime, writeTrackers } from "../../../src/telemetry/tracker/write.ts";
import { fakeGitHub, planningStatuses } from "../fake-github.ts";
import { scene } from "../scene.ts";
import { fakeLinear, noLinear } from "./fake-linear.ts";
import { inStatus, syncWorld, trackerIssue } from "./model.ts";

/**
 * The Repo data of the scene, with dev as its one rung, and the Issues of the sync world: #14, DATA-7, #15, and DATA-8, each with an agent.
 * Each one merged as its commit, and its commit is live on dev. #14 and DATA-7 passed QA on dev, so they landed.
 */
async function writing(status = "", gates = "") {
  const { db, control } = await scene(gates, `[[rungs]]\nname = "dev"\nlive = [{ kind = "branch", branch = "develop" }]\npromote = { kind = "none" }\nstatus = "${status}"\n`);
  const world = syncWorld(db);
  const [i14, d7, i15, d8] = ["#14", "DATA-7", "#15", "DATA-8"].map(world.idOf);
  db.exec(`
    INSERT INTO rung (id, repo_id, name) VALUES (1, 1, 'dev');
    INSERT INTO agent (id, repo_id, harness) VALUES (1, 1, 'fake');
    INSERT INTO work (id, agent_id, issue_id) VALUES (1, 1, ${i14}), (2, 1, ${d7}), (3, 1, ${i15}), (4, 1, ${d8});
    INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state, merge_sha, push_runs_read) VALUES
      (1, 'acme/data', 12, 'change', 1, 0, 'h1', 0, 'merged', 'm1', 1),
      (2, 'acme/data', 13, 'change', 2, 0, 'h2', 0, 'merged', 'm2', 1),
      (3, 'acme/data', 16, 'change', 3, 0, 'h3', 0, 'merged', 'm3', 1),
      (4, 'acme/data', 17, 'change', 4, 0, 'h4', 0, 'merged', 'm4', 1);
    INSERT INTO deployment (rung_id, commit_sha) VALUES (1, 'm1'), (1, 'm2'), (1, 'm3'), (1, 'm4');
    INSERT INTO qa_run (work_id, rung_id, commit_sha, result, reported_at) VALUES (1, 1, 'm1', 'pass', 0), (2, 1, 'm2', 'pass', 0);
  `);
  const write = () => writeTrackers(world.poll, world.writers, control.config);
  return { ...world, write };
}

test("the default waits after QA and the end of the agent, then sends each confirmed close and sets Done only after the close", async () => {
  const { db, sent, write, writes, idOf } = await writing("QA");
  db.run("DELETE FROM qa_run WHERE work_id = 1");
  await write();
  db.run("INSERT INTO qa_run (work_id, rung_id, commit_sha, result, reported_at) VALUES (1, 1, 'm1', 'pass', 0)");
  await write();
  db.run("INSERT INTO agent_end (agent_id, ended_at, reason, report) VALUES (1, 3, 'done', 'Done')");
  await write();
  expect(sent).toEqual(["github #14 status Billing QA"]);
  expect(writes().filter(({ source_id }) => !source_id?.startsWith("status:"))).toEqual([]);

  const close = (key: string) => {
    const issue = readIssueValues(db, idOf(key));
    return addEdit(db, issue, closeChanges[issue.tracker], 1_000);
  };
  close("#14");
  close("DATA-7");
  await write();
  await write();
  expect(sent).toEqual(["github #14 status Billing QA", 'github #14 state set "closed"', "linear DATA-7 status Done", "github #14 status Billing Done"]);
  for (const key of ["#14", "DATA-7"]) expect(() => close(key)).toThrow(`${key} is closed already.`);
});

test("without QA rungs the default waits, and a Repo set to auto closes both Trackers once after the merge runs pass", async () => {
  const { db, control } = await scene("", "rungs = []", ["acme/data"]);
  const { poll, writers, sent, writes, idOf } = syncWorld(db);
  db.exec(`
    INSERT INTO agent (id, repo_id, harness) VALUES (1, 1, 'fake');
    INSERT INTO work (id, agent_id, issue_id) VALUES (1, 1, ${idOf("#14")}), (2, 1, ${idOf("DATA-7")});
    INSERT INTO pull_request (github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state, merge_sha, push_runs_read) VALUES
      ('acme/data', 12, 'change', 1, 0, 'h1', 0, 'merged', 'm1', 1),
      ('acme/data', 13, 'change', 2, 0, 'h2', 0, 'merged', 'm2', 1);
    INSERT INTO agent_end (agent_id, ended_at, reason, report) VALUES (1, 3, 'done', 'Done');
  `);
  await writeTrackers(poll, writers, control.config);
  expect(writes()).toEqual([]);
  const auto = await scene('[gates."acme/data"]\nclose_issue = "auto"', "rungs = []", ["acme/data"]);
  await writeTrackers(poll, writers, auto.control.config);
  await writeTrackers(poll, writers, auto.control.config);
  expect(sent).toEqual(['github #14 state set "closed"', "linear DATA-7 status Done"]);
});

const autoClose = '[gates]\nclose_issue = "auto"';

test("Lander closes each landed Issue that its Tracker did not close one time, and an Issue that the user opens again stays open", async () => {
  const { writers, sent, warnings, write, writes, read, github } = await writing("", autoClose);
  const { current } = writers.github;
  let fails = true;
  writers.github.current = (ids) => (fails ? Promise.reject(new GitHubError("POST /graphql", "GitHub answered 502.", "unavailable")) : current(ids));
  await write();
  // A Linear Issue closes by its workflow state, so its close is a status write to the first done state of its team.
  expect(sent).toEqual(["linear DATA-7 status Done"]);
  expect(warnings).toEqual(["Lander could not send the write 1 to #14, so it tries again. GitHub answered 502."]);
  fails = false;
  await write();
  expect(sent).toEqual(["linear DATA-7 status Done", 'github #14 state set "closed"']);
  expect(writes()).toEqual([
    { source_id: "closed:github:i14", outcome: "done", reason: null },
    { source_id: "closed:linear:lin-7", outcome: "done", reason: null },
  ]);
  const issue14 = github.world.get("i14");
  if (issue14 !== undefined) issue14.state = "open";
  read("github", "i14");
  await write();
  expect(sent).toHaveLength(2);
  expect(writes()).toHaveLength(2);
});

test("Lander closes no Issue that its Tracker closed, and no Issue that is not landed", async () => {
  const { db, sent, write, writes, read, github } = await writing("", autoClose);
  const issue14 = github.world.get("i14");
  if (issue14 !== undefined) issue14.state = "closed";
  read("github", "i14");
  db.run("DELETE FROM qa_run WHERE work_id = 2");
  await write();
  expect(sent).toEqual([]);
  expect(writes()).toEqual([]);
});

test("Lander sets the status of the rung one time on each Issue whose merge commit is live there, so a status that a person sets later stays, and a missing status fails with its reason", async () => {
  const { db, sent, warnings, write, writes, read, github } = await writing("In QA (dev)");
  db.run("DELETE FROM qa_run");
  github.statuses.p1?.push({ id: "st4", name: "In QA (dev)" });
  await write();
  await write();
  // #15 is in no GitHub Project, and the Linear team DATA has no status "In QA (dev)".
  expect(sent).toEqual(["github #14 status Billing In QA (dev)"]);
  expect(writes()).toEqual([
    { source_id: "status:github:i14:1:m1", outcome: "done", reason: null },
    { source_id: "status:linear:lin-7:1:m2", outcome: "failed", reason: 'There is no status "In QA (dev)" in the Linear team DATA.' },
    { source_id: "status:github:i15:1:m3", outcome: "skipped", reason: "#15 is in no open Project, so no Project got the status." },
    { source_id: "status:linear:lin-8:1:m4", outcome: "failed", reason: 'There is no status "In QA (dev)" in the Linear team DATA.' },
  ]);
  expect(warnings).toEqual(['The write 2 failed: There is no status "In QA (dev)" in the Linear team DATA.', 'The write 4 failed: There is no status "In QA (dev)" in the Linear team DATA.']);
  const [billing] = github.world.get("i14")?.projects ?? [];
  if (billing !== undefined) billing.status = { id: "st1", name: "Todo" };
  read("github", "i14");
  await write();
  expect(sent).toHaveLength(1);
});

test("the status of a rung that is also the name of an issue status of GitHub goes only to the Projects of the Issue, and an Issue in no Project gets none", async () => {
  const { db, sent, write, writes, github } = await writing("In progress");
  db.run("DELETE FROM qa_run");
  github.statuses.p1?.push({ id: "st4", name: "In progress" });
  await write();
  expect(sent).toEqual(["github #14 status Billing In progress"]);
  expect(writes().filter(({ source_id }) => source_id?.startsWith("status:github"))).toEqual([
    { source_id: "status:github:i14:1:m1", outcome: "done", reason: null },
    { source_id: "status:github:i15:1:m3", outcome: "skipped", reason: "#15 is in no open Project, so no Project got the status." },
  ]);
  expect(github.world.get("i14")?.status).toBeNull();
});

test("the status of a rung that a person changed in the Tracker after the last read of Lander is skipped, and Lander keeps the status of the person", async () => {
  const { db, sent, write, writes, github } = await writing("In QA (dev)");
  db.run("DELETE FROM qa_run WHERE work_id = 1");
  github.statuses.p1?.push({ id: "st4", name: "In QA (dev)" });
  const [billing] = github.world.get("i14")?.projects ?? [];
  if (billing !== undefined) billing.status = { id: "st2", name: "QA" };
  await write();
  expect(sent.filter((line) => line.startsWith("github #14 status"))).toEqual([]);
  expect(writes()[0]).toEqual({
    source_id: "status:github:i14:1:m1",
    outcome: "skipped",
    reason: 'The status of #14 in the GitHub Project "Billing" changed to "QA" after Lander read it, so Lander kept it.',
  });
});

test("the status of a rung goes to no Project of an Issue when a person changed the status in one of them, and its one write is skipped", async () => {
  const { db, sent, write, writes, github, read } = await writing("In QA (dev)");
  db.run("DELETE FROM qa_run");
  github.statuses.p1?.push({ id: "st4", name: "In QA (dev)" });
  github.statuses.p2?.push({ id: "rt4", name: "In QA (dev)" });
  const issue14 = github.world.get("i14");
  if (issue14 === undefined) throw new Error("The world has #14.");
  issue14.projects.push({ source_id: "p2", title: "Roadmap", url: "u", updated_at: "2026-12-01T00:00:00Z", item_id: "item-14-p2", status: { id: "rt1", name: "Planned" } });
  read("github", "i14");
  const roadmap = issue14.projects[1];
  if (roadmap !== undefined) roadmap.status = { id: "rt9", name: "Shipping" };
  await write();
  expect(sent.filter((line) => line.startsWith("github #14"))).toEqual([]);
  expect(writes()[0]).toEqual({
    source_id: "status:github:i14:1:m1",
    outcome: "skipped",
    reason: 'The status of #14 in the GitHub Project "Roadmap" changed to "Shipping" after Lander read it, so Lander kept it.',
  });
  expect(issue14.projects.map(({ status }) => status?.name)).toEqual(["Todo", "Shipping"]);
});

test("the close of a landed Linear Issue that a person moved to another workflow state after the last read of Lander is skipped, and the Issue keeps the state", async () => {
  const { db, sent, write, writes, linear } = await writing("", autoClose);
  db.run("DELETE FROM qa_run WHERE work_id = 1");
  const data7 = linear.world.get("lin-7");
  if (data7 === undefined) throw new Error("The world has DATA-7.");
  Object.assign(data7, inStatus("linear", "In Progress"));
  await write();
  expect(sent).toEqual([]);
  expect(writes()).toEqual([
    { source_id: "closed:linear:lin-7", outcome: "skipped", reason: 'The status of DATA-7 in the Linear team DATA changed to "In Progress" after Lander read it, so Lander kept it.' },
  ]);
  expect(data7).toMatchObject({ state: "open", status: { id: "ws2", name: "In Progress" } });
});

test("when an Issue lands, Lander sets the status Done one time on each GitHub Issue that got the status of a rung, and on no Linear Issue", async () => {
  const { db, sent, write, writes, github } = await writing("In QA (dev)", autoClose);
  db.run("DELETE FROM qa_run");
  github.statuses.p1?.push({ id: "st4", name: "In QA (dev)" });
  await write();
  db.run("INSERT INTO qa_run (work_id, rung_id, commit_sha, result, reported_at) VALUES (1, 1, 'm1', 'pass', 0), (2, 1, 'm2', 'pass', 0), (3, 1, 'm3', 'pass', 0), (4, 1, 'm4', 'pass', 0)");
  await write();
  await write();
  // #15 got no status of a rung, because it is in no Project, so it gets no Done.
  expect(sent).toEqual([
    "github #14 status Billing In QA (dev)",
    'github #14 state set "closed"',
    "github #14 status Billing Done",
    "linear DATA-7 status Done",
    'github #15 state set "closed"',
    "linear DATA-8 status Done",
  ]);
  expect(writes().slice(4)).toEqual([
    { source_id: "closed:github:i14", outcome: "done", reason: null },
    { source_id: "landed_status:github:i14", outcome: "done", reason: null },
    { source_id: "closed:linear:lin-7", outcome: "done", reason: null },
    { source_id: "closed:github:i15", outcome: "done", reason: null },
    { source_id: "closed:linear:lin-8", outcome: "done", reason: null },
  ]);
});

test("the jobs of inTurn run one after the other, and a job that fails does not stop the next one", async () => {
  const runs: string[] = [];
  let release = () => undefined as void;
  const turns = inTurn();
  const read = turns(async () => {
    runs.push("read");
    await new Promise<void>((resolve) => (release = resolve));
    runs.push("read ends");
    throw new Error("The read failed.");
  });
  const send = turns(async () => void runs.push("send"));
  await Bun.sleep(0);
  expect(runs).toEqual(["read"]);
  release();
  await expect(read).rejects.toThrow("The read failed.");
  await send;
  expect(runs).toEqual(["read", "read ends", "send"]);
});

test("the sends run one at a time, and the calls during a run get one more run after it", async () => {
  const runs: string[] = [];
  let release = () => undefined as void;
  const send = oneAtATime(async () => {
    runs.push("start");
    await new Promise<void>((resolve) => (release = resolve));
    runs.push("end");
  });
  const first = send();
  const second = send();
  const third = send();
  expect(runs).toEqual(["start"]);
  release();
  await Bun.sleep(0);
  expect(runs).toEqual(["start", "end", "start"]);
  release();
  await Promise.all([first, second, third]);
  expect(runs).toEqual(["start", "end", "start", "end"]);
});

/** The name of the operation of a GraphQL mutation, for example `updateIssue`. */
function operation(query: string): string {
  return /\) \{ (\w+)\(/.exec(query)?.[1] ?? "";
}

test("each change of a GitHub Issue goes out as its mutation, with the IDs of the Issue and of the value", async () => {
  const calls: string[] = [];
  const { github } = fakeGitHub((request, query) => {
    if (!query.startsWith("mutation")) return undefined;
    calls.push(`${operation(query)} ${request.slice("POST /graphql ".length)}`);
    return { data: { [operation(query)]: { clientMutationId: null } } };
  });
  const writer = connectWriters(github, noLinear).github;
  const issue = trackerIssue("github", { source_id: "I_1", key: "#1", parent: "I_3", projects: [{ source_id: "PVT_1", title: "Billing", url: "u", updated_at: "2026-12-01T00:00:00Z", item_id: "PVTI_1", status: null }] });
  const named = { id: "X_1", name: "x" };
  const changes: FieldChange[] = [
    { field: "milestone", kind: "set", value: named },
    { field: "milestone", kind: "set", value: null },
    { field: "state", kind: "set", value: "closed" },
    { field: "state", kind: "set", value: "open" },
    { field: "labels", kind: "add", value: named },
    { field: "labels", kind: "remove", value: named },
    { field: "assignees", kind: "add", value: named },
    { field: "assignees", kind: "remove", value: named },
    { field: "blockers", kind: "add", value: { id: "I_2", key: "#2" } },
    { field: "blockers", kind: "remove", value: { id: "I_2", key: "#2" } },
    { field: "projects", kind: "add", value: { id: "PVT_2", name: "Roadmap" } },
    { field: "projects", kind: "remove", value: { id: "PVT_1", name: "Billing" } },
    { field: "parent", kind: "set", value: { id: "I_4", key: "#4" } },
    { field: "parent", kind: "set", value: null },
  ];
  for (const change of changes) await writer.send(issue, change);
  await expect(writer.send(issue, { field: "priority", kind: "set", value: 1 })).rejects.toThrow(new WriteRefused("A GitHub Issue takes no set of priority."));
  expect(calls).toEqual([
    'updateIssue {"id":"I_1","value":"X_1"}',
    'updateIssue {"id":"I_1","value":null}',
    'closeIssue {"id":"I_1"}',
    'reopenIssue {"id":"I_1"}',
    'addLabelsToLabelable {"id":"I_1","value":"X_1"}',
    'removeLabelsFromLabelable {"id":"I_1","value":"X_1"}',
    'addAssigneesToAssignable {"id":"I_1","value":"X_1"}',
    'removeAssigneesFromAssignable {"id":"I_1","value":"X_1"}',
    'addBlockedBy {"id":"I_1","value":"I_2"}',
    'removeBlockedBy {"id":"I_1","value":"I_2"}',
    'addProjectV2ItemById {"id":"I_1","value":"PVT_2"}',
    'deleteProjectV2Item {"project":"PVT_1","item":"PVTI_1"}',
    // A new parent replaces the parent that the Issue has, and no parent removes the Issue from its parent.
    'addSubIssue {"id":"I_1","value":"I_4"}',
    'removeSubIssue {"id":"I_1","value":"I_3"}',
  ]);
});

/**
 * The items of the GitHub Issue GClunies/lander#98 in its Projects, as GitHub gave them on 2026-12-17, with an item in a closed Project that
 * the test adds, and the issue statuses of its repository.
 */
const lander98 = {
  data: {
    node: {
      repository: { planningStatuses: { nodes: planningStatuses } },
      projectItems: {
        nodes: [
          {
            id: "PVTI_lAHOAbpLvs4BvSHmzhQ43Dk",
            project: {
              id: "PVT_kwHOAbpLvs4BvSHm",
              title: "Lander",
              closed: false,
              field: {
                id: "PVTSSF_lAHOAbpLvs4BvSHmzhtS7Bs",
                options: [
                  { id: "f75ad846", name: "Todo" },
                  { id: "47fc9ee4", name: "In Progress" },
                  { id: "98236657", name: "Done" },
                ],
              },
            },
            fieldValueByName: { optionId: "98236657", name: "Done" },
          },
          { id: "PVTI_old", project: { id: "PVT_old", title: "Old plan", closed: true, field: { id: "PVTSSF_old", options: [{ id: "o1", name: "Done" }] } }, fieldValueByName: null },
        ],
      },
    },
  },
};

/** The items of #98 with one more item in a Project that has no field Status, for which GitHub gives null and a NOT_FOUND error. */
const lander98WithNoStatus = {
  data: { node: { ...lander98.data.node, projectItems: { nodes: [...lander98.data.node.projectItems.nodes, { id: "PVTI_plain", project: { id: "PVT_plain", title: "Plain", closed: false, field: null }, fieldValueByName: null }] } } },
  errors: [{ type: "NOT_FOUND", path: ["node", "projectItems", "nodes", 2, "project", "field"], message: "Could not resolve to a Unions::ProjectV2FieldConfiguration with the name Status." }],
};

test("the places of the status of a GitHub Issue are the Issue itself, with each issue status that GitHub lets Lander set, and its items in open Projects with a field Status, and a status goes to its place", async () => {
  const mutations: string[] = [];
  const { github, requests } = fakeGitHub((request, query) => {
    if (request === 'POST /graphql {"id":"I_98"}') return lander98WithNoStatus;
    if (query.startsWith("mutation")) {
      mutations.push(operation(query));
      return { data: { [operation(query)]: { clientMutationId: null } } };
    }
    return undefined;
  });
  const places = await connectWriters(github, noLinear).github.statuses(trackerIssue("github", { source_id: "I_98", key: "#98", ...inStatus("github", "Done") }));
  expect(places).toMatchObject([
    {
      project: null,
      name: "the GitHub repository acme/data",
      option: { id: "IS_kgAF", name: "Done" },
      options: ["Draft", "Backlog", "Todo", "In progress", "In review", "Done", "Not planned"].map((name) => ({ name })),
      closing: { ids: [], first: null },
    },
    {
      project: { id: "PVT_kwHOAbpLvs4BvSHm", name: "Lander" },
      name: 'the GitHub Project "Lander"',
      option: { id: "98236657", name: "Done" },
      options: [
        { id: "f75ad846", name: "Todo" },
        { id: "47fc9ee4", name: "In Progress" },
        { id: "98236657", name: "Done" },
      ],
    },
  ]);
  await places[0]?.set({ id: "IS_kgAD", name: "Todo" });
  expect(mutations).toEqual(["setIssueStatus"]);
  expect(requests.at(-1)?.request).toBe('POST /graphql {"id":"I_98","value":"IS_kgAD"}');
  await places[1]?.set({ id: "47fc9ee4", name: "In Progress" });
  expect(requests.at(-1)?.request).toBe('POST /graphql {"project":"PVT_kwHOAbpLvs4BvSHm","item":"PVTI_lAHOAbpLvs4BvSHmzhQ43Dk","field":"PVTSSF_lAHOAbpLvs4BvSHmzhtS7Bs","option":"47fc9ee4"}');
});

test("a GitHub create goes out with the ID of its repository, and the Issues that it may have made are the newer Issues of the signed-in user with its exact title and body, the closest after the send first", async () => {
  const sentAt = Date.parse("2026-12-17T10:00:00Z");
  const node = (id: string, createdAt: string, title = "Audit", body = "Each row.") => ({ id, createdAt, title, body });
  const { github, requests } = fakeGitHub((request, query) => {
    if (query.includes("viewer")) return { data: { viewer: { login: "mona" } } };
    // The Issues come newest first, and the read ends at the page that reaches an Issue from before the margin of 10 minutes.
    if (request === 'POST /graphql {"owner":"acme","name":"data","login":"mona","after":null}') {
      const nodes = [node("I_7", "2026-12-17T10:30:00Z", "Other"), node("I_6", "2026-12-17T10:20:00Z"), node("I_5", "2026-12-17T10:00:02Z")];
      return { data: { repository: { issues: { pageInfo: { hasNextPage: true, endCursor: "C1" }, nodes } } } };
    }
    if (request === 'POST /graphql {"owner":"acme","name":"data","login":"mona","after":"C1"}') {
      const nodes = [node("I_4", "2026-12-17T09:55:00Z", "Audit", "Other."), node("I_3", "2026-12-17T09:51:00Z"), node("I_2", "2026-12-17T09:49:00Z")];
      return { data: { repository: { issues: { pageInfo: { hasNextPage: true, endCursor: "C2" }, nodes } } } };
    }
    if (request === 'POST /graphql {"owner":"acme","name":"data"}') return { data: { repository: { id: "R_1" } } };
    if (query.startsWith("mutation")) return { data: { createIssue: { issue: { id: "I_6" } } } };
    return undefined;
  });
  const { made, create } = connectWriters(github, noLinear).github;
  const value = { id: null, title: "Audit", body: "Each row.", labels: [{ id: "L_1", name: "docs" }], assignees: [], milestone: null, projects: [{ id: "PVT_1", name: "Billing" }], status: null, priority: null, due_date: null };
  expect(await made("acme/data", value, null)).toEqual([]);
  expect(requests).toEqual([]);
  // The clocks of this Mac and of GitHub differ, so an Issue up to 10 minutes older than the send time can be the Issue of the create.
  expect(await made("acme/data", value, sentAt)).toEqual(["I_5", "I_6", "I_3"]);
  expect(requests.some(({ request }) => request.includes('"after":"C2"'))).toBe(false);
  // A create whose ID telemetry recorded is the Issue with that ID, with no read.
  const reads = requests.length;
  expect(await made("acme/data", { ...value, id: "I_5" }, sentAt)).toEqual(["I_5"]);
  expect(requests).toHaveLength(reads);
  expect(await create("acme/data", value)).toBe("I_6");
  expect(requests.at(-1)?.request).toBe('POST /graphql {"repository":"R_1","title":"Audit","body":"Each row.","assignees":[],"labels":["L_1"],"milestone":null,"projects":["PVT_1"]}');
});

const linear = fakeLinear((request, query) => {
  if (query.includes("states(first: 100)") && query.includes("issue(id")) {
    const states = [{ id: "todo", name: "Todo", type: "unstarted", position: 0 }, { id: "released", name: "Released", type: "completed", position: 2 }, { id: "done", name: "Done", type: "completed", position: 1 }];
    return { data: { issue: { state: { id: "todo", name: "Todo" }, team: { key: "DATA", states: { nodes: states } } } } };
  }
  if (query.includes("inverseRelations")) return { data: { issue: { inverseRelations: { nodes: [{ id: "rel-1", type: "blocks", issue: { id: "lin-8" } }, { id: "rel-2", type: "related", issue: { id: "lin-8" } }] } } } };
  if (query.includes("teams(")) return { data: { teams: { nodes: [{ id: "team-1", states: { nodes: [{ id: "todo", name: "Todo" }] } }] } } };
  if (query.includes("includeArchived")) return { data: { issues: { nodes: request.includes("made") ? [{ id: "made" }] : [] } } };
  const name = /\) \{ (\w+)\(/.exec(query)?.[1];
  return name === undefined ? undefined : { data: { [name]: { success: !request.includes("refused") } } };
});
afterAll(() => linear.stop());

test("each change of a Linear Issue goes out as its mutation, and a removed blocker deletes its relation", async () => {
  linear.requests.length = 0;
  const writer = connectWriters(fakeGitHub(() => undefined).github, linear.linear).linear;
  const issue = trackerIssue("linear", { source_id: "lin-7", key: "DATA-7" });
  const changes: FieldChange[] = [
    { field: "priority", kind: "set", value: 2 },
    { field: "estimate", kind: "set", value: { id: "3", name: "M" } },
    { field: "estimate", kind: "set", value: null },
    { field: "due_date", kind: "set", value: "2026-12-31" },
    { field: "due_date", kind: "set", value: null },
    { field: "milestone", kind: "set", value: { id: "lm1", name: "Beta" } },
    { field: "projects", kind: "set", value: { id: "lp1", name: "Import" } },
    { field: "assignees", kind: "set", value: null },
    { field: "labels", kind: "add", value: { id: "ll1", name: "Bug" } },
    { field: "labels", kind: "remove", value: { id: "ll1", name: "Bug" } },
    { field: "blockers", kind: "add", value: { id: "lin-8", key: "DATA-8" } },
    { field: "blockers", kind: "remove", value: { id: "lin-8", key: "DATA-8" } },
    { field: "parent", kind: "set", value: { id: "lin-1", key: "DATA-1" } },
    { field: "parent", kind: "set", value: null },
  ];
  for (const change of changes) await writer.send(issue, change);
  expect(linear.requests).toEqual([
    'POST /graphql {"id":"lin-7","value":2}',
    'POST /graphql {"id":"lin-7","value":3}',
    'POST /graphql {"id":"lin-7","value":null}',
    'POST /graphql {"id":"lin-7","value":"2026-12-31"}',
    'POST /graphql {"id":"lin-7","value":null}',
    'POST /graphql {"id":"lin-7","value":"lm1"}',
    'POST /graphql {"id":"lin-7","value":"lp1"}',
    'POST /graphql {"id":"lin-7","value":null}',
    'POST /graphql {"id":"lin-7","value":["ll1"]}',
    'POST /graphql {"id":"lin-7","value":["ll1"]}',
    'POST /graphql {"id":"lin-7","value":"lin-8"}',
    'POST /graphql {"id":"lin-7"}',
    'POST /graphql {"relation":"rel-1"}',
    'POST /graphql {"id":"lin-7","value":"lin-1"}',
    'POST /graphql {"id":"lin-7","value":null}',
  ]);
  await expect(writer.send(trackerIssue("linear", { source_id: "refused", key: "DATA-9" }), { field: "priority", kind: "set", value: 1 })).rejects.toThrow(new WriteRefused("Linear did not take the change."));
});

test("the place of the status of a Linear Issue is its team, whose close is its first done state, a create goes out with the ID of the write, and an Issue with that ID is the Issue of the create", async () => {
  linear.requests.length = 0;
  const writer = connectWriters(fakeGitHub(() => undefined).github, linear.linear).linear;
  const [team] = await writer.statuses(trackerIssue("linear", { source_id: "lin-7", key: "DATA-7" }));
  expect(team).toMatchObject({ project: null, name: "the Linear team DATA", option: { id: "todo", name: "Todo" }, closing: { ids: ["released", "done"], first: { id: "done", name: "Done" } } });
  expect(team?.options.map(({ name }) => name)).toEqual(["Todo", "Released", "Done"]);
  const value = { id: "made", title: "Audit", body: "", labels: [], assignees: [], milestone: null, projects: [], status: "Todo", priority: 2, due_date: null };
  expect(await writer.made("DATA", value, null)).toEqual(["made"]);
  expect(await writer.made("DATA", { ...value, id: "new" }, null)).toEqual([]);
  expect(await writer.create("DATA", { ...value, id: "new" })).toBe("new");
  await expect(writer.create("DATA", { ...value, id: "new", status: "Merged" })).rejects.toThrow(new WriteRefused('The Linear team DATA has no status "Merged".'));
  expect(linear.requests.slice(1)).toEqual([
    'POST /graphql {"id":"made"}',
    'POST /graphql {"id":"new"}',
    'POST /graphql {"key":"DATA"}',
    'POST /graphql {"id":"new","team":"team-1","title":"Audit","description":"","state":"todo","priority":2,"labels":[]}',
    'POST /graphql {"key":"DATA"}',
  ]);
});
