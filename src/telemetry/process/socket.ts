import type { Database } from "bun:sqlite";
import { rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import type { TrackerName } from "../../core/config/user-file.ts";
import { failureKinds } from "../failure-kind.ts";
import { build } from "./build.ts";
import { newerRelease, type Release } from "./release.ts";

/** The line that a telemetry process writes on each connection to its socket: its process ID, and the build of its binary. */
const identityLine = z.strictObject({ pid: z.number().int().positive(), build: z.string() });

type Identity = z.output<typeof identityLine>;

const agentId = z.number().int().positive();

/** A step that a stop of telemetry waits for: a delivery to an agent, or a resume of a lost agent. */
const pending = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("delivery"), agent: agentId }),
  z.strictObject({ kind: z.literal("resume"), agent: agentId }),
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
 * The line that a telemetry process writes on each connection after the identity line, and again on each open connection when it changes:
 * the reads that keep failing, and whether the process found rex at its start. A line of an older build has no `kind` in its reads, so it
 * does not fit, and the connection gives neither its reads nor a notice of rex.
 */
const failingLine = z.strictObject({ failing: z.array(failingRead), rexFound: z.boolean() });

/** What the board and `lander doctor` say while the telemetry that runs did not find rex. */
export const noRexNotice = "Telemetry cannot find rex, so it cannot start or resume agents.";

/**
 * The line that a telemetry process writes on each connection between the identity line and the line of the reads that keep failing, and
 * again on each open connection when it changes: the release of Lander that is newer than the binary of telemetry, or null.
 */
const releaseLine = z.strictObject({ release: newerRelease.nullable() });

/** Each line after the identity line. */
const laterLine = z.union([stopLine, failingLine, releaseLine]);

/** What telemetry tells each connection after its identity line: the reads that keep failing, whether it found rex, and the newer release of Lander. */
export type Told = { readonly failing: readonly FailingRead[]; readonly rexFound: boolean; readonly release: Release | null };

/**
 * A connection to the socket of telemetry. `identity` is undefined when the process writes no identity line, for example a process of
 * an older build. `waits` gives the steps that the process waits for when it starts to stop, or undefined when the connection closes
 * first, for example for a process of an older build. `watchTold` calls `onTold` with what the process told, at once when the process
 * gave the line of the reads that keep failing, and again with each change of a line, until the connection closes; a process of an older
 * build gives none. A process of this build writes the release line before that line, so the first call has both. `closed` ends when the
 * process stops, or when `end` ends the connection.
 */
export type Connection = {
  readonly identity: Identity | undefined;
  readonly waits: Promise<readonly Pending[] | undefined>;
  watchTold(onTold: (told: Told) => void): void;
  readonly closed: Promise<void>;
  end(): void;
};

/**
 * What a telemetry process that has its socket can do: tell each connection the steps that its stop waits for, the reads that keep
 * failing, and the newer release of Lander. A connection that opens later gets the last of each.
 */
type Claim = { stops(waits: readonly Pending[]): void; failing(failing: readonly FailingRead[]): void; release(release: Release | null): void };

/** An open connection to the socket, as the process writes to it: `write` gives the number of bytes that the socket took, or -1 when it closed. */
type Client = { write(bytes: Uint8Array): number };

/** How long a connection waits for the identity line. A process of this build writes it at once. */
const identityWait = 2000;

/** The socket of telemetry, next to the database file. */
function socketOf(databaseFile: string): string {
  return join(dirname(databaseFile), "telemetry.sock");
}

function isAddressInUse(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "EADDRINUSE";
}

