import { homedir } from "node:os";
import { openBoard } from "../board/board.tsx";
import { ConfigError } from "../core/config/field.ts";
import { loadConfig, userConfigFile } from "../core/config/load.ts";
import { openUserDatabase } from "../core/database.ts";
import { adapterFor } from "../harness/adapters.ts";
import { closeTab, focusTab } from "../harness/rex.ts";
import { missionFaults, runDoctor } from "../telemetry/doctor.ts";
import { type Control, startMission, type Target } from "../telemetry/mission.ts";
import { startPlan } from "../telemetry/plan.ts";
import { runTelemetry } from "../telemetry/telemetry.ts";

// The doctor runs before the load, because it reports a bad config file as a fault, and before the database opens, because it changes no file.
if (Bun.argv[2] === "doctor") process.exit(await runDoctor());

const configFile = userConfigFile(homedir());
const usage = 'Usage: lander mission start <issue>\n       lander mission start --repo <repo> "<text>"\n       lander mission plan <issue or project>';

const config = await loadConfig(configFile).catch((error: unknown) => {
  if (!(error instanceof ConfigError)) throw error;
  console.error(error.message);
  process.exit(1);
});

/** The target of `lander mission start`: an Issue by its key or URL, or a request with no Issue in a Repo. */
function targetOf(args: string[]): Target | undefined {
  const [verb, first, repo, text, ...rest] = args;
  if (verb !== "start" || first === undefined || rest.length > 0) return undefined;
  if (first !== "--repo") return repo === undefined ? { kind: "issue", reference: first } : undefined;
  return repo !== undefined && text !== undefined && text.trim() !== "" ? { kind: "request", repo, text } : undefined;
}

/** The start of `lander mission start` or of `lander mission plan`, or undefined for other arguments. */
function startOf(control: Control, args: string[]): ReturnType<typeof startMission> | undefined {
  const [verb, reference, ...rest] = args;
  if (verb === "plan") return reference === undefined || rest.length > 0 ? undefined : startPlan(control, { reference });
  const target = targetOf(args);
  return target === undefined ? undefined : startMission(control, target, "manual");
}

async function mission(control: Control, args: string[]): Promise<number> {
  const started = startOf(control, args);
  if (started === undefined) {
    console.error(usage);
    return 1;
  }
  return started.then(
    ({ id, mission }) => {
      console.log(`Mission ${id} runs in the Rex tab ${mission.block}.`);
      return 0;
    },
    (error: Error) => {
      console.error(error.message);
      return 1;
    },
  );
}

const db = openUserDatabase(homedir());
const control: Control = { db, config, home: homedir(), adapterFor, faultsOf: (repo) => missionFaults(config, repo), now: Date.now };
const [command, ...args] = Bun.argv.slice(2);
if (command === "telemetry") await runTelemetry(control);
else if (command === "mission") process.exitCode = await mission(control, args);
else await openBoard({ configFile, control, focus: focusTab, close: closeTab });
