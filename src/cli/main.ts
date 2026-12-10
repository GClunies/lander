import { homedir } from "node:os";
import { join } from "node:path";
import { openBoard } from "../board/board.tsx";
import { ConfigError } from "../core/config/field.ts";
import { loadConfig } from "../core/config/load.ts";
import { openUserDatabase } from "../core/database.ts";
import { runTelemetry } from "../telemetry/telemetry.ts";

const configFile = join(homedir(), ".config", "lander", "config.toml");

const config = await loadConfig(configFile).catch((error: unknown) => {
  if (!(error instanceof ConfigError)) throw error;
  console.error(error.message);
  process.exit(1);
});

const db = openUserDatabase(homedir());
if (Bun.argv[2] === "telemetry") await runTelemetry(db, config);
else await openBoard(db, configFile);
