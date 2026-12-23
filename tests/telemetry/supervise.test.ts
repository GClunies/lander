import { expect, test } from "bun:test";
import { recordSignal } from "../../src/core/signal.ts";
import type { HarnessAdapter } from "../../src/harness/contract.ts";
import { fakeHarness } from "../harness/fake.ts";
import { readAgents } from "../../src/core/agent.ts";
import type { Control } from "../../src/telemetry/agent.ts";
import type { Notification } from "../../src/telemetry/notify.ts";
import { superviseAgents } from "../../src/telemetry/supervise.ts";
import { scene, startAgent, withSession } from "./scene.ts";

async function until(done: () => boolean): Promise<void> {
  for (const deadline = Date.now() + 5_000; !done(); await Bun.sleep(5)) {
    if (Date.now() > deadline) throw new Error("The condition did not hold in 5 seconds.");
  }
}

/** A scene with an agent for #14 that started at the time 1000, its PR 12 with a running check, and telemetry that supervises it. */
async function supervised(change: (control: Control) => Control = (control) => control, toml = "") {
  const world = await scene(toml);
  const { id, agent } = await startAgent(world.control, { kind: "issue", reference: "#14" });
  world.db.run(
    "INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state) VALUES (1, 'acme/data', 12, 'change', (SELECT id FROM work WHERE agent_id = ?), 1500, 'h1', 1500, 'open')",
    [id],
  );
  world.db.run("INSERT INTO check_run (pull_request_id, commit_sha, name, state) VALUES (1, 'h1', 'test', 'running')");
  const warnings: string[] = [];
  const notifications: Notification[] = [];
  const notify = async (notification: Notification) => {
    notifications.push(notification);
  };
  const telemetry = superviseAgents(change(world.control), (message) => warnings.push(message), notify, true);
  const signal = (source: string, observed_at: number, of: { pull_request_id: number } | { issue_id: number }, fact: string) =>
    recordSignal(world.db, {
      source_id: source,
      observed_at,
      pull_request_id: "pull_request_id" in of ? of.pull_request_id : null,
      issue_id: "issue_id" in of ? of.issue_id : null,
      fact,
      url: `https://github.com/acme/data/${source}`,
    });
  const facts = () => world.fake.prompts(agent.session).slice(1);
  const delivered = () => world.db.query<{ signal_id: number; agent_id: number; finished: number }, []>("SELECT signal_id, agent_id, finished FROM delivery ORDER BY signal_id").all();
  /** Whether the agent has `count` delivery rows, and each one is finished. */
  const finished = (count: number) => delivered().length === count && delivered().every((row) => row.finished === 1);
  const block = () => world.db.query<{ block: string }, [number]>("SELECT block FROM agent WHERE id = ?").get(id)?.block;
  const current = () => {
    const row = readAgents(world.db, world.control.config).find((agent) => agent.id === id);
    if (row === undefined) throw new Error(`Agent ${id} does not run.`);
    return withSession(row);
  };
  // The fake ends the turn of the first prompt on the next tick, and the watch reads the status.
  telemetry.reconcile();
  await Bun.sleep(20);
  return { ...world, id, agent, telemetry, warnings, notifications, signal, facts, delivered, finished, block, current };
}

test("telemetry delivers each new signal of the Issue one time, as a line with the ID of the signal, the fact, and a link, finishes its delivery row, and starts no agent for an open Issue with the label lander", async () => {
  const { db, telemetry, signal, facts, delivered, finished } = await supervised();
  db.run("INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state, labels) VALUES (2, 1, 'github', 'acme/data', 'i15', '#15', 'Board chat input', '', 'u', 'open', '[\"lander\"]')");
  signal("opened", 500, { issue_id: 1 }, "#14 opened");
  signal("check", 2000, { pull_request_id: 1 }, "check `test` failed on PR 12");
  signal("comment", 2100, { issue_id: 1 }, "alice commented on #14");
  signal("other", 2200, { issue_id: 2 }, "#15 opened");
  telemetry.reconcile();
  await until(() => finished(2));
  expect(facts()).toEqual([
    ["[signal 2] check `test` failed on PR 12: https://github.com/acme/data/check", "[signal 3] alice commented on #14: https://github.com/acme/data/comment"].join("\n"),
  ]);
  expect(delivered()).toEqual([
    { signal_id: 2, agent_id: 1, finished: 1 },
    { signal_id: 3, agent_id: 1, finished: 1 },
  ]);

  telemetry.reconcile();
  await Bun.sleep(50);
  expect(facts()).toHaveLength(1);
  signal("merged", 2300, { pull_request_id: 1 }, "PR 12 merged as abc1234");
  telemetry.reconcile();
  await until(() => facts().length === 2);
  expect(facts()[1]).toBe("[signal 5] PR 12 merged as abc1234: https://github.com/acme/data/merged");
  expect(db.query("SELECT id FROM agent").all()).toEqual([{ id: 1 }]);
  telemetry.stop();
});

