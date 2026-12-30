import { expect, test } from "bun:test";
import { join } from "node:path";
import { openDatabase } from "../../src/core/database.ts";
import { isQuiet, type Notification } from "../../src/telemetry/notify.ts";
import type { FailureKind } from "../../src/telemetry/failure-kind.ts";
import { GitHubError } from "../../src/telemetry/github.ts";
import { type FailedRead, pollWarnings, type TelemetryState, watchTelemetry } from "../../src/telemetry/process/background.ts";
import { LinearRateLimited, LinearRequestError } from "../../src/telemetry/tracker/linear.ts";
import { build } from "../../src/telemetry/process/build.ts";
import type { Release } from "../../src/telemetry/process/release.ts";
import { claim, type Connection, connectTelemetry, type FailingRead, type TelemetryLine } from "../../src/telemetry/process/socket.ts";
import { scratchFolder } from "../scratch.ts";
import { fakeMac } from "./fake-mac.ts";

const time = (hour: number, minute: number) => new Date(2026, 11, 10, hour, minute).getTime();

test.each([
  { quiet: undefined, hour: 3, minute: 0, expected: false },
  { quiet: { from: 9 * 60, to: 17 * 60 }, hour: 12, minute: 0, expected: true },
  { quiet: { from: 9 * 60, to: 17 * 60 }, hour: 17, minute: 0, expected: false },
  { quiet: { from: 22 * 60, to: 7 * 60 }, hour: 23, minute: 30, expected: true },
  { quiet: { from: 22 * 60, to: 7 * 60 }, hour: 6, minute: 59, expected: true },
  { quiet: { from: 22 * 60, to: 7 * 60 }, hour: 7, minute: 0, expected: false },
  { quiet: { from: 22 * 60, to: 7 * 60 }, hour: 12, minute: 0, expected: false },
])("the quiet time $quiet holds $hour:$minute: $expected", ({ quiet, hour, minute, expected }) => {
  expect(isQuiet(quiet, time(hour, minute))).toBe(expected);
});

/** Runs one poll for each list of messages, and gives each line that the polls write. */
function linesOf(polls: readonly (readonly string[])[]): string[] {
  const lines: string[] = [];
  const warnings = pollWarnings((line) => lines.push(line), () => undefined, () => 0);
  for (const messages of polls) {
    for (const message of messages) warnings.warn(message);
    warnings.endPoll();
  }
  return lines;
}

test("a warning that each poll repeats is written once, at its first poll", () => {
  expect(linesOf([["GitHub is down."], ["GitHub is down."], ["GitHub is down.", "GitHub is down."]])).toEqual(["GitHub is down."]);
});

test("a new warning is written at once, while an older warning repeats", () => {
  expect(linesOf([["GitHub is down."], ["GitHub is down.", "Linear is down."]])).toEqual(["GitHub is down.", "Linear is down."]);
});

test("a repeated warning that a poll does not give gets one line with the number of polls that repeated it", () => {
  expect(linesOf([["GitHub is down."], ["GitHub is down."], ["GitHub is down."], [], [], ["GitHub is down."], ["GitHub is down."], []])).toEqual([
    "GitHub is down.",
    "stopped after 2 more polls: GitHub is down.",
    "GitHub is down.",
    "stopped after 1 more poll: GitHub is down.",
  ]);
});

test("a warning of one poll only gets no stop line", () => {
  expect(linesOf([["GitHub is down."], [], []])).toEqual(["GitHub is down."]);
});

const minute = 60_000;

/** A failed read of the options of the Linear team `team`, with the problem and its kind. */
const options = (problem: string, team = "PD", kind: FailureKind = "signIn"): FailedRead => ({
  tracker: "linear",
  source: team,
  read: "options",
  error: new LinearRequestError(`Linear {"team":"${team}"}`, problem, kind),
});

/** Runs one poll for each list of failed reads, the poll `n` at minute `n`, and gives each line of the log and each list of the reads that keep failing that the polls gave. */
function failingOf(polls: readonly (readonly FailedRead[])[]): { lines: string[]; failing: (readonly FailingRead[])[] } {
  const lines: string[] = [];
  const failing: (readonly FailingRead[])[] = [];
  let now = 0;
  const warnings = pollWarnings((line) => lines.push(line), (reads) => failing.push(reads), () => now);
  for (const [index, reads] of polls.entries()) {
    now = index * minute;
    for (const read of reads) warnings.failed(read);
    warnings.endPoll();
  }
  return { lines, failing };
}

