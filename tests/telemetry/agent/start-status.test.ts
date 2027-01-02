import { expect, test } from "bun:test";
import { join } from "node:path";
import { readAgents, undeliveredSignals } from "../../../src/core/agent.ts";
import type { AbsolutePath, TrackerName } from "../../../src/core/config/user-file.ts";
import { dataFolder } from "../../../src/core/database.ts";
import { readIssueValues } from "../../../src/core/sync/values.ts";
import { addEdit } from "../../../src/core/sync/write.ts";
import { prepareAgent, resumeAgent, type Target } from "../../../src/telemetry/agent.ts";
import { prepareEnd } from "../../../src/telemetry/end.ts";
import { writeTrackers } from "../../../src/telemetry/tracker/write.ts";
import { scene, startAgent } from "../scene.ts";
import { signals } from "../tracker/issues/given.ts";
import { inStatus, syncWorld, trackerIssue } from "../tracker/model.ts";

const issue = (reference: string): Target => ({ kind: "issue", reference });
const project: Target = { kind: "project", reference: "Billing", repo: undefined };

/**
 * The scene with the Issues of the sync world, where a start sets In progress on GitHub and In Progress in the Linear team DATA. #14 is in
 * Todo and is the one Issue of the Project Billing, #15 has no status, and DATA-7 is in Todo.
 */
async function starting() {
  const { home, db, fake, control } = await scene();
  const world = syncWorld(db);
  db.run("UPDATE option SET start = 1 WHERE kind = 'status' AND parent IS NULL AND name IN ('In progress', 'In Progress')");
  const issueIn = (tracker: TrackerName, id: string) => {
    const found = world[tracker].world.get(id);
    if (found === undefined) throw new Error(`The world has no Issue ${id}.`);
    return found;
  };
  /** A person sets the status in the Tracker, and Lander does not read it yet. */
  const set = (tracker: TrackerName, id: string, name: string) => void Object.assign(issueIn(tracker, id), inStatus(tracker, name));
  /** A person sets the status in the Tracker, and a poll reads it. */
  const setAndRead = (tracker: TrackerName, id: string, name: string) => {
    set(tracker, id, name);
    world.read(tracker, id);
  };
  /** These open GitHub Issues block the GitHub Issue, and a poll reads the links. */
  const block = (id: string, blockers: string[]) => {
    issueIn("github", id).blockers = blockers;
    world.read("github", id);
  };
  const statusOf = (tracker: TrackerName, id: string) => issueIn(tracker, id).status?.name;
  setAndRead("github", "i14", "Todo");
  return { ...world, home, fake, control, issueIn, set, setAndRead, block, statusOf, write: () => writeTrackers(world.poll, world.writers, control.config) };
}

test("a start on a GitHub Issue in Todo sets In progress one time over several runs", async () => {
  const { control, sent, write, writes, statusOf } = await starting();
  const { id } = await startAgent(control, issue("#14"));
  await write();
  await write();
  await write();
  expect(sent).toEqual(["github #14 status In progress"]);
  expect(statusOf("github", "i14")).toBe("In progress");
  expect(writes()).toEqual([{ source_id: `start_status:github:i14:${id}`, outcome: "done", reason: null }]);
});

test("a start on a GitHub Issue with no status sets In progress", async () => {
  const { control, sent, write, statusOf } = await starting();
  await startAgent(control, issue("#15"));
  await write();
  expect(sent).toEqual(["github #15 status In progress"]);
  expect(statusOf("github", "i15")).toBe("In progress");
});

test("a start on an Issue in In review sets no status, also after a person moves the Issue to Todo", async () => {
  const { control, sent, write, writes, setAndRead, statusOf } = await starting();
  setAndRead("github", "i14", "In review");
  await startAgent(control, issue("#14"));
  await write();
  setAndRead("github", "i14", "Todo");
  await write();
  expect({ sent, writes: writes(), status: statusOf("github", "i14") }).toEqual({ sent: [], writes: [], status: "Todo" });
});

test("a start on a Linear Issue sets the status of the rule of its team, and a team with no rule gets no write", async () => {
  const { db, control, sent, write, writes, statusOf } = await starting();
  const { id } = await startAgent(control, issue("DATA-7"));
  await write();
  expect(sent).toEqual(["linear DATA-7 status In Progress"]);
  expect(statusOf("linear", "lin-7")).toBe("In Progress");
  db.run("UPDATE option SET start = 0 WHERE tracker = 'linear'");
  await startAgent(control, issue("DATA-8"));
  await write();
  expect(sent).toHaveLength(1);
  expect(writes()).toEqual([{ source_id: `start_status:linear:lin-7:${id}`, outcome: "done", reason: null }]);
  expect(statusOf("linear", "lin-8")).toBe("Todo");
});

test("a start sets the status only after the harness gives the session, and a start whose harness gives none sets no status", async () => {
  const { home, fake, control, sent, write, writes } = await starting();
  for (const name of ["14", "15"]) fake.distrust(join(dataFolder(home), "worktrees", "data", name) as AbsolutePath);
  const failing = await (await prepareAgent(control, issue("#15"))).start();
  const waiting = await (await prepareAgent(control, issue("#14"))).start();
  await write();
  fake.exit(failing.tab);
  expect(await failing.session.then(() => "a session", (error: Error) => error.message)).toContain("its harness gave no session");
  await write();
  expect({ sent, writes: writes() }).toEqual({ sent: [], writes: [] });
  fake.answer(waiting.tab);
  await waiting.session;
  await write();
  expect(sent).toEqual(["github #14 status In progress"]);
});

