import { homedir } from "node:os";
import { join } from "node:path";
import { openBoard } from "../board/board.tsx";
import { ConfigError } from "../core/config/field.ts";
import { loadConfig } from "../core/config/load.ts";
import { openUserDatabase } from "../core/database.ts";

const configFile = join(homedir(), ".config", "lander", "config.toml");

try {
  await loadConfig(configFile);
} catch (error) {
  if (!(error instanceof ConfigError)) throw error;
  console.error(error.message);
  process.exit(1);
}

await openBoard(openUserDatabase(homedir()), configFile);
