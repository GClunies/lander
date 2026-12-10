import { homedir } from "node:os";
import { openBoard } from "../board/board.tsx";
import { ConfigError } from "../core/config/field.ts";
import { loadConfig, userConfigFile } from "../core/config/load.ts";
import { openUserDatabase } from "../core/database.ts";
import { runDoctor } from "../telemetry/doctor.ts";
import { runTelemetry } from "../telemetry/telemetry.ts";

// The doctor runs before the load, because it reports a bad config file as a fault, and before the database opens, because it changes no file.
if (Bun.argv[2] === "doctor") process.exit(await runDoctor());

const configFile = userConfigFile(homedir());

const config = await loadConfig(configFile).catch((error: unknown) => {
  if (!(error instanceof ConfigError)) throw error;
  console.error(error.message);
  process.exit(1);
});

const db = openUserDatabase(homedir());
if (Bun.argv[2] === "telemetry") await runTelemetry(db, config);
else await openBoard(db, configFile);
