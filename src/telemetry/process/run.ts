import { followConfig, userConfigFile } from "../../core/config/load.ts";
import { watchDatabase } from "../../core/database.ts";
import { rexSessionOf } from "../../core/config/user-file.ts";
import type { RexBlockId } from "../../harness/contract.ts";
import { closeEmptySessions, closeTab, rexFound, rexSearch } from "../../harness/rex.ts";
import { connectGitHub, RateLimited } from "../github.ts";
import type { Control } from "../agent.ts";
import type { Notification } from "../notify.ts";
import { linkBranchPullRequests, pollPullRequests } from "../pull-request/pull-request.ts";
import { pollReviewQueue } from "../review/poll.ts";
import { pollRungs } from "../rungs.ts";
import { endAbandonedAgents } from "../end.ts";
import { superviseAgents } from "../supervise.ts";
import { pollIssues } from "../tracker/issues.ts";
import { connectLinear, linearToken } from "../tracker/linear.ts";
import { connectOptionReads, pollOptions } from "../tracker/options.ts";
import { connectWriters, inTurn, oneAtATime, writeTrackers } from "../tracker/write.ts";
import { type FailedRead, logOf, pollWarnings, trimLog } from "./background.ts";
import { version } from "./build.ts";
import { followReleases } from "./release.ts";
import { claim, noRexNotice } from "./socket.ts";
import { exitOnStop } from "./stop.ts";

/** The time between two polls. GitHub asks for a poll on a fixed schedule, only as often as the work needs. */
const interval = 60_000;

/** The longest time that a stop waits for the deliveries and the resumes that run. A delivery takes some seconds. */
const stopLimit = 30_000;

/**
 * The `lander telemetry` process. It polls GitHub and Linear until it stops, writes each fact and each signal to the database:
 * first the Issues of each Repo of the config with their PRs, then the values that a user can pick for each source of the config, then the PRs of the branch of each request, then the facts
 * of each PR, then, when no read of Issues or PRs failed, it ends each agent whose Issues closed or were deleted with no PR of the agent, and then the rungs of each merged Issue or request. Then it derives the writes of the stage, the `status` of each rung where
 * a merge commit got live on its Issue and the close of each landed Issue, and sends each pending write.
 * It delivers each new signal to its agent, and it reads the agents again and sends the pending writes after each poll and after each
 * commit of another process, for example an agent start or a write of the user on the board. A send that settles a move of a Linear Issue
 * ends the wait for the next poll, so the poll writes the moved Issue at once. Before each poll, it reads `config.toml` again when the file changed, so a Repo that
 * the setup adds gets polled with no restart. One process runs for each database file: it listens on the socket `telemetry.sock` next
 * to the file. Before each poll, it keeps `telemetry.log` under its limit, because the telemetry that the board starts writes there.
 * After each poll, after each commit of another process, and after each tab that it closes, it closes each empty Rex session of a Repo of
 * the config, one check at a time.
 * Each warning of the process, of a poll, of the agents, of the config, or of the check for a release, goes through one `pollWarnings`, so a warning that repeats is
 * written once, and once more when it stops. Each failed read of GitHub or Linear of a poll goes there too, and the socket tells each
 * connection the reads that keep failing and the agents whose resume by the process ended. It finds rex one time at its start, and tells
 * each connection whether it found it. When it found no rex, it writes one warning for it, and watches and resumes no agent. Beside the
 * polls, the check of `followReleases` reads the latest release of Lander with no sign-in every `release_check_minutes` of the config that
 * the polls read last, and the socket tells each connection the newer release; a source build makes no check.
 * On SIGTERM or SIGINT, it starts no new poll, no new delivery, and no new resume, kills each command of a rung that runs, tells each
 * connection to the socket what it waits for, and exits when each step that runs ends.
 * When a newer build of Lander migrates the database, it writes the error and exits at once with 1.
 */