test("a read that fails in one poll only is never failing, and its warning is written once", () => {
  expect(failingOf([[options("Linear answered 502.")], [], []])).toEqual({ lines: ['Linear {"team":"PD"}: Linear answered 502.'], failing: [] });
});

test("a read that fails in two complete polls in a row keeps failing from its first failure, until a poll where it does not fail, and the log gets the lines of a warning", () => {
  const failed = options("Linear answered 401.");
  expect(failingOf([[failed], [failed], [failed], []])).toEqual({
    lines: [failed.error.message, `stopped after 2 more polls: ${failed.error.message}`],
    failing: [[{ tracker: "linear", source: "PD", read: "options", problem: "Linear answered 401.", kind: "signIn", since: 0 }], []],
  });
});

test("a failing read whose kind or problem changes keeps the time of its first failure and gives the newest kind and problem, and a poll with the same failing reads gives no change", () => {
  const down = options("Linear answered 502.", "PD", "unavailable");
  const signedOut = options("Linear answered 401.", "PD", "signIn");
  const refused = options("Linear answered 401.", "PD", "refused");
  const { failing } = failingOf([[down], [down], [signedOut], [signedOut], [refused]]);
  expect(failing).toEqual([
    [{ tracker: "linear", source: "PD", read: "options", problem: "Linear answered 502.", kind: "unavailable", since: 0 }],
    [{ tracker: "linear", source: "PD", read: "options", problem: "Linear answered 401.", kind: "signIn", since: 0 }],
    [{ tracker: "linear", source: "PD", read: "options", problem: "Linear answered 401.", kind: "refused", since: 0 }],
  ]);
});

test("each read of each source fails on its own, the source in any case, and one failure in a poll counts once", () => {
  const issues: FailedRead = { tracker: "github", source: "acme/data", read: "Issues", error: new GitHubError("POST /graphql", "GitHub answered 502.", "unavailable") };
  const { failing } = failingOf([[options("Linear answered 401."), options("Linear answered 401.")], [issues, options("Linear answered 401.", "pd")], [issues]]);
  expect(failing).toEqual([
    [{ tracker: "linear", source: "pd", read: "options", problem: "Linear answered 401.", kind: "signIn", since: 0 }],
    [{ tracker: "github", source: "acme/data", read: "Issues", problem: "GitHub answered 502.", kind: "unavailable", since: minute }],
  ]);
});

test("a failing read gives the first line of its problem, and the log gets the whole message", () => {
  const shape = options("the response does not fit its shape.\n✖ Invalid input: expected string, received undefined\n  → at teams.nodes[0].id", "PD", "refused");
  const { lines, failing } = failingOf([[shape], [shape]]);
  expect(lines).toEqual([shape.error.message]);
  expect(failing).toEqual([[{ tracker: "linear", source: "PD", read: "options", problem: "the response does not fit its shape.", kind: "refused", since: 0 }]]);
});

test("a read that a rate limit of Linear stops is not failing, and its warning is written once", () => {
  const limited: FailedRead = { tracker: "linear", source: "PD", read: "options", error: new LinearRateLimited('Linear {"team":"PD"}', "the rate limit is used up.") };
  expect(failingOf([[limited], [limited], [limited]])).toEqual({ lines: [limited.error.message], failing: [] });
});

test("the failed reads of a poll that a GitHub rate limit stops do not count, and its warnings count in the poll of its retry", () => {
  const lines: string[] = [];
  const failing: (readonly FailingRead[])[] = [];
  const warnings = pollWarnings((line) => lines.push(line), (reads) => failing.push(reads), () => 0);
  const failed = options("Linear answered 502.");
  warnings.failed(failed);
  warnings.endPoll();
  // The read fails again before the rate limit stops the poll, and works in the retry after the wait.
  warnings.failed(failed);
  warnings.retryPoll();
  warnings.endPoll();
  warnings.endPoll();
  expect(failing).toEqual([]);
  expect(lines).toEqual([failed.error.message, `stopped after 1 more poll: ${failed.error.message}`]);
});

