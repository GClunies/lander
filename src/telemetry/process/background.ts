import type { Subprocess } from "bun";
import { closeSync, openSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { GitHubError } from "../github.ts";
import type { Notification } from "../notify.ts";
import { type LinearRequestError, LinearRateLimited } from "../tracker/linear.ts";
import { build } from "./build.ts";
import type { Release } from "./release.ts";
import { type Connection, connectTelemetry, type FailingRead, type Resumed } from "./socket.ts";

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

/** A read of a poll that failed: its Tracker, its source, and what it reads, as `FailingRead` names them, and the error of the read. */
export type FailedRead = Pick<FailingRead, "tracker" | "source" | "read"> & { readonly error: GitHubError | LinearRequestError };

/**
 * Coalesces the warnings of telemetry by poll, so a failure that each poll repeats writes no line per poll to the log. `warn` gives a
 * message to `write` at once, unless the poll before gave the same message. `endPoll` ends a poll: for each message that later polls
 * repeated and that this poll did not give, it writes one line with the number of polls that repeated it. A warning between two polls,
 * for example of a delivery to an agent, counts in the poll after it.
 *
 * `failed` warns with the message of the error of a read, and keeps the read, unless a rate limit of Linear stopped it: a rate limit is a
 * wait, and not a failure. At `endPoll`, the reads that keep failing are each read, by its Tracker, its source in any case, and what it
 * reads, that failed in this poll and in the poll before, with the first line of the problem and the kind of its first failure in this
 * poll, and the time of `now` at the first failure of the run. So a read whose kind changes keeps the time of its run, and gives the newest
 * kind. `onFailing` gets them when they changed. `retryPoll` starts a poll again that a GitHub rate limit stopped: its warnings keep
 * counting in the poll, and its failed reads do not, because the poll reads each one again.
 *
 * `check` takes the warnings of the check for a newer release, which reads beside the polls at a time of its own, so its warnings count
 * by its reads and not by polls: its `warn` gives a message to `write` unless the read before gave the same message, and its `worked`,
 * as a new message does, ends the run of failures with one line with the number of reads that repeated the message.
 */
export function pollWarnings(
  write: (message: string) => void,
  onFailing: (failing: readonly FailingRead[]) => void,
  now: () => number,
): {
  readonly warn: (message: string) => void;
  readonly failed: (failure: FailedRead) => void;
  readonly endPoll: () => void;
  readonly retryPoll: () => void;
  readonly check: { readonly warn: (message: string) => void; readonly worked: () => void };
} {
  /** The number of polls after its first that repeated each message, for the poll before and for the poll that runs. */
  let before = new Map<string, number>();
  let current = new Map<string, number>();
  /** The time of the first failure of the run of failures of each read that failed in the poll before. */
  let runs = new Map<string, number>();
  /** The first failure of each read in the poll that runs, with its time. */
  let failures = new Map<string, Omit<FailingRead, "since"> & { at: number }>();
  /** The reads that keep failing that `onFailing` got last. */
  let failing: readonly FailingRead[] = [];
  const warn = (message: string) => {
    if (current.has(message)) return;
    const repeats = before.get(message);
    current.set(message, repeats === undefined ? 0 : repeats + 1);
    if (repeats === undefined) write(message);
  };
  /** The message of the run of failures of the check, and the number of reads after its first that repeated it. */
  let checkRun: { message: string; repeats: number } | undefined;
  const checkWorked = () => {
    if (checkRun !== undefined && checkRun.repeats > 0) write(`stopped after ${checkRun.repeats} more ${checkRun.repeats === 1 ? "read" : "reads"}: ${checkRun.message}`);
    checkRun = undefined;
  };
  return {
    warn,
    check: {
      warn(message) {
        if (checkRun?.message === message) {
          checkRun.repeats += 1;
          return;
        }
        checkWorked();
        checkRun = { message, repeats: 0 };
        write(message);
      },
      worked: checkWorked,
    },
    failed({ tracker, source, read, error }) {
      warn(error.message);
      if (error instanceof LinearRateLimited) return;
      const key = JSON.stringify([tracker, source.toLowerCase(), read]);
      const [problem = ""] = error.problem.split("\n", 1);
      if (!failures.has(key)) failures.set(key, { tracker, source, read, problem, kind: error.kind, at: now() });
    },
    retryPoll() {
      failures = new Map();
    },
    endPoll() {
      for (const [message, repeats] of before) {
        if (repeats > 0 && !current.has(message)) write(`stopped after ${repeats} more ${repeats === 1 ? "poll" : "polls"}: ${message}`);
      }
      before = current;
      current = new Map();
      const next = new Map<string, number>();
      const lasting: FailingRead[] = [];
      for (const [key, { at, ...failure }] of failures) {
        const since = runs.get(key);
        next.set(key, since ?? at);
        if (since !== undefined) lasting.push({ ...failure, since });
      }
      runs = next;
      failures = new Map();
      if (Bun.deepEquals(lasting, failing)) return;
      failing = lasting;
      onFailing(failing);
    },
  };
}

/** Telemetry as the board sees it. */
export type TelemetryState =
  /** The board has no answer from the socket yet: when it opens, and while a start of the board runs. */
  | { readonly kind: "waiting" }
  /**
   * Telemetry of this build runs. `failing` holds each read of its polls that keeps failing, `rexFound` whether it found rex at its start,
   * `resumed` each resume by telemetry that ended, and `release` the release of Lander that is newer than this build, or null.
   */
  | {
      readonly kind: "runs";
      readonly failing: readonly FailingRead[];
      readonly rexFound: boolean;
      readonly resumed: readonly Resumed[];
      readonly release: Release | null;
    }
  /** The board stops telemetry of another build, and then starts telemetry of this build. */
  | { readonly kind: "restarting" }
  /** Telemetry of another build runs, so it does not run the code of this binary, and the board could not stop it. */
  | { readonly kind: "other-build" }
  /** Telemetry does not run, and the board does not start it again. `reason` is the exit code or the signal of the last start, or the error of a start. */
  | { readonly kind: "failed"; readonly reason: string; readonly log: string };

/**
 * Calls `onState` with each new state of telemetry, and gives the function that ends the watch. With `onAlert`, the watch is the board:
 * it calls `onAlert` with each alert that telemetry of this build sends.
 */
export type TelemetryWatch = (onState: (state: TelemetryState) => void, onAlert?: (notification: Notification) => void) => () => void;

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
 * which process runs, so two starts at the same time, for example of the board and of `lander issue`, give one process. When telemetry of another build answers, the board
 * sends SIGTERM to it one time, so that it stops cleanly, and then the board starts telemetry of its own build. Telemetry of this build
 * runs from its first line of its state, and each change of that line gives a new state.
 */
export function watchTelemetry(databaseFile: string, command: readonly string[]): TelemetryWatch {
  return (onState, onAlert) => {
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
        if (answer.identity?.build === build) {
          answer.watchState((state) => show({ kind: "runs", ...state }));
          if (onAlert !== undefined) answer.watchAlerts(onAlert);
        } else show(restart(answer) ? { kind: "restarting" } : { kind: "other-build" });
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
