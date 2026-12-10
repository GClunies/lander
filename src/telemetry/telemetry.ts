import { rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { watchDatabase } from "../core/database.ts";
import { connectGitHub, ghToken, RateLimited } from "./github.ts";
import type { Control } from "./mission.ts";
import { pollPullRequests } from "./pull-request.ts";
import { notifyMacOS } from "./notify.ts";
import { superviseMissions } from "./supervise.ts";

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

/**
 * The `lander telemetry` process. It polls GitHub until it stops, writes each fact and each signal to the database, and delivers
 * each new signal to its mission. It reads the missions again after each poll and after each commit of another process, for example
 * a mission start on the board. One process runs for each database file: it listens on the socket `telemetry.sock` next to the file.
 */
export async function runTelemetry(control: Control): Promise<void> {
  const { db } = control;
  const listener = await claim(join(dirname(db.filename), "telemetry.sock"));
  if (listener === undefined) {
    console.log("Telemetry runs already.");
    return;
  }
  const github = connectGitHub(ghToken, fetch, Date.now);
  const warn = (message: string) => console.warn(`warning: ${message}`);
  console.log(`Telemetry runs. It polls GitHub every ${interval / 1000} seconds.`);
  const notify = { macos: notifyMacOS, none: undefined }[control.config.notifications.channel];
  const missions = superviseMissions(control, warn, notify);
  missions.reconcile();
  watchDatabase(db, missions.reconcile);
  for (;;) {
    try {
      await pollPullRequests(db, github, warn, Date.now);
      missions.reconcile();
      await Bun.sleep(interval);
    } catch (error) {
      if (!(error instanceof RateLimited)) throw error;
      warn(error.message);
      await Bun.sleep(error.until - Date.now());
    }
  }
}
