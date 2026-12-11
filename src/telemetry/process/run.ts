import { followConfig, userConfigFile } from "../../core/config/load.ts";
import { watchDatabase } from "../../core/database.ts";
import { connectGitHub, ghToken, RateLimited } from "../github.ts";
import type { Control } from "../mission.ts";
import { type Notification, notifyMacOS } from "../notify.ts";
import { linkBranchPullRequests, pollPullRequests } from "../pull-request.ts";
import { pollReviewQueue } from "../review/poll.ts";
import { pollRungs } from "../rungs.ts";
import { superviseMissions } from "../supervise.ts";
import { closeLanded, connectClosers } from "../tracker/close.ts";
import { pollIssues } from "../tracker/issues.ts";
import { connectLinear, linearToken } from "../tracker/linear.ts";
import { logOf, trimLog } from "./background.ts";
import { claim } from "./socket.ts";

/** The time between two polls. GitHub asks for a poll on a fixed schedule, only as often as the work needs. */
const interval = 60_000;

/**
 * The `lander telemetry` process. It polls GitHub and Linear until it stops, writes each fact and each signal to the database:
 * first the Issues of each Repo of the config with their PRs, then the PRs of the branch of each payload with no Issue, then the facts
 * of each PR, and then the rungs of each merged payload. Then it closes the Issue of each landed payload that its Tracker did not close.
 * It delivers each new signal to its mission, and it reads the missions again after each poll and after each commit of another
 * process, for example a mission start on the board. Before each poll, it reads `config.toml` again when the file changed, so a Repo that
 * the setup adds gets polled with no restart. One process runs for each database file: it listens on the socket `telemetry.sock` next
 * to the file. Before each poll, it keeps `telemetry.log` under its limit, because the telemetry that the board starts writes there.
 */
export async function runTelemetry(start: Control): Promise<void> {
  const { db } = start;
  const listener = await claim(db);
  if (listener === undefined) {
    console.log("Telemetry runs already.");
    return;
  }
  const github = connectGitHub(ghToken, fetch, Date.now);
  const linear = connectLinear(linearToken, Date.now);
  const closers = connectClosers(github, linear);
  const warn = (message: string) => console.warn(`warning: ${message}`);
  const configNow = await followConfig(userConfigFile(start.home), (error) => warn(`${error.message} Telemetry keeps the config before the change.`));
  let config = await configNow();
  console.log(`Telemetry runs. It polls GitHub and Linear every ${interval / 1000} seconds.`);
  const channels = { macos: notifyMacOS, none: async () => undefined };
  const notify = (notification: Notification) => channels[config.notifications.channel](notification);
  const missions = superviseMissions({ ...start, config }, warn, notify);
  missions.reconcile();
  watchDatabase(db, missions.reconcile);
  for (;;) {
    try {
      trimLog(logOf(db.filename));
      const next = await configNow();
      if (next !== config) {
        config = next;
        missions.configure(config);
      }
      await pollIssues(db, { github, linear }, config.repos, warn, Date.now);
      await linkBranchPullRequests(db, github, config.repos, warn, Date.now);
      await pollPullRequests(db, github, warn, Date.now);
      await pollReviewQueue(db, github, config.review_queue, config.repos.flatMap((repo) => repo.github), warn);
      await pollRungs(db, github, config, warn, Date.now);
      await closeLanded(db, closers, warn, Date.now);
      missions.reconcile();
      await Bun.sleep(interval);
    } catch (error) {
      if (!(error instanceof RateLimited)) throw error;
      warn(error.message);
      await Bun.sleep(error.until - Date.now());
    }
  }
}