test("a resume sets no status after a person moved the Issue back to Todo", async () => {
  const { db, control, sent, write, setAndRead, statusOf } = await starting();
  await startAgent(control, issue("#14"));
  await write();
  setAndRead("github", "i14", "Todo");
  const [row] = readAgents(db, control.config);
  if (row === undefined) throw new Error("No agent runs.");
  await resumeAgent(control, row, "user");
  await write();
  expect(sent).toHaveLength(1);
  expect(statusOf("github", "i14")).toBe("Todo");
});

test("a status that a person sets after the write stays", async () => {
  const { control, sent, write, setAndRead, statusOf } = await starting();
  await startAgent(control, issue("#14"));
  await write();
  setAndRead("github", "i14", "Backlog");
  await write();
  expect(sent).toHaveLength(1);
  expect(statusOf("github", "i14")).toBe("Backlog");
});

test("a status that a person sets after the start and before the write stays: with no write when Lander read it, and with a skipped write when it did not", async () => {
  const { control, sent, write, writes, set, setAndRead, statusOf } = await starting();
  await startAgent(control, issue("#14"));
  setAndRead("github", "i14", "Backlog");
  await write();
  expect(writes()).toEqual([]);
  const { id } = await startAgent(control, issue("#15"));
  set("github", "i15", "Backlog");
  await write();
  expect(writes()).toEqual([
    { source_id: `start_status:github:i15:${id}`, outcome: "skipped", reason: 'The status of #15 in the GitHub repository acme/data changed to "Backlog" after Lander read it, so Lander kept it.' },
  ]);
  expect({ sent, statuses: [statusOf("github", "i14"), statusOf("github", "i15")] }).toEqual({ sent: [], statuses: ["Backlog", "Backlog"] });
});

test("a start on a Project sets the status of its ready Issue, and of its blocked Issue only after the last of its two blockers closes", async () => {
  const { control, github, sent, write, read, issueIn, setAndRead } = await starting();
  const { projects } = issueIn("github", "i14");
  github.world.set("i17", trackerIssue("github", { source_id: "i17", key: "#17" }));
  github.world.set("i16", trackerIssue("github", { source_id: "i16", key: "#16", projects, blockers: ["i15", "i17"] }));
  read("github", "i17");
  read("github", "i16");
  await startAgent(control, project);
  await write();
  expect(sent).toEqual(["github #14 status In progress"]);
  setAndRead("github", "i15", "Done");
  await write();
  expect(sent).toHaveLength(1);
  setAndRead("github", "i17", "Done");
  await write();
  await write();
  expect(sent).toEqual(["github #14 status In progress", "github #16 status In progress"]);
});

test("a status that the user sets in Lander after the start stays, also when it waits with the started status", async () => {
  const { db, poll, control, sent, write, idOf, statusOf } = await starting();
  await startAgent(control, issue("#14"));
  addEdit(db, readIssueValues(db, idOf("#14")), { field: "status", kind: "set", value: { project: null, name: "Backlog" } }, poll.now());
  await write();
  await write();
  expect(sent).toEqual(["github #14 status Backlog"]);
  expect(statusOf("github", "i14")).toBe("Backlog");
});

test("the started status gives no signal, and a later status change by a person gives one only to the board", async () => {
  const { db, control, write, setAndRead } = await starting();
  const { id } = await startAgent(control, issue("#14"));
  const before = signals(db);
  const pending = undeliveredSignals(db, id);
  await write();
  expect(signals(db)).toEqual(before);
  setAndRead("github", "i14", "Backlog");
  expect(signals(db)).toEqual([...before, "#14 changed"]);
  expect(undeliveredSignals(db, id)).toEqual(pending);
});

test("a blocked Issue of a Project keeps its status after its PR closes with no merge", async () => {
  const { db, control, sent, write, block } = await starting();
  block("i14", ["i15"]);
  const { id } = await startAgent(control, project);
  db.run(
    "INSERT INTO pull_request (github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state) VALUES ('acme/data', 12, 'change', (SELECT id FROM work WHERE agent_id = ?), 1500, 'h1', 1500, 'closed')",
    [id],
  );
  await write();
  expect(sent).toEqual([]);
  block("i14", []);
  await write();
  expect(sent).toEqual(["github #14 status In progress"]);
});

test("a start on a Project whose one Issue is blocked sets no status", async () => {
  const { control, sent, write, writes, block } = await starting();
  block("i14", ["i15"]);
  await startAgent(control, project);
  await write();
  expect({ sent, writes: writes() }).toEqual({ sent: [], writes: [] });
});

test("a start on an Issue with an open blocker sets its status, because the user said yes to the start", async () => {
  const { control, sent, write, block } = await starting();
  block("i14", ["i15"]);
  await startAgent(control, issue("#14"));
  await write();
  expect(sent).toEqual(["github #14 status In progress"]);
});

test("a second start on an Issue that is in Todo again after the end of its first agent sets the status again", async () => {
  const { control, sent, write, writes, setAndRead } = await starting();
  const first = await startAgent(control, issue("#14"));
  await write();
  await (await prepareEnd(control, first.id, control.closeTab)).end();
  setAndRead("github", "i14", "Todo");
  await write();
  expect(sent).toHaveLength(1);
  const second = await startAgent(control, issue("#14"));
  await write();
  expect(sent).toEqual(["github #14 status In progress", "github #14 status In progress"]);
  expect(writes().map(({ source_id }) => source_id)).toEqual([`start_status:github:i14:${first.id}`, `start_status:github:i14:${second.id}`]);
});