export async function runTelemetry(start: Control): Promise<void> {
  const { db } = start;
  const found = rexFound();
  const claimed = await claim(db, found);
  if (claimed === undefined) {
    console.log("Telemetry runs already.");
    return;
  }
  const { github } = start;
  const linear = connectLinear(linearToken, Date.now);
  const writers = connectWriters(github, linear);
  const optionReads = connectOptionReads(github, linear);
  const { warn, failed, endPoll, retryPoll, check } = pollWarnings((message) => console.warn(`warning: ${message}`), claimed.failing, Date.now);
  if (!found) warn(`${noRexNotice} ${rexSearch}`);
  const configNow = await followConfig(userConfigFile(start.home), (error) => warn(`${error.message} Telemetry keeps the config before the change.`));
  let config = await configNow();
  // The board prints each alert in its Rex tab, and Rex shows it as a notification of macOS, because telemetry has no terminal.
  const channels = {
    macos: (notification: Notification) => {
      if (!claimed.alert(notification)) console.log(`No board is open, so Lander sent no notification: ${notification.title}.`);
    },
    none: () => undefined,
  };
  const notify = (notification: Notification) => channels[config.notifications.channel](notification);
  // One check at a time, so two checks never kill one session twice. A process with no rex has its one warning already.
  const closeEmpty = oneAtATime(async () => {
    if (found) await closeEmptySessions(config.repos.map(rexSessionOf)).catch((error: unknown) => warn(`Lander could not close the empty Rex sessions of the Repos. ${String(error)}`));
  });
  const close = async (block: RexBlockId) => {
    await closeTab(block);
    void closeEmpty();
  };
  const agents = superviseAgents({ ...start, config }, warn, notify, found, claimed.resumed, close);
  // The abort of the stop kills each command of a rung that runs, so no command outlives telemetry or its time limit.
  const stop = new AbortController();
  exitOnStop(() => {
    stop.abort();
    const { pending, ended } = agents.stop();
    claimed.stops(pending);
    return ended;
  }, stopLimit);
  console.log(`Telemetry runs. It polls GitHub and Linear every ${interval / 1000} seconds.`);
  void followReleases(version, connectGitHub(null, fetch, Date.now), () => config.release_check_minutes, claimed.release, check);
  const poll = { db, github, warn, now: Date.now };
  // The read of the Issues and the sends take turns, so an older read of an Issue never commits after a send confirmed a newer value.
  const turns = inTurn();
  // A settled move asks for the next poll at once, and ends the wait when the loop waits for it.
  let moved = false;
  let wake: () => void = () => undefined;
  const sendWrites = oneAtATime(async () => {
    if (await turns(() => writeTrackers(poll, writers, config))) {
      moved = true;
      wake();
    }
  });
  agents.reconcile();
  watchDatabase(
    db,
    () => {
      agents.reconcile();
      void closeEmpty();
      if (!stop.signal.aborted) void sendWrites();
    },
    (error) => {
      // A clean stop would finish the deliveries and the resumes that run, and they would run the SQL of this build on the new schema.
      console.error(error.message);
      process.exit(1);
    },
  );
  while (!stop.signal.aborted) {
    try {
      trimLog(logOf(db.filename));
      const next = await configNow();
      if (next !== config) {
        config = next;
        agents.configure(config);
      }
      moved = false;
      let readFailed = false;
      const failedRead = (failure: FailedRead) => {
        readFailed ||= failure.read === "Issues" || failure.read === "PRs";
        failed(failure);
      };
      await turns(() => pollIssues(db, { github, linear }, config.repos, failedRead, Date.now));
      await pollOptions(db, optionReads, config.repos, failed);
      await linkBranchPullRequests(db, github, config.repos, failedRead, Date.now);
      await pollPullRequests(db, github, failedRead, Date.now);
      // After the reads of the PRs, so a PR that the agent opened in this poll keeps the agent.
      await endAbandonedAgents({ ...start, config }, readFailed, close, notify, warn);
      await pollReviewQueue(db, github, config.review_queue, config.repos, failed);
      await pollRungs(db, github, config, failed, Date.now, stop.signal);
      await sendWrites();
      await closeEmpty();
      endPoll();
      agents.reconcile();
      if (!moved) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, interval);
          wake = () => {
            clearTimeout(timer);
            resolve();
          };
        });
      }
    } catch (error) {
      if (!(error instanceof RateLimited)) throw error;
      warn(error.message);
      await closeEmpty();
      retryPoll();
      await Bun.sleep(error.until - Date.now());
    }
  }
}
