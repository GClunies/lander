import type { Database } from "bun:sqlite";
import { rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { build } from "./build.ts";

/** The line that a telemetry process writes on each connection to its socket: its process ID, and the build of its binary. */
const identityLine = z.strictObject({ pid: z.number().int().positive(), build: z.string() });

type Identity = z.output<typeof identityLine>;

const missionId = z.number().int().positive();

/**
 * A step that a stop of telemetry waits for: a delivery to a mission, an auto start for an Issue until its tab opens, an auto mission
 * that waits for the session of its harness, or a resume of a lost mission.
 */
const pending = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("delivery"), mission: missionId }),
  z.strictObject({ kind: z.literal("start"), issue: z.string() }),
  z.strictObject({ kind: z.literal("session"), mission: missionId }),
  z.strictObject({ kind: z.literal("resume"), mission: missionId }),
]);

export type Pending = z.output<typeof pending>;

/** The line that a telemetry process writes on each connection after the identity line when it starts to stop: the steps that it waits for. */
const stopLine = z.strictObject({ waits: z.array(pending) });

/**
 * A connection to the socket of telemetry. `identity` is undefined when the process writes no identity line, for example a process of
 * an older build. `waits` gives the steps that the process waits for when it starts to stop, or undefined when the connection closes
 * first, for example for a process of an older build. `closed` ends when the process stops, or when `end` ends the connection.
 */
export type Connection = { readonly identity: Identity | undefined; readonly waits: Promise<readonly Pending[] | undefined>; readonly closed: Promise<void>; end(): void };

/** What a telemetry process that has its socket can do: tell each connection the steps that its stop waits for. */
type Claim = { stops(waits: readonly Pending[]): void };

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
 * Connects to the socket of the telemetry of the database file, and reads the identity line of the process, and later the line of its
 * stop. Gives undefined when no process listens, or when the connection closes before the identity line.
 */
export async function connectTelemetry(databaseFile: string): Promise<Connection | undefined> {
  const closed = Promise.withResolvers<void>();
  const said = Promise.withResolvers<string | undefined>();
  const waits = Promise.withResolvers<readonly Pending[] | undefined>();
  const lines: string[] = [];
  let text = "";
  let socket: Awaited<ReturnType<typeof Bun.connect>>;
  try {
    socket = await Bun.connect({
      unix: socketOf(databaseFile),
      socket: {
        data(_, data) {
          text += data.toString();
          for (let end = text.indexOf("\n"); end !== -1; end = text.indexOf("\n")) {
            lines.push(text.slice(0, end));
            text = text.slice(end + 1);
          }
          const [identity, stop] = lines;
          if (identity !== undefined) said.resolve(identity);
          if (stop !== undefined) waits.resolve(parseLine(stopLine, stop)?.waits);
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
  return line === undefined ? undefined : { identity: parseLine(identityLine, line), waits: waits.promise, closed: closed.promise, end: () => socket.end() };
}

/**
 * Listens on the socket of the telemetry of the database, so that one process runs for each database file. The process writes its
 * identity line on each connection, and after `stops` the line of its stop, also on each later connection. Gives undefined when another
 * process listens there. A process that stopped can leave its socket file, so the claim removes a file where no process answers. The
 * claim holds the write lock of the database, so two processes that start at the same time take turns, and the second one finds the first.
 */
export async function claim(db: Database): Promise<Claim | undefined> {
  const socket = socketOf(db.filename);
  const said = [`${JSON.stringify({ pid: process.pid, build } satisfies Identity)}\n`];
  const clients = new Set<{ write(text: string): number }>();
  const listen = () => {
    Bun.listen({
      unix: socket,
      socket: {
        open(client) {
          clients.add(client);
          for (const line of said) client.write(line);
        },
        close(client) {
          clients.delete(client);
        },
        data() {},
      },
    });
    return {
      stops(waits: readonly Pending[]) {
        const line = `${JSON.stringify({ waits })}\n`;
        said.push(line);
        for (const client of clients) client.write(line);
      },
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
