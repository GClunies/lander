import type { Database } from "bun:sqlite";
import { dirname, join } from "node:path";
import { z } from "zod";
import type { TrackerName } from "../../core/config/user-file.ts";
import { failureKinds } from "../failure-kind.ts";
import type { Notification } from "../notify.ts";
import { build } from "./build.ts";
import { answers, claimSocket, lineReader } from "./claim.ts";
import { newerRelease, type Release } from "./release.ts";

/** The line that a telemetry process writes on each connection to its socket: its process ID, and the build of its binary. */
const identityLine = z.strictObject({ pid: z.number().int().positive(), build: z.string() });

type Identity = z.output<typeof identityLine>;

const agentId = z.number().int().positive();

/** A step that a stop of telemetry waits for: a delivery to an agent, a resume of a lost agent, or the cleanup of an agent that ended. */
const pending = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("delivery"), agent: agentId }),
  z.strictObject({ kind: z.literal("resume"), agent: agentId }),
  z.strictObject({ kind: z.literal("cleanup"), agent: agentId }),
]);

export type Pending = z.output<typeof pending>;

/** The line that a telemetry process writes on each connection after the identity line when it starts to stop: the steps that it waits for. */
const stopLine = z.strictObject({ waits: z.array(pending) });

/**
 * A read of a poll that failed in each of the last two complete polls: its Tracker, its source (a GitHub repository `owner/name` or the
 * key of a Linear team), what it reads (`Issues`, `Projects`, `comments`, `options`, `PRs`, `review queue`, or `rungs`, as the board and doctor name it), the
 * first line of the problem of its first failure in the last poll, with no part of the request, the `kind` of that failure, which picks the
 * repair in `lander doctor`, and `since`, the time of the first failure of the run of failures, in milliseconds since the Unix epoch. A line
 * with a read that has no known kind does not fit.
 */
const failingRead = z.strictObject({
  tracker: z.enum(["github", "linear"] satisfies TrackerName[]),
  source: z.string(),
  read: z.enum(["Issues", "Projects", "comments", "options", "PRs", "review queue", "rungs"]),
  problem: z.string(),
  kind: z.enum(failureKinds),
  since: z.number(),
});

export type FailingRead = z.output<typeof failingRead>;

/**
 * A resume of a lost agent by telemetry that ended: the session of the agent, which a resume keeps and a new agent does not have, the tab
 * that the resume started from, and whether the agent moved to a new tab, which it does not when the resume failed.
 */
const resumed = z.strictObject({ session: z.string(), from: z.string(), moved: z.boolean() });

export type Resumed = z.output<typeof resumed>;

/**
 * The line that a telemetry process writes on each connection after the identity line, and again on each open connection when it changes:
 * the reads that keep failing, whether the process found rex at its start, each resume by the process that ended, so the process
 * resumes those agents no more, and the release of Lander that is newer than the binary of telemetry, or null. A line of another build
 * can have another shape, so it does not fit, and the connection gives none of it.
 */
const stateLine = z.strictObject({
  failing: z.array(failingRead),
  rexFound: z.boolean(),
  resumed: z.array(resumed),
  release: newerRelease.nullable(),
});

/** What telemetry of this build tells each connection while it runs. */
export type TelemetryLine = z.output<typeof stateLine>;

/** What the board and `lander doctor` say while the telemetry that runs did not find rex. */
export const noRexNotice = "Telemetry cannot find rex, so it cannot start or resume agents.";

/**
 * The line that telemetry writes on the connection of the board when an agent gets a notification. An alert is an event and not a state,
 * so a connection that opens later gets no alert from before.
 */
const alertLine = z.strictObject({ alert: z.strictObject({ title: z.string(), message: z.string() }) satisfies z.ZodType<Notification> });

/** Each line after the identity line. */
const laterLine = z.union([stopLine, stateLine, alertLine]);

/** The line that the board writes on its connection, so that telemetry sends each alert to it. */
const boardLine = z.strictObject({ board: z.literal(true) });

