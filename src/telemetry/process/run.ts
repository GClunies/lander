import { followConfig, userConfigFile } from "../../core/config/load.ts";
import { watchDatabase } from "../../core/database.ts";
import { rexSessionOf } from "../../core/config/user-file.ts";
import type { RexBlockId } from "../../harness/contract.ts";
import { closeEmptySessions, closeTab, rexFound, rexSearch } from "../../harness/rex.ts";
import { connectGitHub, RateLimited } from "../github.ts";
import type { Control } from "../agent.ts";
import type { Notification } from "../notify.ts";
import { linkBranchPullRequests, pollPullRequests } from "../pull-request/pull-request.ts";
import { sendReruns } from "../pull-request/rerun.ts";
import { pollReviewQueue } from "../review/poll.ts";
import { pollRungs } from "../rungs.ts";
import { endAbandonedAgents } from "../end.ts";
import { superviseAgents } from "../supervise.ts";
import { pollIssues, sourceMarks } from "../tracker/issues.ts";
import { connectLinear, linearToken } from "../tracker/linear.ts";
import { connectOptionReads, pollOptions } from "../tracker/options.ts";
import { connectWriters, inTurn, oneAtATime, writeTrackers } from "../tracker/write.ts";
import { type FailedRead, logOf, pollWarnings, trimLog } from "./background.ts";
import { version } from "./build.ts";
import { followReleases } from "./release.ts";
import { schedule } from "./schedule.ts";
import { claim, noRexNotice } from "./socket.ts";
import { exitOnStop } from "./stop.ts";

/**
 * The time from the start of one poll of the Issues and PRs to the start of the next. A change then reaches the board in at most the
 * schedule and one poll, with no sleep after a long poll. GitHub asks for a poll on a fixed schedule, only as often as the work needs,
 * and a poll every 30 seconds uses a small part of the rate limits of GitHub and Linear.
 */
const pollPeriod = 30_000;

/** The time from the start of one read of the review queue and the options to the start of the next. They took about 60 seconds of each poll, and a new PR to review or a new label can wait some minutes. */
const readPeriod = 300_000;

/** The longest time that a stop waits for the deliveries and the resumes that run. A delivery takes some seconds. */
const stopLimit = 30_000;

