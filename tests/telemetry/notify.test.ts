import { expect, test } from "bun:test";
import { chmod } from "node:fs/promises";
import { join } from "node:path";
import { openDatabase } from "../../src/core/database.ts";
import { isQuiet } from "../../src/telemetry/notify.ts";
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

test("a macOS notification runs osascript with the title and the message as arguments, so no text runs as AppleScript", async () => {
  // The notification runs in a process that finds a fake osascript first on its PATH. The fake writes its arguments to a file, so the test sends no notification.
  const bin = scratchFolder("lander-bin-");
  const args = join(bin, "args.txt");
  await Bun.write(join(bin, "osascript"), `#!/bin/sh\nprintf '%s\\n' "$@" > ${args}\n`);
  await chmod(join(bin, "osascript"), 0o755);
  const notify = `${import.meta.dir}/../../src/telemetry/notify.ts`;
  const script = `import { notifyMacOS } from ${JSON.stringify(notify)};
    await notifyMacOS({ title: "Lander: agent 1 needs you", message: '#14 "quoted" & end tell. The harness reports: permission.' });`;
  const run = Bun.spawn([process.execPath, "-e", script], { env: { ...Bun.env, PATH: `${bin}:${Bun.env.PATH}` }, stdout: "ignore", stderr: "inherit" });
  expect(await run.exited).toBe(0);
  expect((await Bun.file(args).text()).split("\n")).toEqual([
    "-e",
    "on run argv",
    "-e",
    "display notification (item 2 of argv) with title (item 1 of argv)",
    "-e",
    "end run",
    "Lander: agent 1 needs you",
    '#14 "quoted" & end tell. The harness reports: permission.',
    "",
  ]);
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

/** Gives each line of the state that the connection gets, one at a time, in order. */
function stateLinesOf(connection: Connection): () => Promise<TelemetryLine> {
  const heard: TelemetryLine[] = [];
  const waiting: ((line: TelemetryLine) => void)[] = [];
  connection.watchState((line) => {
    const waiter = waiting.shift();
    if (waiter === undefined) heard.push(line);
    else waiter(line);
  });
  return () => {
    const line = heard.shift();
    return line === undefined ? new Promise((resolve) => waiting.push(resolve)) : Promise.resolve(line);
  };
}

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

test("the board shows telemetry of this build as running from its first line of the state, with whether it found rex, the resumes that ended, and the newer release, and shows each change", async () => {
  const { file, telemetry } = await claimed(false);
  const states: TelemetryState[] = [];
  const shown = async (count: number) => {
    while (states.length < count) await Bun.sleep(10);
  };
  // Telemetry answers on the socket, so the board starts no command.
  const end = watchTelemetry(file, ["false"])((state) => states.push(state));
  await shown(1);
  telemetry.failing([failingOptions]);
  await shown(2);
  telemetry.resumed([resume]);
  await shown(3);
  telemetry.release(release);
  await shown(4);
  end();
  expect(states).toEqual([
    { kind: "runs", failing: [], rexFound: false, resumed: [], release: null },
    { kind: "runs", failing: [failingOptions], rexFound: false, resumed: [], release: null },
    { kind: "runs", failing: [failingOptions], rexFound: false, resumed: [resume], release: null },
    { kind: "runs", failing: [failingOptions], rexFound: false, resumed: [resume], release },
  ]);
});