test("telemetry delivers a signal that comes while the turn of the fact before it runs, in that turn and in order", async () => {
  const { fake, agent, telemetry, signal, facts, delivered, finished } = await supervised();
  // A long turn: the agent works until the harness reports another status.
  fake.report(agent, { kind: "working" });
  signal("check", 2000, { pull_request_id: 1 }, "check `test` failed on PR 12");
  telemetry.reconcile();
  await until(() => facts().length === 1);
  signal("comment", 2100, { issue_id: 1 }, "alice commented on #14");
  telemetry.reconcile();
  await until(() => finished(2));
  expect(facts()).toEqual(["[signal 1] check `test` failed on PR 12: https://github.com/acme/data/check", "[signal 2] alice commented on #14: https://github.com/acme/data/comment"]);
  expect(delivered()).toEqual([
    { signal_id: 1, agent_id: 1, finished: 1 },
    { signal_id: 2, agent_id: 1, finished: 1 },
  ]);
  telemetry.stop();
});

test("telemetry holds the signals while the agent needs the user, and delivers them when the status permits it", async () => {
  const { fake, agent, telemetry, signal, facts, delivered, finished } = await supervised();
  fake.report(agent, { kind: "needs_user", reason: "permission" });
  await Bun.sleep(20);
  signal("check", 2000, { pull_request_id: 1 }, "check `test` failed on PR 12");
  telemetry.reconcile();
  await Bun.sleep(50);
  expect(facts()).toEqual([]);
  expect(delivered()).toEqual([]);

  fake.report(agent, { kind: "idle" });
  await until(() => finished(1));
  expect(facts()).toEqual(["[signal 1] check `test` failed on PR 12: https://github.com/acme/data/check"]);
  telemetry.stop();
});

/** The line of the signal of the check, and the same line with the mark of a fact that can be a repeat. */
const line = "[signal 1] check `test` failed on PR 12: https://github.com/acme/data/check";
const marked = `${line} (can be a repeat: telemetry stopped during its delivery)`;

/** A harness whose `deliver` fails one time, as when Flywheel refuses the prompt, and then delivers. */
function failOnce(control: Control): Control {
  let failures = 1;
  return {
    ...control,
    adapterFor: (harness) => {
      const adapter: HarnessAdapter = control.adapterFor(harness);
      return {
        ...adapter,
        deliver: async (agent, fact) => {
          if (failures-- > 0) throw new Error("Flywheel refused the prompt.");
          return adapter.deliver(agent, fact);
        },
      };
    },
  };
}

test("a delivery that fails leaves no delivery row, and the next try delivers the signal with no mark", async () => {
  const { telemetry, signal, facts, delivered, finished, warnings } = await supervised(failOnce);
  signal("check", 2000, { pull_request_id: 1 }, "check `test` failed on PR 12");
  telemetry.reconcile();
  await until(() => warnings.length === 1);
  expect(warnings).toEqual(["The delivery to agent 1 failed, and the next status of the agent tries again. Error: Flywheel refused the prompt."]);
  expect(delivered()).toEqual([]);
  telemetry.reconcile();
  await until(() => finished(1));
  expect(facts()).toEqual([line]);
  telemetry.stop();
});

test("a delivery of a fact that can be a repeat keeps its mark when the delivery fails", async () => {
  const { db, telemetry, signal, facts, delivered, finished, warnings } = await supervised(failOnce);
  signal("check", 2000, { pull_request_id: 1 }, "check `test` failed on PR 12");
  // The row that a stop of telemetry during the send leaves.
  db.run("INSERT INTO delivery (signal_id, agent_id, finished) VALUES (1, 1, 0)");
  telemetry.reconcile();
  await until(() => warnings.length === 1);
  expect(delivered()).toEqual([{ signal_id: 1, agent_id: 1, finished: 0 }]);
  telemetry.reconcile();
  await until(() => finished(1));
  expect(facts()).toEqual([marked]);
  telemetry.stop();
});

