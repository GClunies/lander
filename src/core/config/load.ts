import { join } from "node:path";
import { type At, ConfigError, type Field, type Parsed } from "./field.ts";
import { type RepoSettings, repoFile } from "./repo-file.ts";
import { type AbsolutePath, type Command, defaultCommand, type HarnessName, userFile } from "./user-file.ts";

/** A Repo of the user: its folder, with the rungs and the gate keys of its `.lander.toml`. */
type Repo = { path: AbsolutePath } & RepoSettings;

/** The configuration of Lander. Each key has its value or its default. */
export type Config = Omit<Parsed<typeof userFile>, "repos"> & { chat: { harness: HarnessName; command: Command }; repos: Repo[] };

/** Reads `config.toml` and the `.lander.toml` of each Repo. A bad file throws one ConfigError. */
export async function loadConfig(file: string): Promise<Config> {
  const user = await readFile(file, userFile);
  const repos: Repo[] = [];
  for (const { path } of user.repos) {
    repos.push({ path, ...(await readFile(join(path, ".lander.toml"), repoFile)) });
  }
  const chat = user.chat.harness ?? user.mission.harness;
  return { ...user, chat: { ...user.chat, harness: chat, command: user.chat.command ?? defaultCommand[chat] }, repos };
}

/** Reads one TOML file into its typed shape. A missing file reads as an empty file. */
async function readFile<T>(file: string, shape: Pick<Field<T>, "parse">): Promise<T> {
  const at: At = { file, key: "" };
  const source = Bun.file(file);
  if (!(await source.exists())) return shape.parse(undefined, at);
  const text = await source.text();
  try {
    return shape.parse(Bun.TOML.parse(text), at);
  } catch (error) {
    if (!(error instanceof BuildMessage)) throw error;
    throw new ConfigError({ file, key: `line ${error.position?.line}` }, `valid TOML, but the TOML parser says "${error.message}"`);
  }
}
