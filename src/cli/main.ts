import { homedir } from "node:os";
import { openBoard } from "../board/board.tsx";
import { ConfigError } from "../core/config/field.ts";
import { loadConfig, userConfigFile } from "../core/config/load.ts";
import { openUserDatabase } from "../core/database.ts";
import { adapterFor } from "../harness/adapters.ts";
import { closeTab, focusTab } from "../harness/rex.ts";
import { missionFaults, runDoctor } from "../telemetry/doctor.ts";
import { type Control, prepareMission, type Target } from "../telemetry/mission.ts";
import { startPlan } from "../telemetry/plan.ts";
import { setupSources } from "../telemetry/setup.ts";
import { runTelemetry } from "../telemetry/telemetry.ts";
import { qaReport } from "./qa.ts";

// The doctor runs before the load, because it reports a bad config file as a fault, and before the database opens, because it changes no file.
if (Bun.argv[2] === "doctor") process.exit(await runDoctor());

const configFile = userConfigFile(homedir());
const usage =
  'Usage: lander mission start <issue>\n       lander mission start --repo <repo> "<text>"\n       lander mission start --project <project>\n       lander mission plan <issue or project>';

const config = await loadConfig(configFile).catch((error: unknown) => {
  if (!(error instanceof ConfigError)) throw error;
  console.error(error.message);
  process.exit(1);
});

/** The target of `lander mission start`: an Issue by its key or URL, a request with no Issue in a Repo, or a Project by its title or URL. */
function targetOf(args: string[]): Target | undefined {
  const [verb, first, second, third, ...rest] = args;
  if (verb !== "start" || first === undefined || rest.length > 0) return undefined;
  if (first === "--project") return second !== undefined && third === undefined ? { kind: "project", reference: second, repo: undefined } : undefined;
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
    console.error(usage);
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

const db = openUserDatabase(homedir());
const control: Control = { db, config, home: homedir(), adapterFor, faultsOf: missionFaults, now: Date.now };
const [command, ...args] = Bun.argv.slice(2);
if (command === "telemetry") await runTelemetry(control);
else if (command === "mission") process.exitCode = await mission(control, args);
else if (command === "qa") process.exitCode = await qaReport(db, args);
else await openBoard({ configFile, control, focus: focusTab, close: closeTab, sources: setupSources(homedir()) });