/**
 * A harness whose `deliver` never returns, as when the telemetry process ends during the send. With `takes`, the harness has the fact
 * first, as when the process ends after the send and before the finish.
 */
const neverReturns = (takes: boolean) => (control: Control): Control => ({
  ...control,
  adapterFor: (harness) => {
    const adapter: HarnessAdapter = control.adapterFor(harness);
    return {
      ...adapter,
      deliver: async (agent, fact) => {
        if (takes) await adapter.deliver(agent, fact);
        await new Promise<void>(() => undefined);
      },
    };
  },
});

const unchanged = (control: Control) => control;
const started = [{ signal_id: 1, agent_id: 1, finished: 0 }];
const finishedRow = [{ signal_id: 1, agent_id: 1, finished: 1 }];
/** Each point where a stop can end a delivery: the rows that it leaves, the lines before the stop, and the lines after the next process. */
const stops = [
  { point: "before the first row", outcome: "sends the fact with no mark", harness: unchanged, sends: false, rows: [], before: [], after: [line] },
  { point: "during the send", outcome: "sends the fact with the mark", harness: neverReturns(false), sends: true, rows: started, before: [], after: [marked] },
  { point: "after the send and before the finish", outcome: "sends the fact again with the mark", harness: neverReturns(true), sends: true, rows: started, before: [line], after: [line, marked] },
  { point: "after the finish", outcome: "does not send the fact again", harness: unchanged, sends: true, rows: finishedRow, before: [line], after: [line] },
];

test.each(stops)("a stop of telemetry $point, and the next telemetry process $outcome", async ({ harness, sends, rows, before, after }) => {
  const { control, telemetry, signal, facts, delivered, finished } = await supervised(harness);
  signal("check", 2000, { pull_request_id: 1 }, "check `test` failed on PR 12");
  if (sends) telemetry.reconcile();
  await until(() => Bun.deepEquals(delivered(), rows));
  telemetry.stop();
  expect(facts()).toEqual(before);

  const next = superviseAgents(control, () => undefined, undefined, true);
  next.reconcile();
  await until(() => finished(1));
  await Bun.sleep(50);
  expect(facts()).toEqual(after);
  next.stop();
});

test("a stop delivers no new signal, and ends when the delivery that runs ends and finishes its delivery row, so it leaves no delivery in the middle", async () => {
  const taken = Promise.withResolvers<void>();
  const slow = (control: Control): Control => ({
    ...control,
    adapterFor: (harness) => {
      const adapter: HarnessAdapter = control.adapterFor(harness);
      return { ...adapter, deliver: (agent, fact) => taken.promise.then(() => adapter.deliver(agent, fact)) };
    },
  });
  const { telemetry, signal, facts, delivered } = await supervised(slow);
  signal("check", 2000, { pull_request_id: 1 }, "check `test` failed on PR 12");
  telemetry.reconcile();
  await Bun.sleep(20);
  const { pending, ended } = telemetry.stop();
  expect(pending).toEqual([{ kind: "delivery", agent: 1 }]);
  expect(delivered()).toEqual(started);
  let stopped = false;
  void ended.then(() => (stopped = true));
  signal("comment", 2100, { issue_id: 1 }, "alice commented on #14");
  telemetry.reconcile();
  await Bun.sleep(50);
  expect(stopped).toBe(false);

  taken.resolve();
  await ended;
  expect(facts()).toEqual([line]);
  expect(delivered()).toEqual(finishedRow);
});

test("after a stop, telemetry delivers no signal and resumes no lost agent, and the stop waits for nothing", async () => {
  const { fake, agent, telemetry, signal, facts, block } = await supervised();
  const { pending, ended } = telemetry.stop();
  expect(pending).toEqual([]);
  await ended;
  signal("check", 2000, { pull_request_id: 1 }, "check `test` failed on PR 12");
  fake.exit(agent);
  telemetry.reconcile();
  await Bun.sleep(50);
  expect(facts()).toEqual([]);
  expect(block()).toBe(agent.block);
});

