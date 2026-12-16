import { homedir } from "node:os";
import { ConfigError } from "../core/config/field.ts";
import { loadConfig, userConfigFile } from "../core/config/load.ts";
import { openUserDatabase, userDatabaseFile } from "../core/database.ts";
import { adapterFor } from "../harness/adapters.ts";
import { closeTab, focusTab, isRunning } from "../harness/rex.ts";
import { missionFaults, runDoctor } from "../telemetry/doctor.ts";
import { connectGitHub, ghToken } from "../telemetry/github.ts";
import { type Control, goToMission, missionOf, prepareMission, type Target } from "../telemetry/mission.ts";
import { startPlan } from "../telemetry/plan.ts";
import { reviewByHand } from "../telemetry/review/by-hand.ts";
import { watchTelemetry } from "../telemetry/process/background.ts";
import { runTelemetry } from "../telemetry/process/run.ts";
import { printGuide } from "./guide.ts";
import { qaReport } from "./qa.ts";
import { printStatus } from "./status.ts";
import { telemetryCommand } from "./telemetry.ts";
import { usageOf } from "./usage.ts";

const [command, ...args] = Bun.argv.slice(2);
const home = homedir();

/** The commands that need the config and the database, by name. With no name, `lander` opens the board. */
const commands: Record<string, (control: Control) => Promise<number>> = {
  status: (control) => printStatus(control, args),
  telemetry: (control) => runTelemetry(control).then(() => 0),
  mission: (control) => mission(control, args),
  qa: (control) => qaReport(control.db, args),
  review: (control) => review(control, args),
};

const configFile = userConfigFile(home);

// These commands run before the load, because they need no config, and before the database opens, because they change no row.
// The doctor reports a bad config file as a fault, and the guide names its repair as the next setup step.
if (command === "doctor") process.exit(await runDoctor());
if (command === "guide") process.exit(await printGuide(configFile, args));
if (command === "--help" || command === "-h") {
  console.log(usageOf());
  process.exit(0);
}
if (command === "telemetry" && args.length > 0) process.exit(await telemetryCommand(userDatabaseFile(home), args));
if (command !== undefined && !Object.hasOwn(commands, command)) {
  console.error(usageOf());
  process.exit(1);
}

const config = await loadConfig(configFile).catch((error: unknown) => {
  if (!(error instanceof ConfigError)) throw error;
  console.error(error.message);
  process.exit(1);
});

/** The target of `lander mission start`: an Issue by its key or URL, a request with no Issue in a Repo, a Project by its title or URL, or a PR by its URL or owner/name#number. */
function targetOf(args: string[]): Target | undefined {
  const [verb, first, second, third, ...rest] = args;
  if (verb !== "start" || first === undefined || rest.length > 0) return undefined;
  if (first === "--project") return second !== undefined && third === undefined ? { kind: "project", reference: second, repo: undefined } : undefined;
  if (first === "--pr") return second !== undefined && third === undefined ? { kind: "pull_request", reference: second } : undefined;
  if (first !== "--repo") return second === undefined ? { kind: "issue", reference: first } : undefined;
  return second !== undefined && third !== undefined && third.trim() !== "" ? { kind: "request", repo: second, text: third } : undefined;
}

/** Starts the mission after the yes of the user on the terminal when a gate asks for one. It gives undefined after a no. */
async function confirmedStart(control: Control, target: Target) {
  const prepared = await prepareMission(control, target, "manual");
  if (prepared.question !== undefined && !confirm(prepared.question)) return undefined;
  return prepared.start();
}

/** The start of `lander mission start` or of `lander mission plan`, or undefined for other arguments. A start gives undefined after a no to its question. */
function startOf(control: Control, args: string[]): ReturnType<typeof confirmedStart> | undefined {
  const [verb, reference, ...rest] = args;
  if (verb === "plan") return reference === undefined || rest.length > 0 ? undefined : startPlan(control, { reference });
  const target = targetOf(args);
  return target === undefined ? undefined : confirmedStart(control, target);
}

async function mission(control: Control, args: string[]): Promise<number> {
  const started = startOf(control, args);
  if (started === undefined) {
    console.error(usageOf("mission"));
    return 1;
  }
  return started
    .then(async (result) => {
      if (result === undefined) {
        console.error("The mission did not start.");
        return 1;
      }
      console.log(`Mission ${result.id} runs in the Rex tab ${result.tab.block}.`);
      // Only this process writes the session, so it waits for the session, for example until the user answers a trust dialog in the tab.
      await result.session;
      return 0;
    })
    .catch((error: Error) => {
      console.error(error.message);
      return 1;
    });
}

/**
 * `lander review <PR>` starts the review of the PR by hand. The shell has no selected line, so a PR is a URL or owner/name#number. For a PR
 * whose review mission runs already, the tab of that mission gets the focus. As `lander mission start`, it waits for the session.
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
        // The shell watches no mission, so Rex tells if the mission is lost: its tab is gone, or the program of the tab exited.
        const lost = !(await isRunning(missionOf(review.row).block));
        console.log(`${review.name} has the review mission ${review.row.id} already, in the Rex tab ${await goToMission(control, review.row, lost, focusTab)}.`);
        return 0;
      }
      console.log(`Mission ${review.launched.id} reviews ${review.name} in the Rex tab ${review.launched.tab.block}.`);
      await review.launched.session;
      return 0;
    })
    .catch((error: Error) => {
      console.error(error.message);
      return 1;
    });
}

const db = openUserDatabase(home);
const control: Control = { db, config, home, adapterFor, faultsOf: missionFaults, github: connectGitHub(ghToken, fetch, Date.now), now: Date.now };
const run = command === undefined ? undefined : commands[command];
if (run !== undefined) process.exitCode = await run(control);
else {
  // Only the board loads OpenTUI, so a command that draws no board writes no copy of the OpenTUI library to the temp folder.
  const { openBoard } = await import("../board/board.tsx");
  // The board starts telemetry with the same binary when it does not run, so `lander` is the one command that starts Lander.
  const telemetry = watchTelemetry(db.filename, [process.execPath, "telemetry"]);
  await openBoard({ configFile, control, focus: focusTab, close: closeTab, telemetry });
}