/**
 * The `lander telemetry` process. It polls GitHub and Linear until it stops, and writes each fact and each signal to the database, on
 * two schedules that run beside each other, so a long read of one never delays the other. Every 30 seconds from the start of one poll to the
 * start of the next, or at once after a longer poll, the poll of the Issues and PRs reads the Issues of each Repo of the config with their
 * PRs, of a GitHub repository only when the mark of its newest change moved or 5 minutes passed since its last full read, then the PRs of the branch of each request, then the facts of each PR, then, when no read of Issues or PRs failed, it ends each
 * agent whose Issues closed or were deleted with no PR of the agent, and then the rungs of each merged Issue or request. Then it derives
 * the writes of the stage, the `status` of each rung where a merge commit got live on its Issue and the close of each landed Issue, and
 * sends each pending write. Every 5 minutes on its own schedule, the read of the review queue and the options reads the open PRs of each
 * GitHub repository of the config and the values that a user can pick for each source of the config.
 * It delivers signals that need action to their agents, and it reads the agents again and sends the pending writes after each poll and after each
 * commit of another process, for example an agent start or a write of the user on the board. A send that settles a move of a Linear Issue
 * ends the wait for the next poll, so the poll writes the moved Issue at once. Before each poll, it reads `config.toml` again when the
 * file changed, so a Repo that the setup adds gets polled with no restart. One process runs for each database file: it listens on the
 * socket `telemetry.sock` next to the file. Before each poll, it keeps `telemetry.log` under its limit, because the telemetry that the
 * board starts writes there. After each poll, after each commit of another process, and after each tab that it closes, it closes each
 * empty Rex session of a Repo of the config, one check at a time.
 * Each warning of the process, of a round, of the agents, of the config, or of the check for a release, goes through one `pollWarnings`,
 * by the rounds of its schedule, so a warning that repeats is written once, and once more when it stops. A round that takes longer than
 * its schedule warns with its duration and its slowest step. Each failed read of GitHub or Linear of a round goes there too, and the
 * socket tells each connection the reads that keep failing and the agents whose resume by the process ended. It finds rex one time at its
 * start, and tells each connection whether it found it. When it found no rex, it writes one warning for it, and watches and resumes no
 * agent. Beside the polls, the check of `followReleases` reads the latest release of Lander with no sign-in every
 * `release_check_minutes` of the config that the polls read last, and the socket tells each connection the newer release; a source build
 * makes no check.
 * On SIGTERM or SIGINT, it starts no new round, no new delivery, and no new resume, kills each command of a rung that runs, tells each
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
  const warnings = pollWarnings((message) => console.warn(`warning: ${message}`), claimed.failing, Date.now);
  const { warn, failed, slow, check } = warnings;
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
  console.log(`Telemetry runs. It polls the Issues and PRs of GitHub and Linear every ${pollPeriod / 1000} seconds, and the review queue and the options every ${readPeriod / 60_000} minutes.`);
  void followReleases(version, connectGitHub(null, fetch, Date.now), () => config.release_check_minutes, claimed.release, check);
  const poll = { db, github, warn, now: Date.now };
  // The read of the Issues and the sends take turns, so an older read of an Issue never commits after a send confirmed a newer value.
  const turns = inTurn();
  const marks = sourceMarks();
  // The two schedules run beside each other, so the read of the review queue never delays a poll. Their writes cannot overlap: each one
  // is one synchronous transaction, and the poll takes the options as they are stored and never waits for them.
  const schedules = { now: Date.now, sleep: Bun.sleep, signal: stop.signal };
  // Read a moved Issue or a newly accepted re-run without waiting for the next scheduled poll.
  const sendWrites = oneAtATime(async () => {
    const moved = await turns(() => writeTrackers(poll, writers, config));
    const rerun = await sendReruns(poll);
    if (moved || rerun) polls.wake();
  });
  const polls = schedule({
    ...schedules,
    name: "The poll of the Issues and PRs",
    period: pollPeriod,
    rounds: warnings,
    round: async (step) => {
      try {
        await step("trimLog", () => trimLog(logOf(db.filename)));
        await step("followConfig", async () => {
          const next = await configNow();
          if (next === config) return;
          config = next;
          agents.configure(config);
        });
        let readFailed = false;
        const failedRead = (failure: FailedRead) => {
          readFailed ||= failure.read === "Issues" || failure.read === "PRs";
          failed(failure);
        };
        await step("pollIssues", () => turns(() => pollIssues(db, { github, linear }, config.repos, marks, failedRead, Date.now)));
        await step("linkBranchPullRequests", () => linkBranchPullRequests(db, github, config.repos, failedRead, Date.now));
        await step("pollPullRequests", () => pollPullRequests(db, github, failedRead, Date.now));
        // After the reads of the PRs, so a PR that the agent opened in this poll keeps the agent.
        await step("endAbandonedAgents", () => endAbandonedAgents({ ...start, config }, readFailed, close, notify, warn));
        await step("pollRungs", () => pollRungs(db, github, config, failed, Date.now, stop.signal));
        await step("sendWrites", sendWrites);
      } catch (error) {
        // A rate limit stops the poll: the close still runs, during the wait, and the schedule warns of the limit at once.
        if (error instanceof RateLimited) void closeEmpty();
        throw error;
      }
      await step("closeEmpty", closeEmpty);
      await step("reconcile", () => agents.reconcile());
    },
  });
  const reads = schedule({
    ...schedules,
    name: "The read of the review queue and the options",
    period: readPeriod,
    rounds: slow,
    round: async (step) => {
      await step("pollReviewQueue", () => pollReviewQueue(db, github, config.review_queue, config.repos, slow.failed));
      await step("pollOptions", () => pollOptions(db, optionReads, config.repos, slow.failed));
    },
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
  await Promise.all([polls.run(), reads.run()]);
}
