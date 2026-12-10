import { homedir } from "node:os";
import { join } from "node:path";
import { openBoard } from "../board/board.tsx";
import { ConfigError } from "../core/config/field.ts";
import { loadConfig } from "../core/config/load.ts";
import { runTelemetry } from "../telemetry/telemetry.ts";

try {
  await loadConfig(join(homedir(), ".config", "lander", "config.toml"));
} catch (error) {
  if (!(error instanceof ConfigError)) throw error;
  console.error(error.message);
  process.exit(1);
}

const state = join(homedir(), ".local", "share", "lander");
if (Bun.argv[2] === "telemetry") await runTelemetry({ database: join(state, "lander.db"), socket: join(state, "telemetry.sock") });
else await openBoard();
