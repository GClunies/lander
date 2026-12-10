import type { Database } from "bun:sqlite";
import { rmSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Config } from "../core/config/load.ts";
import { connectGitHub, ghToken, RateLimited } from "./github.ts";
import { pollIssues } from "./issues.ts";
import { connectLinear, linearToken } from "./linear.ts";
import { pollPullRequests } from "./pull-request.ts";

/** The time between two polls. GitHub asks for a poll on a fixed schedule, only as often as the work needs. */
const interval = 60_000;

function isAddressInUse(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "EADDRINUSE";
}

/** The socket of telemetry, next to the database file. */
function socketOf(databaseFile: string): string {
  return join(dirname(databaseFile), "telemetry.sock");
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

/** Listens on the socket of telemetry, so that one process runs. Gives undefined when another process listens there. */
async function claim(socket: string) {
  const listen = () => Bun.listen({ unix: socket, socket: { data() {} } });
  try {
    return listen();
  } catch (error) {
    if (!isAddressInUse(error)) throw error;
  }
  if (await answers(socket)) return undefined;
  rmSync(socket);
  return listen();
}

/**
 * The `lander telemetry` process. It polls GitHub and Linear until it stops, and writes each fact and each signal to
 * the database: first the Issues of each Repo of the config, and then the PRs. One process runs for each database
 * file: it listens on the socket `telemetry.sock` next to the file.
 */
export async function runTelemetry(db: Database, config: Config): Promise<void> {
  const listener = await claim(socketOf(db.filename));
  if (listener === undefined) {
    console.log("Telemetry runs already.");
    return;
  }
  const github = connectGitHub(ghToken, fetch, Date.now);
  const linear = connectLinear(linearToken, Date.now);
  const warn = (message: string) => console.warn(`warning: ${message}`);
  console.log(`Telemetry runs. It polls GitHub and Linear every ${interval / 1000} seconds.`);
  for (;;) {
    try {
      await pollIssues(db, { github, linear }, config.repos, warn, Date.now);
      await pollPullRequests(db, github, warn, Date.now);
      await Bun.sleep(interval);
    } catch (error) {
      if (!(error instanceof RateLimited)) throw error;
      warn(error.message);
      await Bun.sleep(error.until - Date.now());
    }
  }
}
