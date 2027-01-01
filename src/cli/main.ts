import { homedir } from "node:os";
import { ConfigError } from "../core/config/field.ts";
import { loadConfig, userConfigFile } from "../core/config/load.ts";
import { lacksMigration, NewerDatabase, openUserDatabase, userDatabaseFile } from "../core/database.ts";
import { adapterFor } from "../harness/adapters.ts";
import { closeTab, focusTab, isRunning } from "../harness/rex.ts";
import { agentFaults, runDoctor } from "../telemetry/doctor/doctor.ts";
import { connectGitHub, ghToken } from "../telemetry/github.ts";
import { type Control, goToAgent, agentOf } from "../telemetry/agent.ts";
import { reviewByHand } from "../telemetry/review/by-hand.ts";
import { watchTelemetry } from "../telemetry/process/background.ts";
import { version } from "../telemetry/process/build.ts";
import { claimBoard } from "../telemetry/process/claim.ts";
import { runTelemetry } from "../telemetry/process/run.ts";
import { endCommand } from "./end.ts";
import { followUpCommand } from "./follow-up.ts";
import { printGuide } from "./guide.ts";
import { issueCommand } from "./tracker/issue.ts";
import { landedCommand } from "./landed.ts";
import { mergeCommand } from "./merge.ts";
import { metricsCommand, metricsDatabase } from "./metrics.ts";
import { projectCommand } from "./tracker/project.ts";
import { qaReport } from "./qa.ts";
import { startCommand } from "./start.ts";
import { printStatus } from "./status.ts";
import { stopBeforeMigration, telemetryCommand } from "./telemetry.ts";
import { upgradeCommand } from "./upgrade.ts";
import { usageOf } from "./usage.ts";

const [command, ...args] = Bun.argv.slice(2);
const home = homedir();
// The board, `lander issue`, and `lander project` start telemetry with this binary when it does not run, so no command needs a start of telemetry first.
const telemetry = watchTelemetry(userDatabaseFile(home), [process.execPath, "telemetry"]);

/** The commands that need the config and the database, by name. With no name, `lander` opens the board. */
const commands: Record<string, (control: Control) => Promise<number>> = {
  status: (control) => printStatus(control, args),
  landed: async (control) => landedCommand(control.db, control.config.repos, args),
  telemetry: (control) => runTelemetry(control).then(() => 0),
  start: (control) => startCommand(control, args),
  "follow-up": (control) => followUpCommand(control.db, control.config.repos, args),
  end: (control) => endCommand(control, args),
  qa: (control) => qaReport(control.db, control.config.repos, args),
  merge: async (control) => mergeCommand(control.db, control.config, args, control.now()),
  review: (control) => review(control, args),
  issue: (control) => issueCommand(control, telemetry, args),
  project: (control) => projectCommand(control, telemetry, args),
};

const configFile = userConfigFile(home);

// These commands run before the load, because they need no config, and before the database opens, because they change no row.
// The doctor reports a bad config file as a fault, and the guide names its repair as the next setup step.
if (command === "doctor") process.exit(await runDoctor());
if (command === "guide") process.exit(await printGuide(configFile, args));
if (command === "upgrade") process.exit(await upgradeCommand(args));
if (command === "--help" || command === "-h") {
  console.log(usageOf());
  process.exit(0);
}
if (command === "--version") {
  console.log(version);
  process.exit(0);
}
if (command === "telemetry" && args.length > 0) process.exit(await telemetryCommand(userDatabaseFile(home), args));
if (command !== undefined && command !== "metrics" && !Object.hasOwn(commands, command)) {
  console.error(usageOf());
  process.exit(1);
}

const config = await loadConfig(configFile).catch((error: unknown) => {
  if (!(error instanceof ConfigError)) throw error;
  console.error(error.message);
  process.exit(1);
});

// `lander metrics` changes no file, so it needs the config but opens the database read-only, before the open that migrates it.
if (command === "metrics") process.exit(metricsCommand(() => metricsDatabase(userDatabaseFile(home)), config, args, Date.now()));

/**
 * `lander review <PR>` starts the review of the PR by hand. The shell has no selected line, so a PR is a URL or owner/name#number. For a PR
 * whose review agent runs already, the tab of that agent gets the focus. As `lander start`, it waits for the session.
 */
async function review(control: Control, args: string[]): Promise<number> {
  const [text, ...rest] = args;
  if (text === undefined || rest.length > 0) {
    console.error(usageOf("review"));
    return 1;
  }
  return reviewByHand(control, text)
    .then(async (review) => {
      if (review.kind === "running") {
        // The shell watches no agent, so Rex tells if the agent is lost: its tab is gone, or the program of the tab exited.
        const lost = !(await isRunning(agentOf(review.row).block));
        const arrival = await goToAgent(control, review.row, lost, { focus: focusTab, close: closeTab });
        console.log(arrival.kind === "removed" ? arrival.text : `${review.name} has the review agent ${review.row.id} already, in the Rex tab ${arrival.block}.`);
        return 0;
      }
      console.log(`Agent ${review.launched.id} reviews ${review.name} in the Rex tab ${review.launched.tab.block}.`);
      await review.launched.session;
      return 0;
    })
    .catch((error: Error) => {
      console.error(error.message);
      return 1;
    });
}

/** Opens the database of the user, and first stops telemetry of another build when the database migrates. */
async function openMigrated() {
  if (lacksMigration(userDatabaseFile(home)) && !(await stopBeforeMigration(userDatabaseFile(home)))) process.exit(1);
  return openUserDatabase(home);
}

const db = await openMigrated().catch((error: unknown) => {
  if (!(error instanceof NewerDatabase)) throw error;
  console.error(error.message);
  process.exit(1);
});
const control: Control = { db, config, home, adapterFor, faultsOf: agentFaults, github: connectGitHub(ghToken, fetch, Date.now), now: Date.now, closeTab };
const run = command === undefined ? undefined : commands[command];
if (run !== undefined) process.exitCode = await run(control);
else {
  // One board runs for each database file. The refused board starts no telemetry, because the watch starts it only when the board opens.
  const running = await claimBoard(db);
  if (running !== undefined) {
    console.error(`The board runs already (pid ${running}). Use that Rex tab.`);
    process.exit(1);
  }
  // Only the board loads OpenTUI, so a command that draws no board writes no copy of the OpenTUI library to the temp folder.
  const { openBoard } = await import("../board/board.tsx");
  await openBoard({ configFile, control, focus: focusTab, close: closeTab, telemetry });
}
