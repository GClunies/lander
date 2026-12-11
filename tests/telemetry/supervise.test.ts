import { expect, test } from "bun:test";
import { recordSignal } from "../../src/core/signal.ts";
import type { HarnessAdapter } from "../../src/harness/contract.ts";
import { fakeHarness } from "../harness/fake.ts";
import { readMissions } from "../../src/core/mission.ts";
import type { Control } from "../../src/telemetry/mission.ts";
import type { Notification } from "../../src/telemetry/notify.ts";
import { superviseMissions } from "../../src/telemetry/supervise.ts";
import { scene, startMission, withSession } from "./scene.ts";

async function until(done: () => boolean): Promise<void> {
  for (const deadline = Date.now() + 5_000; !done(); await Bun.sleep(5)) {
    if (Date.now() > deadline) throw new Error("The condition did not hold in 5 seconds.");
  }
}

/** A scene with a mission for #14 that started at the time 1000, its PR 12 with a running check, and telemetry that supervises it. */
async function supervised(change: (control: Control) => Control = (control) => control, toml = "") {
  const world = await scene(toml);
  const { id, mission } = await startMission(world.control, { kind: "issue", reference: "#14" }, "manual");
  world.db.run(
    "INSERT INTO pull_request (id, github_repo, number, role, payload_id, opened_at, head_sha, head_committed_at, state) VALUES (1, 'acme/data', 12, 'change', (SELECT id FROM payload WHERE mission_id = ?), 1500, 'h1', 1500, 'open')",
    [id],
  );
  world.db.run("INSERT INTO check_run (pull_request_id, commit_sha, name, state) VALUES (1, 'h1', 'test', 'running')");
  const warnings: string[] = [];
  const notifications: Notification[] = [];
  const notify = async (notification: Notification) => {
    notifications.push(notification);
  };
  const telemetry = superviseMissions(change(world.control), (message) => warnings.push(message), notify);
  const signal = (source: string, observed_at: number, of: { pull_request_id: number } | { issue_id: number }, fact: string) =>
    recordSignal(world.db, {
      source_id: source,
      observed_at,
      pull_request_id: "pull_request_id" in of ? of.pull_request_id : null,
      issue_id: "issue_id" in of ? of.issue_id : null,
      fact,
      url: `https://github.com/acme/data/${source}`,
    });
  const facts = () => world.fake.prompts(mission.session).slice(1);
  const delivered = () => world.db.query("SELECT signal_id, mission_id FROM delivery ORDER BY signal_id").all();
  const block = () => world.db.query<{ block: string }, [number]>("SELECT block FROM mission WHERE id = ?").get(id)?.block;
  const current = () => {
    const row = readMissions(world.db, world.control.config).find((mission) => mission.id === id);
    if (row === undefined) throw new Error(`Mission ${id} does not run.`);
    return withSession(row);
  };
  // The fake ends the turn of the first prompt on the next tick, and the watch reads the status.
  telemetry.reconcile();
  await Bun.sleep(20);
  return { ...world, id, mission, telemetry, warnings, notifications, signal, facts, delivered, block, current };
}

test("telemetry delivers each new signal of the payload one time, as a fact with a link, and writes a delivery row", async () => {
  const { db, telemetry, signal, facts, delivered } = await supervised();
  db.run("INSERT INTO issue (id, repo_id, tracker, source_id, key, title, body, url, state) VALUES (2, 1, 'github', 'i15', '#15', 'Board chat input', '', 'u', 'open')");
  signal("opened", 500, { issue_id: 1 }, "#14 opened");
  signal("check", 2000, { pull_request_id: 1 }, "check `test` failed on PR 12");
  signal("comment", 2100, { issue_id: 1 }, "alice commented on #14");
  signal("other", 2200, { issue_id: 2 }, "#15 opened");
  telemetry.reconcile();
  await until(() => delivered().length === 2);
  expect(facts()).toEqual([
    ["check `test` failed on PR 12: https://github.com/acme/data/check", "alice commented on #14: https://github.com/acme/data/comment"].join("\n"),
  ]);
  expect(delivered()).toEqual([
    { signal_id: 2, mission_id: 1 },
    { signal_id: 3, mission_id: 1 },
  ]);

  telemetry.reconcile();
  await Bun.sleep(50);
  expect(facts()).toHaveLength(1);
  signal("merged", 2300, { pull_request_id: 1 }, "PR 12 merged as abc1234");
  telemetry.reconcile();
  await until(() => facts().length === 2);
  expect(facts()[1]).toBe("PR 12 merged as abc1234: https://github.com/acme/data/merged");
  telemetry.stop();
});

test("telemetry delivers a signal that comes while the turn of the fact before it runs, in that turn and in order", async () => {
  const { fake, mission, telemetry, signal, facts, delivered } = await supervised();
  // A long turn: the mission works until the harness reports another status.
  fake.report(mission, { kind: "working" });
  signal("check", 2000, { pull_request_id: 1 }, "check `test` failed on PR 12");
  telemetry.reconcile();
  await until(() => facts().length === 1);
  signal("comment", 2100, { issue_id: 1 }, "alice commented on #14");
  telemetry.reconcile();
  await until(() => delivered().length === 2);
  expect(facts()).toEqual(["check `test` failed on PR 12: https://github.com/acme/data/check", "alice commented on #14: https://github.com/acme/data/comment"]);
  expect(delivered()).toEqual([
    { signal_id: 1, mission_id: 1 },
    { signal_id: 2, mission_id: 1 },
  ]);
  telemetry.stop();
});

