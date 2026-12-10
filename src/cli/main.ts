import { homedir } from "node:os";
import { openBoard } from "../board/board.tsx";
import { ConfigError } from "../core/config/field.ts";
import { loadConfig, userConfigFile } from "../core/config/load.ts";
import { openUserDatabase } from "../core/database.ts";
import { adapterFor } from "../harness/adapters.ts";
import { focusTab } from "../harness/rex.ts";
import { missionFaults, runDoctor } from "../telemetry/doctor.ts";
import { type Control, startMission, startQuestion, type Target } from "../telemetry/mission.ts";
import { runTelemetry } from "../telemetry/telemetry.ts";

// The doctor runs before the load, because it reports a bad config file as a fault, and before the database opens, because it changes no file.
if (Bun.argv[2] === "doctor") process.exit(await runDoctor());

const configFile = userConfigFile(homedir());
const usage = 'Usage: lander mission start <issue>\n       lander mission start --repo <repo> "<text>"\n       lander mission start --project <project>';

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
  const question = startQuestion(control, target);
  if (question !== undefined && !confirm(question)) return undefined;
  return startMission(control, target, "manual");
}

async function mission(control: Control, args: string[]): Promise<number> {
  const target = targetOf(args);
  if (target === undefined) {
    console.error(usage);
    return 1;
  }
  return confirmedStart(control, target).then(
    (started) => {
      if (started === undefined) {
        console.error("The mission did not start.");
        return 1;
      }
      console.log(`Mission ${started.id} runs in the Rex tab ${started.mission.block}.`);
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
else await openBoard({ configFile, control, focus: focusTab });