/** Whether a process listens on the socket. */
async function answers(socket: string): Promise<boolean> {
  try {
    (await Bun.connect({ unix: socket, socket: { data() {} } })).end();
    return true;
  } catch {
    // No process listens: the socket file does not exist, or a process that stopped left it.
    return false;
  }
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
 * Connects to the socket of the telemetry of the database file, and reads the identity line of the process, and later the lines of the
 * reads that keep failing, of the release, and of its stop. Gives undefined when no process listens, or when the connection closes before the identity line.
 */
export async function connectTelemetry(databaseFile: string): Promise<Connection | undefined> {
  const closed = Promise.withResolvers<void>();
  const said = Promise.withResolvers<string | undefined>();
  const waits = Promise.withResolvers<readonly Pending[] | undefined>();
  /** The last line of the reads that keep failing, and the last release. */
  let lastFailing: z.output<typeof failingLine> | undefined;
  let release: Release | null = null;
  const watchers: Parameters<Connection["watchTold"]>[0][] = [];
  const told = (): Told | undefined => (lastFailing === undefined ? undefined : { ...lastFailing, release });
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
    if ("release" in later) release = later.release;
    else lastFailing = later;
    const now = told();
    if (now !== undefined) for (const watcher of watchers) watcher(now);
  };
  // A line can come in more than one chunk, and a chunk can end inside a character, so the decoder keeps the bytes of a cut character.
  const decoder = new TextDecoder();
  let text = "";
  let socket: Awaited<ReturnType<typeof Bun.connect>>;
  try {
    socket = await Bun.connect({
      unix: socketOf(databaseFile),
      socket: {
        data(_, data) {
          text += decoder.decode(data, { stream: true });
          for (let end = text.indexOf("\n"); end !== -1; end = text.indexOf("\n")) {
            hear(text.slice(0, end));
            text = text.slice(end + 1);
          }
        },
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
    watchTold(onTold) {
      watchers.push(onTold);
      const now = told();
      if (now !== undefined) onTold(now);
    },
    closed: closed.promise,
    end: () => socket.end(),
  };
}

/**
 * Listens on the socket of the telemetry of the database, so that one process runs for each database file. The process writes its
 * identity line on each connection, then the release line, at first with no release, then the line of the reads that keep failing, at
 * first with no read, with `rexFound`, whether the process found rex at its start, and after `stops` the line of its stop. A connection
 * that opens later gets the last line of each kind, and `failing`, `release`, and `stops` also write their line on each open connection
 * when it changes. A socket takes only the bytes that fit in its buffer, so each connection keeps the rest and sends it, in order, when the socket
 * drains. Gives undefined when another process listens there. A process that stopped can leave its socket file, so the claim removes a
 * file where no process answers. The claim holds the write lock of the database, so two processes that start at the same time take turns,
 * and the second one finds the first.
 */
export async function claim(db: Database, rexFound: boolean): Promise<Claim | undefined> {
  const socket = socketOf(db.filename);
  const lineOf = (value: Identity | z.input<typeof laterLine>) => `${JSON.stringify(value)}\n`;
  /** The last line of each kind, in the order that a new connection gets them. */
  const said = new Map([
    ["identity", lineOf({ pid: process.pid, build })],
    ["release", lineOf({ release: null })],
    ["failing", lineOf({ failing: [], rexFound })],
  ]);
  /** The bytes of each open connection that its socket did not take yet. */
  const unsent = new Map<Client, Buffer>();
  const flush = (client: Client) => {
    const bytes = unsent.get(client);
    if (bytes !== undefined && bytes.length > 0) unsent.set(client, bytes.subarray(Math.max(0, client.write(bytes))));
  };
  const send = (client: Client, text: string) => {
    unsent.set(client, Buffer.concat([unsent.get(client) ?? Buffer.alloc(0), Buffer.from(text)]));
    flush(client);
  };
  const say = (kind: "failing" | "release" | "stop", line: string) => {
    if (said.get(kind) === line) return;
    said.set(kind, line);
    for (const client of unsent.keys()) send(client, line);
  };
  const listen = (): Claim => {
    Bun.listen({
      unix: socket,
      socket: {
        open(client) {
          send(client, [...said.values()].join(""));
        },
        drain: flush,
        close(client) {
          unsent.delete(client);
        },
        data() {},
      },
    });
    return {
      stops: (waits) => say("stop", lineOf({ waits: [...waits] })),
      failing: (failing) => say("failing", lineOf({ failing: [...failing], rexFound })),
      release: (release) => say("release", lineOf({ release })),
    };
  };
  db.exec("BEGIN IMMEDIATE");
  try {
    try {
      return listen();
    } catch (error) {
      if (!isAddressInUse(error)) throw error;
    }
    if (await answers(socket)) return undefined;
    rmSync(socket);
    return listen();
  } finally {
    db.exec("COMMIT");
  }
}