test("telemetry holds the signals while the mission needs the user, and delivers them when the status permits it", async () => {
  const { fake, mission, telemetry, signal, facts, delivered } = await supervised();
  fake.report(mission, { kind: "needs_user", reason: "permission" });
  await Bun.sleep(20);
  signal("check", 2000, { pull_request_id: 1 }, "check `test` failed on PR 12");
  telemetry.reconcile();
  await Bun.sleep(50);
  expect(facts()).toEqual([]);
  expect(delivered()).toEqual([]);

  fake.report(mission, { kind: "idle" });
  await until(() => delivered().length === 1);
  expect(facts()).toEqual(["check `test` failed on PR 12: https://github.com/acme/data/check"]);
  telemetry.stop();
});

test("a delivery that fails leaves no delivery row, and the next try delivers the signal", async () => {
  let failures = 1;
  const failOnce = (control: Control): Control => ({
    ...control,
    adapterFor: (harness) => {
      const adapter: HarnessAdapter = control.adapterFor(harness);
      return {
        ...adapter,
        deliver: async (mission, fact) => {
          if (failures-- > 0) throw new Error("Flywheel refused the prompt.");
          return adapter.deliver(mission, fact);
        },
      };
    },
  });
  const { telemetry, signal, facts, delivered, warnings } = await supervised(failOnce);
  signal("check", 2000, { pull_request_id: 1 }, "check `test` failed on PR 12");
  telemetry.reconcile();
  await until(() => warnings.length === 1);
  expect(warnings).toEqual(["The delivery to mission 1 failed, and the next status of the mission tries again. Error: Flywheel refused the prompt."]);
  expect(delivered()).toEqual([]);
  telemetry.reconcile();
  await until(() => delivered().length === 1);
  expect(facts()).toEqual(["check `test` failed on PR 12: https://github.com/acme/data/check"]);
  telemetry.stop();
});

test("a stop of telemetry while the harness takes a fact leaves no delivery row, and the next telemetry process delivers the signal one time", async () => {
  // The harness never takes the fact, so the delivery runs until the process stops, as at a SIGKILL or at the limit of a stop.
  let calls = 0;
  const neverTakes = (control: Control): Control => ({
    ...control,
    adapterFor: (harness) => ({ ...control.adapterFor(harness), deliver: () => new Promise<void>(() => (calls += 1)) }),
  });
  const { control, telemetry, signal, facts, delivered } = await supervised(neverTakes);
  signal("check", 2000, { pull_request_id: 1 }, "check `test` failed on PR 12");
  telemetry.reconcile();
  await until(() => calls === 1);
  telemetry.stop();
  expect(delivered()).toEqual([]);

  const next = superviseMissions(control, () => undefined, undefined);
  next.reconcile();
  await until(() => delivered().length === 1);
  expect(facts()).toEqual(["check `test` failed on PR 12: https://github.com/acme/data/check"]);
  next.stop();
});

test("a stop delivers no new signal, and ends when the delivery that runs ends and writes its delivery row", async () => {
  const taken = Promise.withResolvers<void>();
  const slow = (control: Control): Control => ({
    ...control,
    adapterFor: (harness) => {
      const adapter: HarnessAdapter = control.adapterFor(harness);
      return { ...adapter, deliver: (mission, fact) => taken.promise.then(() => adapter.deliver(mission, fact)) };
    },
  });
  const { telemetry, signal, facts, delivered } = await supervised(slow);
  signal("check", 2000, { pull_request_id: 1 }, "check `test` failed on PR 12");
  telemetry.reconcile();
  await Bun.sleep(20);
  const { pending, ended } = telemetry.stop();
  expect(pending).toEqual([{ kind: "delivery", mission: 1 }]);
  let stopped = false;
  void ended.then(() => (stopped = true));
  signal("comment", 2100, { issue_id: 1 }, "alice commented on #14");
  telemetry.reconcile();
  await Bun.sleep(50);
  expect(stopped).toBe(false);

  taken.resolve();
  await ended;
  expect(facts()).toEqual(["check `test` failed on PR 12: https://github.com/acme/data/check"]);
  expect(delivered()).toEqual([{ signal_id: 1, mission_id: 1 }]);
});

test("after a stop, telemetry delivers no signal and resumes no lost mission, and the stop waits for nothing", async () => {
  const { fake, mission, telemetry, signal, facts, block } = await supervised();
  const { pending, ended } = telemetry.stop();
  expect(pending).toEqual([]);
  await ended;
  signal("check", 2000, { pull_request_id: 1 }, "check `test` failed on PR 12");
  fake.exit(mission);
  telemetry.reconcile();
  await Bun.sleep(50);
  expect(facts()).toEqual([]);
  expect(block()).toBe(mission.block);
});

