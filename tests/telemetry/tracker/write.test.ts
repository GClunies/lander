import { afterAll, expect, test } from "bun:test";
import { GitHubError } from "../../../src/telemetry/github.ts";
import { connectWriters, MissingStatus, type Writers, writeTrackers } from "../../../src/telemetry/tracker/write.ts";
import { fakeGitHub } from "../fake-github.ts";
import { scene } from "../scene.ts";
import { fakeLinear, noLinear } from "./fake-linear.ts";

/**
 * The Repo data of the scene, with dev as its one rung, and the payloads of the GitHub Issue #14 and the Linear Issue DATA-7. Each one
 * merged as its commit, and passed QA on dev, so it landed. The payloads of #15 and DATA-8 merged, and their commits are live on dev.
 */
async function writing(status = "") {
  const { db, control } = await scene("", `[[rungs]]\nname = "dev"\nlive = [{ kind = "branch", branch = "develop" }]\npromote = { kind = "none" }\nstatus = "${status}"\n`);
  db.exec(`
    INSERT INTO rung (id, repo_id, name) VALUES (1, 1, 'dev');
    INSERT INTO mission (id, repo_id, harness) VALUES (1, 1, 'fake');
    DELETE FROM issue;
    INSERT INTO issue (id, repo_id, tracker, source_id, key, title, body, url, state) VALUES
      (1, 1, 'github', 'i14', '#14', 'Export', '', 'https://github.com/acme/data/issues/14', 'open'),
      (2, 1, 'linear', 'lin-7', 'DATA-7', 'Import', '', 'https://linear.app/acme/issue/DATA-7', 'open'),
      (3, 1, 'github', 'i15', '#15', 'Report', '', 'https://github.com/acme/data/issues/15', 'closed'),
      (4, 1, 'linear', 'lin-8', 'DATA-8', 'Sync', '', 'https://linear.app/acme/issue/DATA-8', 'open');
    INSERT INTO payload (id, mission_id, issue_id) VALUES (1, 1, 1), (2, 1, 2), (3, 1, 3), (4, 1, 4);
    INSERT INTO pull_request (id, github_repo, number, role, payload_id, opened_at, head_sha, head_committed_at, state, merge_sha) VALUES
      (1, 'acme/data', 12, 'change', 1, 0, 'h1', 0, 'merged', 'm1'),
      (2, 'acme/data', 13, 'change', 2, 0, 'h2', 0, 'merged', 'm2'),
      (3, 'acme/data', 16, 'change', 3, 0, 'h3', 0, 'merged', 'm3'),
      (4, 'acme/data', 17, 'change', 4, 0, 'h4', 0, 'merged', 'm4');
    INSERT INTO deployment (rung_id, commit_sha) VALUES (1, 'm1'), (1, 'm2'), (1, 'm3'), (1, 'm4');
    INSERT INTO qa_run (payload_id, rung_id, commit_sha, result, reported_at) VALUES (1, 1, 'm1', 'pass', 0), (2, 1, 'm2', 'pass', 0);
  `);
  const writes: string[] = [];
  const warnings: string[] = [];
  const writer = (tracker: string) => ({
    close: async (id: string) => void writes.push(`${tracker} close ${id}`),
    setStatus: async (id: string, name: string) => {
      writes.push(`${tracker} status ${id} ${name}`);
      return true;
    },
  });
  const writers: Writers = { github: writer("github"), linear: writer("linear") };
  const write = () => writeTrackers(db, writers, control.config, (message) => warnings.push(message), () => 5);
  const facts = () => db.query<{ source_id: string; fact: string }, []>("SELECT source_id, fact FROM signal ORDER BY id").all();
  return { db, writers, writes, warnings, write, facts };
}

test("Lander closes each landed Issue that its Tracker did not close one time, and an Issue that the user opens again stays open", async () => {
  const { writers, writes, warnings, write, facts } = await writing();
  let fails = true;
  const close = writers.github.close;
  writers.github.close = async (id) => {
    if (fails) throw new GitHubError("POST /graphql", "GitHub answered 502.");
    await close(id);
  };
  await write();
  expect(writes).toEqual(["linear close lin-7"]);
  expect(warnings).toEqual(["Lander could not close #14, so the next poll tries again. POST /graphql: GitHub answered 502."]);
  fails = false;
  await write();
  expect(writes).toEqual(["linear close lin-7", "github close i14"]);
  expect(facts()).toEqual([
    { source_id: "closed:linear:lin-7", fact: "Lander closed DATA-7, because it landed" },
    { source_id: "closed:github:i14", fact: "Lander closed #14, because it landed" },
  ]);
  // The poll of the Issues saw nothing yet, so the rows are still open. The signals keep each close to one time.
  await write();
  expect(writes).toEqual(["linear close lin-7", "github close i14"]);
});