test("a failed read of the slow rounds that repeats in each of its rounds writes one line and keeps failing, while many polls end between them", () => {
  const lines: string[] = [];
  const failing: (readonly FailingRead[])[] = [];
  const warnings = pollWarnings((line) => lines.push(line), (reads) => failing.push(reads), () => 0);
  const failed = options("Linear answered 401.");
  for (const fails of [true, true, true, false]) {
    if (fails) warnings.slow.failed(failed);
    for (let poll = 0; poll < 10; poll += 1) warnings.endPoll();
    warnings.slow.endPoll();
  }
  expect(lines).toEqual([failed.error.message, `stopped after 2 more reads: ${failed.error.message}`]);
  expect(failing).toEqual([[{ tracker: "linear", source: "PD", read: "options", problem: "Linear answered 401.", kind: "signIn", since: 0 }], []]);
});

test("the reads that keep failing are those of the polls and of the slow rounds together, and change only when one of them changes", () => {
  const failing: (readonly FailingRead[])[] = [];
  const warnings = pollWarnings(() => undefined, (reads) => failing.push(reads), () => 0);
  const issues: FailedRead = { tracker: "github", source: "acme/data", read: "Issues", error: new GitHubError("POST /graphql", "GitHub answered 502.", "unavailable") };
  const failedOptions = options("Linear answered 401.");
  const poll = (fails: boolean) => {
    if (fails) warnings.failed(issues);
    warnings.endPoll();
  };
  const read = (fails: boolean) => {
    if (fails) warnings.slow.failed(failedOptions);
    warnings.slow.endPoll();
  };
  poll(true);
  poll(true);
  read(true);
  poll(true);
  read(true);
  poll(true);
  read(false);
  const issuesFailing: FailingRead = { tracker: "github", source: "acme/data", read: "Issues", problem: "GitHub answered 502.", kind: "unavailable", since: 0 };
  const optionsFailing: FailingRead = { tracker: "linear", source: "PD", read: "options", problem: "Linear answered 401.", kind: "signIn", since: 0 };
  expect(failing).toEqual([[issuesFailing], [issuesFailing, optionsFailing], [issuesFailing]]);
});

test("a warning with a key repeats while its text changes, and its stop line gives the first message of the run", () => {
  const lines: string[] = [];
  const warnings = pollWarnings((line) => lines.push(line), () => undefined, () => 0);
  for (const seconds of [41, 45, 50]) {
    warnings.warn(`The poll took ${seconds} seconds.`, "slow poll");
    warnings.endPoll();
  }
  warnings.endPoll();
  expect(lines).toEqual(["The poll took 41 seconds.", "stopped after 2 more polls: The poll took 41 seconds."]);
});

const failingOptions: FailingRead = { tracker: "linear", source: "PD", read: "options", problem: "Linear answered 401.", kind: "signIn", since: 1_000 };
const failingIssues: FailingRead = { tracker: "github", source: "acme/data", read: "Issues", problem: "GitHub answered 502.", kind: "unavailable", since: 2_000 };
/** A resume by telemetry that moved an agent to a new tab. */
const resume = { session: "s3", from: "block:3", moved: true };

/** A database file in a new folder, whose socket the test claims, so no telemetry of the user answers there. */
async function claimed(rexFound = true) {
  const db = openDatabase(join(scratchFolder("lander-socket-"), "lander.db"));
  const telemetry = await claim(db, rexFound);
  if (telemetry === undefined) throw new Error("another process has the socket");
  return { file: db.filename, telemetry };
}

async function connect(file: string): Promise<Connection> {
  const connection = await connectTelemetry(file);
  if (connection === undefined) throw new Error("no telemetry answers");
  return connection;
}

/** Gives each value that the watch calls its function with, one at a time, in order. */
function heardOf<T>(watch: (on: (value: T) => void) => void): () => Promise<T> {
  const heard: T[] = [];
  const waiting: ((value: T) => void)[] = [];
  watch((value) => {
    const waiter = waiting.shift();
    if (waiter === undefined) heard.push(value);
    else waiter(value);
  });
  return () => {
    const value = heard.shift();
    return value === undefined ? new Promise((resolve) => waiting.push(resolve)) : Promise.resolve(value);
  };
}

/** Gives each line of the state that the connection gets, one at a time, in order. */
const stateLinesOf = (connection: Connection): (() => Promise<TelemetryLine>) => heardOf((on) => connection.watchState(on));