test("a lost mission resumes one time by itself in a new tab, and gets the signals that it missed", async () => {
  const { fake, mission, telemetry, signal, facts, block, current } = await supervised();
  fake.exit(mission);
  signal("check", 2000, { pull_request_id: 1 }, "check `test` failed on PR 12");
  await until(() => block() !== mission.block);
  await until(() => facts().length === 1);
  expect(facts()).toEqual(["check `test` failed on PR 12: https://github.com/acme/data/check"]);

  const resumed = current();
  expect(resumed.session).toBe(mission.session);
  fake.exit(resumed);
  await Bun.sleep(50);
  expect(block()).toBe(resumed.block);
  telemetry.stop();
});

test("with auto_resume = false, a lost mission stays lost", async () => {
  const { fake, mission, telemetry, block } = await supervised(undefined, "[mission]\nauto_resume = false\n");
  fake.exit(mission);
  await Bun.sleep(50);
  expect(block()).toBe(mission.block);
  telemetry.stop();
});

test("a resume that fails leaves the mission lost, with a warning", async () => {
  // A harness that has no session of the mission: its status ends at once, and its resume fails.
  const other = fakeHarness();
  const { mission, telemetry, warnings, block } = await supervised((control) => ({ ...control, adapterFor: () => other }));
  await until(() => warnings.length === 1);
  expect(warnings).toEqual([`Lander could not resume mission 1, so the board shows lost contact. Error: The fake harness has no session ${mission.session}.`]);
  expect(block()).toBe(mission.block);
  telemetry.stop();
});

const quiet = '[notifications]\nquiet_time = "22:00-07:00"\n';
const at = (hour: number, minute: number) => (control: Control) => ({ ...control, now: () => new Date(2026, 11, 10, hour, minute).getTime() });

test("a mission that needs the user sends one notification for each stop, with the mission, the reason of the harness, and the way to its tab", async () => {
  const { fake, mission, telemetry, notifications } = await supervised(at(12, 0), quiet);
  fake.report(mission, { kind: "needs_user", reason: "permission" });
  fake.report(mission, { kind: "needs_user", reason: "question" });
  await Bun.sleep(30);
  expect(notifications).toEqual([
    {
      title: "Lander: mission 1 needs you",
      message: `#14 Mission for one payload. The harness reports: permission. Press t on the board, or run: rex block focus ${mission.block}`,
    },
  ]);

  fake.report(mission, { kind: "working" });
  fake.report(mission, { kind: "needs_user", reason: "question" });
  await until(() => notifications.length === 2);
  expect(notifications[1]?.message).toStartWith("#14 Mission for one payload. The harness reports: question.");
  telemetry.stop();
});

test("a mission that needs the user in the quiet time sends no notification", async () => {
  const { fake, mission, telemetry, notifications } = await supervised(at(23, 30), quiet);
  fake.report(mission, { kind: "needs_user", reason: "permission" });
  await Bun.sleep(50);
  expect(notifications).toEqual([]);
  telemetry.stop();
});

const stopModule = `${import.meta.dir}/../../src/telemetry/process/stop.ts`;

/**
 * A process that waits for a stop signal with `exitOnStop` and the limit. Its stop prints "stops" and ends after `ends` milliseconds, or
 * never. `line` reads the next line of its output, and the first line is "ready".
 */
async function stoppable(ends: number | "never", limit: number) {
  const stop = ends === "never" ? "new Promise(() => {})" : `Bun.sleep(${ends})`;
  const script = `
    import { exitOnStop } from ${JSON.stringify(stopModule)};
    exitOnStop(() => (console.log("stops"), ${stop}), ${limit});
    setInterval(() => undefined, 1000);
    console.log("ready");
  `;
  const child = Bun.spawn([process.execPath, "-e", script], { stdout: "pipe", stderr: "inherit" });
  const reader = child.stdout.getReader();
  const line = async () => new TextDecoder().decode((await reader.read()).value).trim();
  expect(await line()).toBe("ready");
  return { child, line };
}

test.each(["SIGTERM", "SIGINT"] as const)("on %s, the process waits until its stop ends, and exits with 0", async (signal) => {
  const { child, line } = await stoppable(300, 10_000);
  const sent = Date.now();
  child.kill(signal);
  expect(await line()).toBe("stops");
  expect(await child.exited).toBe(0);
  expect(Date.now() - sent).toBeGreaterThanOrEqual(300);
});

test("a second signal during the stop exits with 1 at once", async () => {
  const { child, line } = await stoppable("never", 60_000);
  child.kill("SIGTERM");
  expect(await line()).toBe("stops");
  const sent = Date.now();
  child.kill("SIGINT");
  expect(await child.exited).toBe(1);
  expect(Date.now() - sent).toBeLessThan(5_000);
});

test("a stop that does not end before the limit exits with 1 at the limit", async () => {
  const { child, line } = await stoppable("never", 200);
  const sent = Date.now();
  child.kill("SIGTERM");
  expect(await line()).toBe("stops");
  expect(await child.exited).toBe(1);
  expect(Date.now() - sent).toBeGreaterThanOrEqual(200);
});
