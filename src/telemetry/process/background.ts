import type { Subprocess } from "bun";
import { closeSync, openSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { build } from "./build.ts";
import { type Connection, connectTelemetry } from "./socket.ts";

/** The log of telemetry, next to the database file. The telemetry that the board starts writes its output and its warnings there. */
export function logOf(databaseFile: string): string {
  return join(dirname(databaseFile), "telemetry.log");
}

/** The most bytes of the log. */
const logLimit = 1_000_000;

/** Keeps the log under its limit: a longer log keeps only its newer half, from the start of a line. */
export function trimLog(log: string): void {
  const size = statSync(log, { throwIfNoEntry: false })?.size ?? 0;
  if (size <= logLimit) return;
  const newer = readFileSync(log).subarray(size - logLimit / 2);
  writeFileSync(log, newer.subarray(newer.indexOf("\n") + 1));
}

/**
 * Coalesces the warnings of telemetry by poll, so a failure that each poll repeats writes no line per poll to the log. `warn` gives a
 * message to `write` at once, unless the poll before gave the same message. `endPoll` ends a poll: for each message that later polls
 * repeated and that this poll did not give, it writes one line with the number of polls that repeated it. A warning between two polls,
 * for example of a delivery to an agent, counts in the poll after it.
 */
export function pollWarnings(write: (message: string) => void): { readonly warn: (message: string) => void; readonly endPoll: () => void } {
  /** The number of polls after its first that repeated each message, for the poll before and for the poll that runs. */
  let before = new Map<string, number>();
  let now = new Map<string, number>();
  return {
    warn(message) {
      if (now.has(message)) return;
      const repeats = before.get(message);
      now.set(message, repeats === undefined ? 0 : repeats + 1);
      if (repeats === undefined) write(message);
    },
    endPoll() {
      for (const [message, repeats] of before) {
        if (repeats > 0 && !now.has(message)) write(`stopped after ${repeats} more ${repeats === 1 ? "poll" : "polls"}: ${message}`);
      }
      before = now;
      now = new Map();
    },
  };
}

/** Telemetry as the board sees it. */
export type TelemetryState =
  /** The board has no answer from the socket yet: when it opens, and while a start of the board runs. */
  | { readonly kind: "waiting" }
  /** Telemetry of this build runs. */
  | { readonly kind: "runs" }
  /** The board stops telemetry of another build, and then starts telemetry of this build. */
  | { readonly kind: "restarting" }
  /** Telemetry of another build runs, so it does not run the code of this binary, and the board could not stop it. */
  | { readonly kind: "other-build" }
  /** Telemetry does not run, and the board does not start it again. `reason` is the exit code or the signal of the last start, or the error of a start. */
  | { readonly kind: "failed"; readonly reason: string; readonly log: string };

/** Calls `onState` with each new state of telemetry, and gives the function that ends the watch. */
export type TelemetryWatch = (onState: (state: TelemetryState) => void) => () => void;

/**
 * Starts the command of telemetry with no terminal: in a new session, with no input, and with its output and its warnings at the end
 * of the log. So the process keeps running after the board quits, and after the terminal of the board closes.
 */
function startTelemetry(databaseFile: string, command: readonly string[]): Subprocess {
  const log = openSync(logOf(databaseFile), "a");
  try {
    const child = Bun.spawn([...command], { cwd: dirname(databaseFile), stdin: "ignore", stdout: log, stderr: log, detached: true });
    child.unref();
    return child;
  } finally {
    closeSync(log);
  }
}

/** Why the process of a start stopped. A process that exits with 0 stopped cleanly, or found another telemetry process that stopped later. */
async function reasonOf(child: Subprocess): Promise<string> {
  const code = await child.exited;
  if (child.signalCode !== null) return `signal ${child.signalCode}`;
  return code === 0 ? "it stopped" : `exit code ${code}`;
}

/**
 * Watches the telemetry of the database file for the board. When no process answers on the socket, the board starts `command`, the
 * telemetry of its own binary. The board keeps one connection to the socket, and the connection closes when telemetry stops. Then the
 * board asks the socket again, and it starts telemetry again one time when no process answers. The socket claim of telemetry decides
 * which process runs, so two boards that start at the same time give one process. When telemetry of another build answers, the board
 * sends SIGTERM to it one time, so that it stops cleanly, and then the board starts telemetry of its own build.
 */
export function watchTelemetry(databaseFile: string, command: readonly string[]): TelemetryWatch {
  return (onState) => {
    let watching = true;
    let connection: Connection | undefined;
    /** Whether the board sent the stop to telemetry of another build. */
    let restarted = false;
    const show = (state: TelemetryState) => {
      if (watching) onState(state);
    };

    /** Waits until a process answers on the socket, or until the process of the start exits. */
    async function answerOf(child: Subprocess): Promise<Connection | undefined> {
      for (;;) {
        const found = await connectTelemetry(databaseFile);
        if (found !== undefined || child.exitCode !== null || child.signalCode !== null || !watching) return found;
        await Bun.sleep(100);
      }
    }

    /**
     * Sends the stop to the telemetry of another build of the connection, one time. Gives false when the board sent it before, when the
     * process gives no process ID, or when the signal cannot reach the process.
     */
    function restart({ identity }: Connection): boolean {
      if (restarted || identity === undefined) return false;
      try {
        process.kill(identity.pid, "SIGTERM");
      } catch {
        // The process stopped already, or the board may not send a signal to it.
        return false;
      }
      restarted = true;
      return true;
    }

    /**
     * Shows the telemetry of each process that answers on the socket, one after the other, until no process answers. A connection
     * that comes after the end of the watch ends at once.
     */
    async function watchWhileRuns(answer: Connection | undefined): Promise<void> {
      while (answer !== undefined) {
        connection = answer;
        if (!watching) return answer.end();
        if (answer.identity?.build === build) show({ kind: "runs" });
        else show(restart(answer) ? { kind: "restarting" } : { kind: "other-build" });
        await answer.closed;
        answer = watching ? await connectTelemetry(databaseFile) : undefined;
      }
    }

    async function follow(): Promise<void> {
      const first = await connectTelemetry(databaseFile);
      await watchWhileRuns(first);
      // The board starts telemetry when it does not run when the board opens or after the board stopped telemetry of another build,
      // and one time again after telemetry stops.
      for (let starts = first === undefined || restarted ? 2 : 1; starts > 0 && watching; starts -= 1) {
        show({ kind: "waiting" });
        const child = startTelemetry(databaseFile, command);
        await watchWhileRuns(await answerOf(child));
        if (watching && starts === 1) show({ kind: "failed", reason: await reasonOf(child), log: logOf(databaseFile) });
      }
    }

    follow().catch((error: Error) => show({ kind: "failed", reason: error.message, log: logOf(databaseFile) }));
    return () => {
      watching = false;
      connection?.end();
    };
  };
}