test.each([true, false])(
  "a connection gets the reads that keep failing, whether telemetry found rex (%p), and the resumes that ended, after the identity line and at each change, a later connection gets the last line, and the stop line still gives its waits",
  async (rexFound) => {
    const { file, telemetry } = await claimed(rexFound);
    const first = await connect(file);
    expect(first.identity?.pid).toBe(process.pid);
    const next = stateLinesOf(first);
    expect(await next()).toEqual({ failing: [], rexFound, resumed: [], release: null });

    telemetry.failing([failingOptions, failingIssues]);
    expect(await next()).toEqual({ failing: [failingOptions, failingIssues], rexFound, resumed: [], release: null });
    telemetry.resumed([resume]);
    expect(await next()).toEqual({ failing: [failingOptions, failingIssues], rexFound, resumed: [resume], release: null });
    const second = await connect(file);
    expect(await stateLinesOf(second)()).toEqual({ failing: [failingOptions, failingIssues], rexFound, resumed: [resume], release: null });

    telemetry.stops([{ kind: "delivery", agent: 1 }]);
    telemetry.failing([failingIssues]);
    expect(await next()).toEqual({ failing: [failingIssues], rexFound, resumed: [resume], release: null });
    expect(await first.waits).toEqual([{ kind: "delivery", agent: 1 }]);
    const third = await connect(file);
    expect(await third.waits).toEqual([{ kind: "delivery", agent: 1 }]);
    expect(await stateLinesOf(third)()).toEqual({ failing: [failingIssues], rexFound, resumed: [resume], release: null });
    for (const connection of [first, second, third]) connection.end();
  },
);

const release: Release = { version: "0.3.0", pullRequests: 4, binary: "https://example.invalid/lander-darwin-arm64", checksum: "https://example.invalid/lander-darwin-arm64.sha256" };

test("a connection gets the newer release in its first state and at each change, the same release again writes no line, and a later connection gets the last release", async () => {
  const { file, telemetry } = await claimed();
  const first = await connect(file);
  const next = stateLinesOf(first);
  expect(await next()).toEqual({ failing: [], rexFound: true, resumed: [], release: null });
  telemetry.release(release);
  expect(await next()).toEqual({ failing: [], rexFound: true, resumed: [], release });
  telemetry.release(release);
  telemetry.failing([failingIssues]);
  expect(await next()).toEqual({ failing: [failingIssues], rexFound: true, resumed: [], release });
  const second = await connect(file);
  expect(await stateLinesOf(second)()).toEqual({ failing: [failingIssues], rexFound: true, resumed: [], release });
  telemetry.release(null);
  expect(await next()).toEqual({ failing: [failingIssues], rexFound: true, resumed: [], release: null });
  for (const connection of [first, second]) connection.end();
});

test("a connection drops a list of the reads that keep failing with a read that has no known kind", async () => {
  using mac = fakeMac();
  const noKind = { tracker: "linear", source: "PD", read: "options", problem: "Linear answered 401.", since: 1_000 };
  mac.telemetry([
    { pid: process.pid, build },
    { failing: [noKind], rexFound: true, resumed: [], release: null },
    { failing: [{ ...noKind, kind: "offline" }], rexFound: true, resumed: [], release: null },
    { failing: [failingIssues], rexFound: true, resumed: [], release: null },
  ]);
  const connection = await connect(mac.database);
  expect((await stateLinesOf(connection)()).failing).toEqual([failingIssues]);
  connection.end();
});

test("a large list of the reads that keep failing, with characters of more than one byte, arrives whole on each connection, and the stop line after it too", async () => {
  const { file, telemetry } = await claimed();
  const first = await connect(file);
  const next = stateLinesOf(first);
  expect((await next()).failing).toEqual([]);
  // Each ✖ takes three bytes, so the chunks of the socket cut some of them, and the list is larger than the buffer of the socket.
  const large = Array.from({ length: 50 }, (_, index): FailingRead => ({ ...failingOptions, source: `T${index}`, problem: "✖ é ".repeat(1_000) }));
  telemetry.failing(large);
  telemetry.stops([{ kind: "delivery", agent: 1 }]);
  expect((await next()).failing).toEqual(large);
  expect(await first.waits).toEqual([{ kind: "delivery", agent: 1 }]);
  const second = await connect(file);
  expect((await stateLinesOf(second)()).failing).toEqual(large);
  expect(await second.waits).toEqual([{ kind: "delivery", agent: 1 }]);
  for (const connection of [first, second]) connection.end();
});

