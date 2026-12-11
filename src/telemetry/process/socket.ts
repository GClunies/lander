import type { Database } from "bun:sqlite";
import { rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { build } from "./build.ts";

/** The line that a telemetry process writes on each connection to its socket: its process ID, and the build of its binary. */
const identityLine = z.strictObject({ pid: z.number().int().positive(), build: z.string() });

type Identity = z.output<typeof identityLine>;

/**
 * A connection to the socket of telemetry. `identity` is undefined when the process writes no identity line, for example a process of
 * an older build. `closed` ends when the process stops, or when `end` ends the connection.
 */
export type Connection = { readonly identity: Identity | undefined; readonly closed: Promise<void>; end(): void };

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

function parseIdentity(line: string): Identity | undefined {
  try {
    const parsed = identityLine.safeParse(JSON.parse(line));
    return parsed.success ? parsed.data : undefined;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return undefined;
  }
}

/**
 * Connects to the socket of the telemetry of the database file, and reads the identity line of the process. Gives undefined when no
 * process listens, or when the connection closes before the line.
 */
export async function connectTelemetry(databaseFile: string): Promise<Connection | undefined> {
  const closed = Promise.withResolvers<void>();
  const said = Promise.withResolvers<string | undefined>();
  let text = "";
  let socket: Awaited<ReturnType<typeof Bun.connect>>;
  try {
    socket = await Bun.connect({
      unix: socketOf(databaseFile),
      socket: {
        data(_, data) {
          text += data.toString();
          if (text.includes("\n")) said.resolve(text.slice(0, text.indexOf("\n")));
        },
        close() {
          said.resolve(undefined);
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
  return line === undefined ? undefined : { identity: parseIdentity(line), closed: closed.promise, end: () => socket.end() };
}

/**
 * Listens on the socket of the telemetry of the database, so that one process runs for each database file. The process writes its
 * identity line on each connection. Gives undefined when another process listens there. A process that stopped can leave its socket
 * file, so the claim removes a file where no process answers. The claim holds the write lock of the database, so two processes that
 * start at the same time take turns, and the second one finds the first.
 */
export async function claim(db: Database) {
  const socket = socketOf(db.filename);
  const identity = `${JSON.stringify({ pid: process.pid, build } satisfies Identity)}\n`;
  const listen = () =>
    Bun.listen({
      unix: socket,
      socket: {
        open(client) {
          client.write(identity);
        },
        data() {},
      },
    });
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