test("Lander closes no Issue that its Tracker closed, and no Issue whose payload is not landed", async () => {
  const { db, writes, write, facts } = await writing();
  db.run("UPDATE issue SET state = 'closed' WHERE key = '#14'");
  db.run("DELETE FROM qa_run WHERE payload_id = 2");
  await write();
  expect(writes).toEqual([]);
  expect(facts()).toEqual([]);
});

test("Lander sets the status of the rung one time on each Issue whose merge commit is live there, also on a closed Issue, so a status that a person sets later stays", async () => {
  const { db, writers, writes, warnings, write, facts } = await writing("In QA (dev)");
  db.run("DELETE FROM qa_run");
  const { setStatus } = writers.linear;
  writers.linear.setStatus = () => Promise.reject(new MissingStatus('The Linear team DATA has no status "In QA (dev)".'));
  // #15 is in no GitHub Project, so it has no place for a status.
  const setOnGitHub = writers.github.setStatus;
  writers.github.setStatus = async (id, name) => id !== "i15" && setOnGitHub(id, name);
  await write();
  expect(writes).toEqual(["github status i14 In QA (dev)"]);
  expect(warnings).toEqual([
    'Lander could not set the status "In QA (dev)" on DATA-7, so the next poll tries again. The Linear team DATA has no status "In QA (dev)".',
    'Lander could not set the status "In QA (dev)" on DATA-8, so the next poll tries again. The Linear team DATA has no status "In QA (dev)".',
  ]);
  writers.linear.setStatus = setStatus;
  await write();
  await write();
  expect(writes).toEqual(["github status i14 In QA (dev)", "linear status lin-7 In QA (dev)", "linear status lin-8 In QA (dev)"]);
  expect(facts()).toEqual([
    { source_id: "status:github:i14:1:m1", fact: 'Lander set the status "In QA (dev)" on #14, because its merge commit is live on dev' },
    { source_id: "status:github:i15:1:m3", fact: "Lander set no status on #15, because it is in no open Project" },
    { source_id: "status:linear:lin-7:1:m2", fact: 'Lander set the status "In QA (dev)" on DATA-7, because its merge commit is live on dev' },
    { source_id: "status:linear:lin-8:1:m4", fact: 'Lander set the status "In QA (dev)" on DATA-8, because its merge commit is live on dev' },
  ]);
});

test("when a payload lands, Lander sets the status Done one time on each GitHub Issue that got the status of a rung, also on a closed Issue, and on no Linear Issue", async () => {
  const { db, writes, write, facts } = await writing("In QA (dev)");
  db.run("DELETE FROM qa_run");
  await write();
  db.run("INSERT INTO qa_run (payload_id, rung_id, commit_sha, result, reported_at) VALUES (1, 1, 'm1', 'pass', 0), (2, 1, 'm2', 'pass', 0), (3, 1, 'm3', 'pass', 0), (4, 1, 'm4', 'pass', 0)");
  await write();
  await write();
  expect(writes.slice(4)).toEqual(["github close i14", "github status i14 Done", "linear close lin-7", "github status i15 Done", "linear close lin-8"]);
  expect(facts().slice(4)).toEqual([
    { source_id: "closed:github:i14", fact: "Lander closed #14, because it landed" },
    { source_id: "landed_status:github:i14", fact: 'Lander set the status "Done" on #14, because it landed' },
    { source_id: "closed:linear:lin-7", fact: "Lander closed DATA-7, because it landed" },
    { source_id: "landed_status:github:i15", fact: 'Lander set the status "Done" on #15, because it landed' },
    { source_id: "closed:linear:lin-8", fact: "Lander closed DATA-8, because it landed" },
  ]);
});

/** The item of the GitHub Issue GClunies/lander#98 in its Project, as GitHub gave it on 2026-12-12. */
const lander98 = {
  data: {
    node: {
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
          },
        ],
      },
    },
  },
};

test("a GitHub Issue closes as completed with one GraphQL request", async () => {
  const { github, requests } = fakeGitHub((request) => (request === 'POST /graphql {"id":"i14"}' ? { data: { closeIssue: { issue: { state: "CLOSED" } } } } : undefined));
  await connectWriters(github, noLinear).github.close("i14");
  expect(requests.map(({ request, status }) => ({ request, status }))).toEqual([{ request: 'POST /graphql {"id":"i14"}', status: 200 }]);
});