/**
 * A connection to the socket of telemetry. `identity` is undefined when the process writes no identity line, for example a process of
 * an older build. `waits` gives the steps that the process waits for when it starts to stop, or undefined when the connection closes
 * first, for example for a process of an older build. `watchState` calls `onState` with the line of the state of the process, at once
 * when the process gave it, and again with each change, until the connection closes; a process of another build can give none.
 * `watchAlerts` says on the connection that it is the board, and then calls `onAlert` with each alert that telemetry sends from then on;
 * only the board calls it. `closed` ends when the process stops, or when `end` ends the connection.
 */
export type Connection = {
  readonly identity: Identity | undefined;
  readonly waits: Promise<readonly Pending[] | undefined>;
  watchState(onState: (line: TelemetryLine) => void): void;
  watchAlerts(onAlert: (notification: Notification) => void): void;
  readonly closed: Promise<void>;
  end(): void;
};

/**
 * What a telemetry process that has its socket can do: tell each connection the steps that its stop waits for, the reads that keep
 * failing, the resumes that ended, and the newer release of Lander. A connection that opens later gets the last of each. `alert` sends
 * the notification to the board, and gives false when no board is connected.
 */
type Claim = {
  stops(waits: readonly Pending[]): void;
  failing(failing: readonly FailingRead[]): void;
  resumed(resumes: readonly Resumed[]): void;
  release(release: Release | null): void;
  alert(notification: Notification): boolean;
};

/** An open connection to the socket, as the process writes to it: `write` gives the number of bytes that the socket took, or -1 when it closed. */
type Client = { write(bytes: Uint8Array): number };

/** How long a connection waits for the identity line. A process of this build writes it at once. */
const identityWait = 2000;

/** The socket of telemetry, next to the database file. */
function socketOf(databaseFile: string): string {
  return join(dirname(databaseFile), "telemetry.sock");
}

/** Whether the telemetry of the database file runs, that is, whether a process listens on its socket. */
export function telemetryRuns(databaseFile: string): Promise<boolean> {
  return answers(socketOf(databaseFile));
}

/** The value of a line that has the shape of the schema, or undefined. */
function parseLine<T>(schema: z.ZodType<T>, line: string): T | undefined {
  try {
    const parsed = schema.safeParse(JSON.parse(line));
    return parsed.success ? parsed.data : undefined;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return undefined;
  }
}

/**
 * Connects to the socket of the telemetry of the database file, and reads the identity line of the process, and later the lines of its
 * state and of its stop. Gives undefined when no process listens, or when the connection closes before the identity line.
 */
export async function connectTelemetry(databaseFile: string): Promise<Connection | undefined> {
  const closed = Promise.withResolvers<void>();
  const said = Promise.withResolvers<string | undefined>();
  const waits = Promise.withResolvers<readonly Pending[] | undefined>();
  /** The last line of the state. */
  let lastState: TelemetryLine | undefined;
  const watchers: Parameters<Connection["watchState"]>[0][] = [];
  const alertWatchers: Parameters<Connection["watchAlerts"]>[0][] = [];
  let heardIdentity = false;
  const hear = (line: string) => {
    if (!heardIdentity) {
      heardIdentity = true;
      said.resolve(line);
      return;
    }
    const later = parseLine(laterLine, line);
    if (later === undefined) return;
    if ("waits" in later) return waits.resolve(later.waits);
    if ("alert" in later) {
      for (const watcher of alertWatchers) watcher(later.alert);
      return;
    }
    lastState = later;
    for (const watcher of watchers) watcher(later);
  };
  const read = lineReader(hear);
  let socket: Awaited<ReturnType<typeof Bun.connect>>;
  try {
    socket = await Bun.connect({
      unix: socketOf(databaseFile),
      socket: {
        data: (_, data) => read(data),
        close() {
          said.resolve(undefined);
          waits.resolve(undefined);
          closed.resolve();
        },
      },
    });
  } catch {
    // No process listens: the socket file does not exist, or a process that stopped left it.
    return undefined;
  }
  const silent = setTimeout(() => said.resolve(""), identityWait);
  const line = await said.promise;
  clearTimeout(silent);
  if (line === undefined) return undefined;
  return {
    identity: parseLine(identityLine, line),
    waits: waits.promise,
    watchState(onState) {
      watchers.push(onState);
      if (lastState !== undefined) onState(lastState);
    },
    watchAlerts(onAlert) {
      alertWatchers.push(onAlert);
      socket.write(`${JSON.stringify({ board: true } satisfies z.input<typeof boardLine>)}\n`);
    },
    closed: closed.promise,
    end: () => socket.end(),
  };
}

