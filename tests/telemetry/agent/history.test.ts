import { expect, spyOn, test } from "bun:test";
import { endAgent, forgetAgent } from "../../../src/core/agent.ts";
import type { Status } from "../../../src/harness/contract.ts";
import { superviseAgents } from "../../../src/telemetry/supervise.ts";
import { epochDays, metricsOf, row, scene, startAgent } from "../scene.ts";

async function until(done: () => boolean): Promise<void> {
  for (const deadline = Date.now() + 5_000; !done(); await Bun.sleep(5)) {
    if (Date.now() > deadline) throw new Error("The condition did not hold in 5 seconds.");
  }
}

/**
 * A scene with an agent for #14, its PR 12 with a running check, so its stage is `ci`, and a clock that moves one millisecond at each read.
 * `warnings` holds each warning of each telemetry that `supervise` starts.
 */
async function history() {
  const world = await scene();
  const { id, agent } = await startAgent(world.control, { kind: "issue", reference: "#14" });
  world.db.run(
    "INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state) VALUES (1, 'acme/data', 12, 'change', (SELECT id FROM work WHERE agent_id = ?), 1500, 'h1', 1500, 'open')",
    [id],
  );
  world.db.run("INSERT INTO check_run (pull_request_id, commit_sha, name, state) VALUES (1, 'h1', 'test', 'running')");
  let clock = 2_000;
  const control = { ...world.control, now: () => clock++ };
  const warnings: string[] = [];
  const supervise = (rexFound = true) => {
    const telemetry = superviseAgents(control, (message) => warnings.push(message), undefined, rexFound, () => undefined, async () => undefined);
    telemetry.reconcile();
    return telemetry;
  };
  type Row = { kind: string; reason: string | null; stage: string | null };
  const states = () => world.db.query<Row, []>("SELECT kind, reason, stage FROM agent_state ORDER BY id").all();
  /** Waits until the newest row of the history is the row, and gives its index. */
  const newest = async (row: Row) => {
    await until(() => Bun.deepEquals(states().at(-1), row));
    return states().length - 1;
  };
  const report = (status: Status, row: Row) => {
    world.fake.report(agent, status);
    return newest(row);
  };
  /** The cells of the stops by reason in the total row of the harness of the agent in `lander metrics`: question, permission, auth, stuck, and lost contact. */
  const stops = () => row(metricsOf(world, epochDays, clock).out, "Stepped in", "flywheel", "total").slice(2, 7);
  return { ...world, id, agent, warnings, supervise, states, newest, report, stops };
}

const waiting = { kind: "waiting", reason: null, stage: "ci" };
const turn = { kind: "turn", reason: null, stage: "ci" };
const permission = { kind: "needs_you", reason: "permission", stage: "ci" };
const question = { kind: "needs_you", reason: "question", stage: "ci" };
const unobserved = { kind: "unobserved", reason: null, stage: null };

test("telemetry writes one history row for each new state of an agent, with the stage of its line and only kinds, reasons, and stage names, a repeat writes none, and no row writes a line to the log", async () => {
  const { db, id, warnings, supervise, states, newest, report } = await history();
  // The log of telemetry holds the output and the warnings of its process.
  const output = (["log", "warn", "error"] as const).map((method) => spyOn(console, method));
  const telemetry = supervise();
  // The first prompt of the start can still run in a turn, so the history starts with the wait after it.
  const from = await newest(waiting);
  await report({ kind: "working" }, turn);
  await report({ kind: "needs_user", reason: "permission" }, permission);
  telemetry.reconcile();
  telemetry.reconcile();
  await report({ kind: "needs_user", reason: "permission" }, permission);
  await Bun.sleep(20);
  await report({ kind: "idle" }, waiting);
  expect(states().slice(from)).toEqual([waiting, turn, permission, waiting]);
  expect(db.query("SELECT DISTINCT agent_id FROM agent_state").all()).toEqual([{ agent_id: id }]);
  const times = db.query<{ at: number }, []>("SELECT at FROM agent_state ORDER BY id").all().map(({ at }) => at);
  expect(times).toEqual([...times].sort((a, b) => a - b));
  await telemetry.stop().ended;
  expect([warnings, ...output.map((spy) => spy.mock.calls)]).toEqual([[], [], [], []]);
  for (const spy of output) spy.mockRestore();
});

test("lander metrics counts two stops of an agent that needed the user two times with a restart of telemetry between them, and one stop that spans a clean restart", async () => {
  const { supervise, newest, report, stops } = await history();
  const first = supervise();
  await newest(waiting);
  await report({ kind: "needs_user", reason: "question" }, question);
  await report({ kind: "working" }, turn);
  await first.stop().ended;
  const second = supervise();
  await newest(turn);
  await report({ kind: "needs_user", reason: "permission" }, permission);
  expect(stops()).toEqual(["1", "1", "0", "0", "0"]);
  await second.stop().ended;
  const third = supervise();
  await newest(permission);
  await third.stop().ended;
  expect(stops()).toEqual(["1", "1", "0", "0", "0"]);
});

test("a stop that spans a clean restart of telemetry gives one needs-you row before the unobserved row and one after it, and a second stop after a turn gives a new needs-you row", async () => {
  const { supervise, states, newest, report } = await history();
  const first = supervise();
  const from = await newest(waiting);
  await report({ kind: "needs_user", reason: "question" }, question);
  await first.stop().ended;
  expect(states().slice(from)).toEqual([waiting, question, unobserved]);

  const second = supervise();
  await newest(question);
  await report({ kind: "working" }, turn);
  await report({ kind: "needs_user", reason: "question" }, question);
  await second.stop().ended;
  expect(states().slice(from)).toEqual([waiting, question, unobserved, question, turn, question, unobserved]);
});

test("a status from the watch of an agent that its failed start removed, or that ended, writes no history row before the next reconcile, and telemetry keeps running", async () => {
  const ended = await history();
  const first = ended.supervise();
  await ended.newest(waiting);
  await ended.report({ kind: "working" }, turn);
  // An end by hand in another process commits while the watch of this process still holds the row of the agent.
  expect(endAgent(ended.db, ended.id, ended.agent.block, true, 2_500)).toBe("ended");
  const rows = ended.states().length;
  ended.fake.report(ended.agent, { kind: "needs_user", reason: "question" });
  ended.fake.exit(ended.agent);
  await Bun.sleep(30);
  expect(ended.states()).toHaveLength(rows);
  expect(ended.stops()).toEqual(["0", "0", "0", "0", "0"]);
  await first.stop().ended;

  const forgotten = await history();
  const second = forgotten.supervise();
  await forgotten.newest(waiting);
  forgetAgent(forgotten.db, forgotten.id);
  forgotten.fake.report(forgotten.agent, { kind: "needs_user", reason: "permission" });
  forgotten.fake.exit(forgotten.agent);
  await Bun.sleep(30);
  expect(forgotten.states()).toEqual([]);
  await second.stop().ended;
  expect([ended.warnings, forgotten.warnings]).toEqual([[], []]);
});

test("a stop of telemetry that observed no agent after the stop before it writes no second unobserved row", async () => {
  const { supervise, states, newest } = await history();
  const first = supervise();
  const from = await newest(waiting);
  await first.stop().ended;
  // A telemetry process that found no rex observes no agent, so its stop changes nothing.
  const blind = supervise(false);
  await blind.stop().ended;
  expect(states().slice(from)).toEqual([waiting, unobserved]);
});
