import type { Database } from "bun:sqlite";
import { rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";

function isAddressInUse(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "EADDRINUSE";
}

/** Whether a process listens on the socket. */
export async function answers(socket: string): Promise<boolean> {
  try {
    (await Bun.connect({ unix: socket, socket: { data() {} } })).end();
    return true;
  } catch {
    // No process listens: the socket file does not exist, or a process that stopped left it.
    return false;
  }
}

/**
 * Listens on the socket with `handlers`, so that one process listens there for each database, and gives the listener, or undefined
 * when another process listens there. A process that stopped can leave its socket file, so the claim removes a file where no process
 * answers. The claim holds the write lock of the database, so two processes that start at the same time take turns, and the second one
 * finds the first. The kernel closes the listener when the process exits or calls `execve`, so the next claim finds only the file.
 */
export async function claimSocket(db: Database, socket: string, handlers: Bun.SocketHandler<undefined>): Promise<Bun.UnixSocketListener<undefined> | undefined> {
  const listen = () => Bun.listen({ unix: socket, socket: handlers });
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

/** The line that the board writes on each connection to its socket. A board of a later build can say more, and a refusal needs only the process ID. */
const pidLine = z.object({ pid: z.number().int().positive() });

/** Gives the function that takes each chunk of a socket, and calls `onLine` with each whole line, with no newline, in order. */
export function lineReader(onLine: (line: string) => void): (data: Uint8Array) => void {
  // A line can come in more than one chunk, and a chunk can end inside a character, so the decoder keeps the bytes of a cut character.
  const decoder = new TextDecoder();
  let text = "";
  return (data) => {
    text += decoder.decode(data, { stream: true });
    for (let end = text.indexOf("\n"); end !== -1; end = text.indexOf("\n")) {
      const line = text.slice(0, end);
      text = text.slice(end + 1);
      onLine(line);
    }
  };
}

/** The process ID in the line of the board that listens on the socket, or undefined when no board answers. */
async function pidOf(socket: string): Promise<number | undefined> {
  const line = Promise.withResolvers<string | undefined>();
  const read = lineReader(line.resolve);
  const connection = await Bun.connect({
    unix: socket,
    socket: {
      data: (_, data) => read(data),
      close: () => line.resolve(undefined),
    },
  }).catch(() => undefined);
  if (connection === undefined) return undefined;
  const said = await line.promise;
  connection.end();
  return said === undefined ? undefined : pidLine.parse(JSON.parse(said)).pid;
}

/**
 * Claims `board.sock` next to the database file, so that one board runs for each database file. Gives undefined when this process has
 * the claim, which it holds until it exits, and gives the process ID of the board that runs already when another process has it.
 */
export async function claimBoard(db: Database): Promise<number | undefined> {
  const socket = join(dirname(db.filename), "board.sock");
  const line = `${JSON.stringify({ pid: process.pid })}\n`;
  for (;;) {
    const listener = await claimSocket(db, socket, { open: (client) => void client.write(line), data() {} });
    if (listener !== undefined) {
      // The listener keeps no process running, so the board still exits when it quits.
      listener.unref();
      return undefined;
    }
    const pid = await pidOf(socket);
    // A board that stops between the claim and the read gives no line, so the claim runs again.
    if (pid !== undefined) return pid;
  }
}
