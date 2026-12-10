import { mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { openDatabase } from "../core/database.ts";
import { connectGitHub, ghToken, RateLimited } from "./github.ts";
import { pollPullRequests } from "./pull-request.ts";

/** The time between two polls. GitHub asks for a poll on a fixed schedule, only as often as the work needs. */
const interval = 60_000;

function isAddressInUse(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "EADDRINUSE";
}

/** Listens on the socket of telemetry, so that one process runs. Gives undefined when another process listens there. */
async function claim(socket: string) {
  const listen = () => Bun.listen({ unix: socket, socket: { data() {} } });
  try {
    return listen();
  } catch (error) {
    if (!isAddressInUse(error)) throw error;
  }
  try {
    (await Bun.connect({ unix: socket, socket: { data() {} } })).end();
    return undefined;
  } catch {
    // No process answers, so the socket file is left from a process that stopped.
  }
  rmSync(socket);
  return listen();
}

/** The `lander telemetry` process. It polls GitHub until it stops, and writes each fact and each signal to the database. */
export async function runTelemetry(paths: { database: string; socket: string }): Promise<void> {
  mkdirSync(dirname(paths.socket), { recursive: true });
  const listener = await claim(paths.socket);
  if (listener === undefined) {
    console.log("Telemetry runs already.");
    return;
  }
  const db = openDatabase(paths.database);
  const github = connectGitHub(ghToken, fetch, Date.now);
  const warn = (message: string) => console.warn(`warning: ${message}`);
  console.log(`Telemetry runs. It polls GitHub every ${interval / 1000} seconds.`);
  for (;;) {
    try {
      await pollPullRequests(db, github, warn, Date.now);
      await Bun.sleep(interval);
    } catch (error) {
      if (!(error instanceof RateLimited)) throw error;
      warn(error.message);
      await Bun.sleep(error.until - Date.now());
    }
  }
}