/**
 * The line of the state of the telemetry of this build of the database file, or undefined when no telemetry of this build runs or it
 * tells none in `wait` milliseconds. Telemetry of another build runs other code, so its state says nothing of what this build does.
 */
export async function telemetryLine(databaseFile: string, wait: number): Promise<TelemetryLine | undefined> {
  const connection = await connectTelemetry(databaseFile);
  if (connection === undefined) return undefined;
  if (connection.identity?.build !== build) {
    connection.end();
    return undefined;
  }
  const told = await new Promise<TelemetryLine | undefined>((resolve) => {
    const silent = setTimeout(() => resolve(undefined), wait);
    connection.watchState((line) => {
      clearTimeout(silent);
      resolve(line);
    });
  });
  connection.end();
  return told;
}

/**
 * Listens on the socket of the telemetry of the database, so that one process runs for each database file. The process writes its
 * identity line on each connection, then the line of its state, at first with no read that keeps failing, no resume that ended, and no
 * release, with `rexFound`, whether the process found rex at its start, and after `stops` the line of its stop. A connection that opens
 * later gets the last line of each kind, and `failing`, `resumed`, `release`, and `stops` also write their line on each open connection
 * when it changes. A connection that writes the board line is the board, until it closes, and `alert` writes the alert line on it only.
 * A socket takes only the bytes that fit in its buffer, so each connection keeps the rest and sends it, in order, when the socket
 * drains. Gives undefined when another process listens there, as `claimSocket` decides.
 */
export async function claim(db: Database, rexFound: boolean): Promise<Claim | undefined> {
  const lineOf = (value: Identity | z.input<typeof laterLine>) => `${JSON.stringify(value)}\n`;
  /** The connection that wrote the board line. One board runs for each database file. */
  let board: Client | undefined;
  let state: TelemetryLine = { failing: [], rexFound, resumed: [], release: null };
  /** The last line of each kind, in the order that a new connection gets them. */
  const said = new Map([
    ["identity", lineOf({ pid: process.pid, build })],
    ["state", lineOf(state)],
  ]);
  /** Each open connection, with the reader of its lines and the bytes that its socket did not take yet. */
  const connections = new Map<Client, { read: (data: Uint8Array) => void; unsent: Buffer }>();
  const flush = (client: Client) => {
    const connection = connections.get(client);
    if (connection !== undefined && connection.unsent.length > 0) connection.unsent = connection.unsent.subarray(Math.max(0, client.write(connection.unsent)));
  };
  const send = (client: Client, text: string) => {
    const connection = connections.get(client);
    if (connection === undefined) return;
    connection.unsent = Buffer.concat([connection.unsent, Buffer.from(text)]);
    flush(client);
  };
  const say = (kind: "state" | "stop", line: string) => {
    if (said.get(kind) === line) return;
    said.set(kind, line);
    for (const client of connections.keys()) send(client, line);
  };
  const tell = (change: Partial<TelemetryLine>) => {
    state = { ...state, ...change };
    say("state", lineOf(state));
  };
  const listener = await claimSocket(db, socketOf(db.filename), {
    open(client) {
      const read = lineReader((line) => {
        if (parseLine(boardLine, line) !== undefined) board = client;
      });
      connections.set(client, { read, unsent: Buffer.alloc(0) });
      send(client, [...said.values()].join(""));
    },
    drain: flush,
    close(client) {
      connections.delete(client);
      if (board === client) board = undefined;
    },
    data: (client, data) => connections.get(client)?.read(data),
  });
  if (listener === undefined) return undefined;
  return {
    stops: (waits) => say("stop", lineOf({ waits: [...waits] })),
    failing: (failing) => tell({ failing: [...failing] }),
    resumed: (resumes) => tell({ resumed: [...resumes] }),
    release: (release) => tell({ release }),
    alert(notification) {
      if (board === undefined) return false;
      send(board, lineOf({ alert: notification }));
      return true;
    },
  };
}
