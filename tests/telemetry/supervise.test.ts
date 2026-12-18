import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { openUserDatabase } from "../../src/core/database.ts";
import { recordSignal } from "../../src/core/signal.ts";
import type { HarnessAdapter } from "../../src/harness/contract.ts";
import { fakeHarness } from "../harness/fake.ts";
import { readAgents } from "../../src/core/agent.ts";
import type { Control } from "../../src/telemetry/agent.ts";
import type { Notification } from "../../src/telemetry/notify.ts";
import { superviseAgents } from "../../src/telemetry/supervise.ts";
import { scratchFolder } from "../scratch.ts";
import { scene, startAgent, withSession } from "./scene.ts";

async function until(done: () => boolean): Promise<void> {
  for (const deadline = Date.now() + 5_000; !done(); await Bun.sleep(5)) {
    if (Date.now() > deadline) throw new Error("The condition did not hold in 5 seconds.");
  }
}

/** A scene with an agent for #14 that started at the time 1000, its PR 12 with a running check, and telemetry that supervises it. */
async function supervised(change: (control: Control) => Control = (control) => control, toml = "") {
  const world = await scene(toml);
  const { id, agent } = await startAgent(world.control, { kind: "issue", reference: "#14" }, "manual");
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
  const telemetry = superviseAgents(change(world.control), (message) => warnings.push(message), notify);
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

test("telemetry delivers each new signal of the Issue one time, as a line with the ID of the signal, the fact, and a link, and finishes its delivery row", async () => {
  const { db, telemetry, signal, facts, delivered, finished } = await supervised();
  db.run("INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES (2, 1, 'github', 'acme/data', 'i15', '#15', 'Board chat input', '', 'u', 'open')");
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

  const next = superviseAgents(control, () => undefined, undefined);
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

const src = join(import.meta.dir, "..", "..", "src");

/**
 * A home folder with the Repo `data` of the GitHub repository acme/data and the label `lander` for auto agents, and an agent for #14
 * with one signal that it did not get.
 */
async function agentHome() {
  const home = scratchFolder("lander-home-");
  const repo = join(home, "data");
  await Bun.$`git init -q ${repo}`;
  await Bun.$`git -C ${repo} -c user.name=lander -c user.email=lander@example.invalid commit -q --allow-empty -m init`;
  writeFileSync(join(repo, ".lander.toml"), "rungs = []\n");
  await Bun.write(
    join(home, ".config", "lander", "config.toml"),
    `[agent]\nharness = "flywheel"\nauto_start_label = "lander"\nmax_auto_agents = 1\n\n[[repos]]\npath = "${repo}"\ngithub = ["acme/data"]\n`,
  );
  const db = openUserDatabase(home);
  db.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES (1, 1, 'github', 'acme/data', 'i14', '#14', 'One agent for one Issue', '', 'https://github.com/acme/data/issues/14', 'open');
    INSERT INTO agent (id, repo_id, harness, start, session, block, folder, started_at) VALUES (1, 1, 'flywheel', 'manual', 's14', 'block-14', '${repo}', 1000);
    INSERT INTO work (agent_id, issue_id) VALUES (1, 1);
    INSERT INTO signal (source_id, observed_at, issue_id, fact, url) VALUES ('check', 2000, 1, 'check \`test\` failed on PR 12', 'https://github.com/acme/data/pull/12');
  `);
  return { home, db };
}

/**
 * The telemetry process of the home folder, with a fake GitHub and a fake harness. Each call to them prints one line: `github`, `deliver`,
 * `start`, or `resume`. The process prints `SIGTERM` when it gets the signal, before the stop of telemetry. GitHub asks for a retry after
 * one second, so telemetry polls one time each second, and no poll is complete. The harness reports idle, and each delivery runs until
 * the file `release` exists, or fails at once when `delivery` is "fail". `lines` holds each line of the output so far, with each warning.
 */
function telemetryOf(home: string, delivery: "release" | "fail" = "release") {
  const script = `
    import { existsSync } from "node:fs";
    import { loadConfig, userConfigFile } from ${JSON.stringify(join(src, "core", "config", "load.ts"))};
    import { openUserDatabase } from ${JSON.stringify(join(src, "core", "database.ts"))};
    import { connectGitHub } from ${JSON.stringify(join(src, "telemetry", "github.ts"))};
    import { stoppable } from ${JSON.stringify(join(src, "harness", "stoppable.ts"))};
    import { runTelemetry } from ${JSON.stringify(join(src, "telemetry", "process", "run.ts"))};
    const home = ${JSON.stringify(home)};
    process.on("SIGTERM", () => console.log("SIGTERM"));
    const never = new Promise(() => undefined);
    const released = new Promise((resolve) => setInterval(() => existsSync(${JSON.stringify(join(home, "release"))}) && resolve(), 20));
    // Each warning goes to stdout, so its line is in order with the lines of the fake harness.
    console.warn = console.log;
    const adapter = {
      start: async () => (console.log("start"), never),
      resume: async () => (console.log("resume"), never),
      deliver: async () => (console.log("deliver"), ${delivery === "fail" ? 'Promise.reject(new Error("The harness refused the prompt."))' : "released"}),
      status: () =>
        stoppable(async function* (stopped) {
          yield { kind: "idle" };
          await stopped;
        }),
      subagents: () => ({ subagents: false }),
    };
    const rateLimited = async () => (console.log("github"), new Response("{}", { status: 429, headers: { "retry-after": "1" } }));
    const github = connectGitHub(async () => "token", rateLimited, Date.now);
    const config = await loadConfig(userConfigFile(home));
    await runTelemetry({ db: openUserDatabase(home), config, home, adapterFor: () => adapter, faultsOf: async () => [], github, now: Date.now });
  `;
  const child = Bun.spawn([process.execPath, "-e", script], { env: { ...process.env, HOME: home }, stdout: "pipe", stderr: "ignore" });
  const lines: string[] = [];
  void (async () => {
    let text = "";
    for await (const chunk of child.stdout) {
      text += new TextDecoder().decode(chunk);
      const parts = text.split("\n");
      text = parts.pop() ?? "";
      lines.push(...parts);
    }
  })();
  return { child, lines };
}

test("after SIGTERM, telemetry starts no new poll, no new delivery, and no new agent start, and it exits with 0 when the delivery that runs finishes", async () => {
  const { home, db } = await agentHome();
  const { child, lines } = telemetryOf(home);
  try {
    await until(() => lines.includes("deliver") && lines.filter((line) => line === "github").length >= 2);
    expect(lines[0]).toBe("Telemetry runs. It polls GitHub and Linear every 60 seconds.");
    child.kill("SIGTERM");
    await until(() => lines.includes("SIGTERM"));
    // A new signal of #14 and an Issue with the label of auto agents, written by another process, as a poll of a board writes them.
    db.exec(`
      INSERT INTO signal (source_id, observed_at, issue_id, fact, url) VALUES ('comment', 2100, 1, 'alice commented on #14', 'https://github.com/acme/data/issues/14');
      INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state, labels) VALUES (21, 1, 'github', 'acme/data', 'i21', '#21', 'Auto', '', 'https://github.com/acme/data/issues/21', 'open', '["lander"]');
    `);
    // Two times the wait that GitHub asks for, and many reads of the database by telemetry.
    await Bun.sleep(2_500);
    writeFileSync(join(home, "release"), "");
    const exit = await Promise.race([child.exited, Bun.sleep(5_000).then(() => "runs after 5 seconds")]);
    expect(lines.slice(lines.indexOf("SIGTERM") + 1)).toEqual([]);
    expect(exit).toBe(0);
    expect(db.query("SELECT signal_id, agent_id, finished FROM delivery").all()).toEqual([{ signal_id: 1, agent_id: 1, finished: 1 }]);
    expect(db.query("SELECT id FROM agent").all()).toEqual([{ id: 1 }]);
  } finally {
    child.kill("SIGKILL");
    await child.exited;
  }
}, { timeout: 20_000 });

test("a delivery that fails on each read of the agents writes its warning one time", async () => {
  const { home, db } = await agentHome();
  const { child, lines } = telemetryOf(home, "fail");
  const tries = () => lines.filter((line) => line === "deliver").length;
  try {
    await until(() => tries() === 1);
    // Each commit of another process makes telemetry try the delivery again, and the warning of a try comes before the next try.
    for (const [index, source] of ["c2", "c3", "c4"].entries()) {
      db.run("INSERT INTO signal (source_id, observed_at, issue_id, fact, url) VALUES (?, 2100, 1, 'alice commented on #14', 'https://github.com/acme/data/issues/14')", [source]);
      await until(() => tries() >= index + 2);
    }
    expect(lines.filter((line) => line.startsWith("warning: The delivery"))).toEqual(["warning: The delivery to agent 1 failed, and the next status of the agent tries again. Error: The harness refused the prompt."]);
  } finally {
    child.kill("SIGKILL");
    await child.exited;
  }
}, { timeout: 20_000 });