test("a lost agent resumes one time by itself in a new tab, and gets the signals that it missed", async () => {
  const { fake, agent, telemetry, signal, facts, block, current } = await supervised();
  fake.exit(agent);
  signal("check", 2000, { pull_request_id: 1 }, "check `test` failed on PR 12");
  await until(() => block() !== agent.block);
  await until(() => facts().length === 1);
  expect(facts()).toEqual([line]);

  const resumed = current();
  expect(resumed.session).toBe(agent.session);
  fake.exit(resumed);
  await Bun.sleep(50);
  expect(block()).toBe(resumed.block);
  telemetry.stop();
});

test("a lost agent whose Repo left the config resumes in the Rex session with the name of the Repo", async () => {
  const { fake, agent, telemetry, warnings, block, resumes } = await supervised((control) => ({ ...control, config: { ...control.config, repos: [] } }));
  fake.exit(agent);
  await until(() => block() !== agent.block || warnings.length > 0);
  expect({ warnings, rexSessions: resumes.map(({ rexSession }) => rexSession) }).toEqual({ warnings: [], rexSessions: ["data"] });
  telemetry.stop();
});

test("with auto_resume = false, a lost agent stays lost", async () => {
  const { fake, agent, telemetry, block } = await supervised(undefined, "[agent]\nauto_resume = false\n");
  fake.exit(agent);
  await Bun.sleep(50);
  expect(block()).toBe(agent.block);
  telemetry.stop();
});

test("telemetry that found no rex watches no agent, so it resumes no lost agent and writes no warning for one", async () => {
  const world = await scene();
  world.db.exec(`
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES
      (15, 1, 'github', 'acme/data', 'i15', '#15', 'A second agent', '', 'https://github.com/acme/data/issues/15', 'open'),
      (16, 1, 'github', 'acme/data', 'i16', '#16', 'A third agent', '', 'https://github.com/acme/data/issues/16', 'open');
  `);
  for (const reference of ["#14", "#15", "#16"]) world.fake.exit((await startAgent(world.control, { kind: "issue", reference })).agent);
  const warnings: string[] = [];
  const telemetry = superviseAgents(world.control, (message) => warnings.push(message), undefined, false);
  telemetry.reconcile();
  await Bun.sleep(50);
  expect({ resumes: world.resumes, warnings }).toEqual({ resumes: [], warnings: [] });
  await telemetry.stop().ended;
});

test("a resume that fails leaves the agent lost, with a warning", async () => {
  // A harness that has no session of the agent: its status ends at once, and its resume fails.
  const other = fakeHarness();
  const { agent, telemetry, warnings, block } = await supervised((control) => ({ ...control, adapterFor: () => other }));
  await until(() => warnings.length === 1);
  expect(warnings).toEqual([`Lander could not resume agent 1, so the board shows lost contact. Error: The fake harness has no session ${agent.session}.`]);
  expect(block()).toBe(agent.block);
  telemetry.stop();
});

const quiet = '[notifications]\nquiet_time = "22:00-07:00"\n';
const at = (hour: number, minute: number) => (control: Control) => ({ ...control, now: () => new Date(2026, 11, 10, hour, minute).getTime() });

test("an agent that needs the user sends one notification for each stop, with the agent, the reason of the harness, and the way to its tab", async () => {
  const { fake, agent, telemetry, notifications } = await supervised(at(12, 0), quiet);
  fake.report(agent, { kind: "needs_user", reason: "permission" });
  fake.report(agent, { kind: "needs_user", reason: "question" });
  await Bun.sleep(30);
  expect(notifications).toEqual([
    {
      title: "Lander: agent 1 needs you",
      message: "#14 One agent for one Issue. The harness reports: permission. Press t on the board to go to its tab.",
    },
  ]);

  fake.report(agent, { kind: "working" });
  fake.report(agent, { kind: "needs_user", reason: "question" });
  await until(() => notifications.length === 2);
  expect(notifications[1]?.message).toStartWith("#14 One agent for one Issue. The harness reports: question.");
  telemetry.stop();
});

test("an agent that needs the user in the quiet time sends no notification", async () => {
  const { fake, agent, telemetry, notifications } = await supervised(at(23, 30), quiet);
  fake.report(agent, { kind: "needs_user", reason: "permission" });
  await Bun.sleep(50);
  expect(notifications).toEqual([]);
  telemetry.stop();
});
