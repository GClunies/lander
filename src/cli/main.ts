import { homedir } from "node:os";
import { join } from "node:path";
import { openBoard } from "../board/board.tsx";
import { ConfigError } from "../core/config/field.ts";
import { type Config, loadConfig } from "../core/config/load.ts";
import { openUserDatabase } from "../core/database.ts";
import { adapterFor } from "../harness/adapters.ts";
import { focusTab } from "../harness/rex.ts";
import { type Control, startMission, type Target } from "../telemetry/mission.ts";
import { runTelemetry } from "../telemetry/telemetry.ts";

const configFile = join(homedir(), ".config", "lander", "config.toml");
const usage = 'Usage: lander mission start <issue>\n       lander mission start --repo <repo> "<text>"';

async function load(): Promise<Config> {
  try {
    return await loadConfig(configFile);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    console.error(error.message);
    process.exit(1);
  }
}

/** The target of `lander mission start`: an Issue by its key or URL, or a request with no Issue in a Repo. */
function targetOf(args: string[]): Target | undefined {
  const [verb, first, repo, text, ...rest] = args;
  if (verb !== "start" || first === undefined || rest.length > 0) return undefined;
  if (first !== "--repo") return repo === undefined ? { kind: "issue", reference: first } : undefined;
  return repo !== undefined && text !== undefined && text.trim() !== "" ? { kind: "request", repo, text } : undefined;
}

async function mission(control: Control, args: string[]): Promise<number> {
  const target = targetOf(args);
  if (target === undefined) {
    console.error(usage);
    return 1;
  }
  return startMission(control, target, "manual").then(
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

const config = await load();
const db = openUserDatabase(homedir());
const control: Control = { db, config, home: homedir(), adapterFor, now: Date.now };
const [command, ...args] = Bun.argv.slice(2);
if (command === "telemetry") await runTelemetry(control);
else if (command === "mission") process.exitCode = await mission(control, args);
else await openBoard({ configFile, control, focus: focusTab });