const needsYou: Notification = { title: "Lander: agent 1 needs you", message: "#14 One agent. The harness asks for a permission." };
const ended: Notification = { title: "Lander: agent 2 ended", message: "#15 closed with no PR of the agent. Lander closed its Rex tab." };

/** Waits until `check` holds, and fails after 2 seconds. */
async function until(check: () => boolean, what: string): Promise<void> {
  for (const deadline = Date.now() + 2000; !check(); await Bun.sleep(10)) {
    if (Date.now() > deadline) throw new Error(`${what} did not happen`);
  }
}

/** A connection to the socket that writes nothing, as `lander status` connects, and gives each line that it got so far. */
async function listen(file: string): Promise<() => Record<string, unknown>[]> {
  let text = "";
  await Bun.connect({ unix: join(file, "..", "telemetry.sock"), socket: { data: (_, data) => void (text += data.toString()) } });
  return () => text.split("\n").filter((line) => line !== "").map((line) => JSON.parse(line));
}

test("the board shows telemetry of this build as running from its first line of the state, with whether it found rex, the resumes that ended, and the newer release, shows each change, and gets each alert", async () => {
  const { file, telemetry } = await claimed(false);
  const states: TelemetryState[] = [];
  const alerts: Notification[] = [];
  const shown = async (count: number) => {
    while (states.length < count) await Bun.sleep(10);
  };
  // Telemetry answers on the socket, so the board starts no command.
  const end = watchTelemetry(file, ["false"])((state) => states.push(state), (alert) => alerts.push(alert));
  await shown(1);
  telemetry.failing([failingOptions]);
  await shown(2);
  telemetry.resumed([resume]);
  await shown(3);
  telemetry.release(release);
  await shown(4);
  await until(() => telemetry.alert(needsYou), "the board line");
  await until(() => alerts.length === 1, "the alert");
  end();
  expect(alerts).toEqual([needsYou]);
  expect(states).toEqual([
    { kind: "runs", failing: [], rexFound: false, resumed: [], release: null },
    { kind: "runs", failing: [failingOptions], rexFound: false, resumed: [], release: null },
    { kind: "runs", failing: [failingOptions], rexFound: false, resumed: [resume], release: null },
    { kind: "runs", failing: [failingOptions], rexFound: false, resumed: [resume], release },
  ]);
});

test("only the connection that watches the alerts gets each alert, with its title and its message, and a later connection gets no earlier alert", async () => {
  const { file, telemetry } = await claimed();
  expect(telemetry.alert(needsYou)).toBe(false);
  const status = await listen(file);
  await until(() => status().length === 2, "the first lines");
  expect(telemetry.alert(needsYou)).toBe(false);

  const board = await connect(file);
  const next = heardOf<Notification>((on) => board.watchAlerts(on));
  // The board says that it is the board with a line of its own, so telemetry knows it some time after the connection.
  await until(() => telemetry.alert(needsYou), "the board line");
  expect(await next()).toEqual(needsYou);
  expect(telemetry.alert(ended)).toBe(true);
  expect(await next()).toEqual(ended);

  const later = await listen(file);
  await until(() => later().length === 2, "the first lines");
  telemetry.failing([failingIssues]);
  await until(() => status().length === 3 && later().length === 3, "the state line");
  for (const lines of [status(), later()]) expect(lines.filter((line) => "alert" in line)).toEqual([]);
  board.end();
});

test("an alert gives false once the board connection closes, and each alert after it too, and the next board gets only the alerts after its board line", async () => {
  const { file, telemetry } = await claimed();
  const board = await connect(file);
  board.watchAlerts(() => undefined);
  await until(() => telemetry.alert(needsYou), "the board line");
  board.end();
  await until(() => !telemetry.alert(needsYou), "the close of the board");
  expect(telemetry.alert(ended)).toBe(false);

  const reopened = await connect(file);
  const next = heardOf<Notification>((on) => reopened.watchAlerts(on));
  const later: Notification = { title: "Lander: agent 3 needs you", message: "#16 One more agent. The harness asks a question." };
  await until(() => telemetry.alert(later), "the board line of the next board");
  expect(await next()).toEqual(later);
  reopened.end();
});