/** An Issue in the Project of #98 and in two Projects that the test adds: an open one and a closed one. */
const inThreeProjects = structuredClone(lander98);
inThreeProjects.data.node.projectItems.nodes.push(
  { id: "PVTI_roadmap", project: { id: "PVT_roadmap", title: "Roadmap", closed: false, field: { id: "PVTSSF_roadmap", options: [{ id: "r1", name: "Planned" }, { id: "r2", name: "In Progress" }] } } },
  { id: "PVTI_old", project: { id: "PVT_old", title: "Old plan", closed: true, field: { id: "PVTSSF_old", options: [{ id: "o1", name: "In Progress" }, { id: "o2", name: "Done" }] } } },
);

test("a GitHub Issue gets the option of the Status field with the exact name in each open Project of the Issue that has it, and an Issue in no open Project gets none", async () => {
  const set = (project: string, item: string, field: string, option: string) => `POST /graphql ${JSON.stringify({ project, item, field, option })}`;
  const lander = (option: string) => set("PVT_kwHOAbpLvs4BvSHm", "PVTI_lAHOAbpLvs4BvSHmzhQ43Dk", "PVTSSF_lAHOAbpLvs4BvSHmzhtS7Bs", option);
  const roadmap = (option: string) => set("PVT_roadmap", "PVTI_roadmap", "PVTSSF_roadmap", option);
  const sets = [lander("47fc9ee4"), roadmap("r1"), roadmap("r2")];
  const { github, requests } = fakeGitHub((request) => {
    if (request === 'POST /graphql {"id":"I_98"}') return lander98;
    if (request === 'POST /graphql {"id":"I_2"}') return inThreeProjects;
    if (request === 'POST /graphql {"id":"I_1"}') return { data: { node: { projectItems: { nodes: [inThreeProjects.data.node.projectItems.nodes[2]] } } } };
    if (sets.includes(request)) return { data: { updateProjectV2ItemFieldValue: { projectV2Item: { id: "PVTI" } } } };
    return undefined;
  });
  const { setStatus } = connectWriters(github, noLinear).github;
  expect(await setStatus("I_98", "In Progress")).toBe(true);
  expect(await setStatus("I_2", "In Progress")).toBe(true);
  expect(await setStatus("I_2", "Planned")).toBe(true);
  expect(await setStatus("I_1", "In Progress")).toBe(false);
  await expect(setStatus("I_2", "in progress")).rejects.toThrow(new MissingStatus('No open GitHub Project of the Issue has the status "in progress": "Lander", "Roadmap".'));
  expect(requests.map(({ request }) => request)).toEqual([
    'POST /graphql {"id":"I_98"}',
    lander("47fc9ee4"),
    'POST /graphql {"id":"I_2"}',
    lander("47fc9ee4"),
    roadmap("r2"),
    'POST /graphql {"id":"I_2"}',
    roadmap("r1"),
    'POST /graphql {"id":"I_1"}',
    'POST /graphql {"id":"I_2"}',
  ]);
});

const linear = fakeLinear((request) => {
  if (request === 'POST /graphql {"id":"lin-7"}') return { data: { issue: { team: { states: { nodes: [{ id: "released", position: 2 }, { id: "done", position: 1 }] } } } } };
  if (request === 'POST /graphql {"id":"lin-7","name":"In QA"}') return { data: { issue: { team: { key: "DATA", states: { nodes: [{ id: "qa" }] } } } } };
  if (request === 'POST /graphql {"id":"lin-7","name":"Merged"}') return { data: { issue: { team: { key: "DATA", states: { nodes: [] } } } } };
  if (request === 'POST /graphql {"id":"lin-7","state":"done"}' || request === 'POST /graphql {"id":"lin-7","state":"qa"}') return { data: { issueUpdate: { success: true } } };
  return undefined;
});
afterAll(() => linear.stop());

test("a Linear Issue moves to the first done state of its team", async () => {
  linear.requests.length = 0;
  await connectWriters(fakeGitHub(() => undefined).github, linear.linear).linear.close("lin-7");
  expect(linear.requests).toEqual(['POST /graphql {"id":"lin-7"}', 'POST /graphql {"id":"lin-7","state":"done"}']);
});

test("a Linear Issue moves to the workflow state of its team with the name of the status", async () => {
  linear.requests.length = 0;
  const { setStatus } = connectWriters(fakeGitHub(() => undefined).github, linear.linear).linear;
  expect(await setStatus("lin-7", "In QA")).toBe(true);
  await expect(setStatus("lin-7", "Merged")).rejects.toThrow(new MissingStatus('The Linear team DATA has no status "Merged".'));
  expect(linear.requests).toEqual(['POST /graphql {"id":"lin-7","name":"In QA"}', 'POST /graphql {"id":"lin-7","state":"qa"}', 'POST /graphql {"id":"lin-7","name":"Merged"}']);
});
