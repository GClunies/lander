import { basename, join } from "node:path";
import { type At, ConfigError, type Parsed } from "./field.ts";
import { type RepoSettings, repoFile } from "./repo-file.ts";
import { type AbsolutePath, type Command, defaultCommand, type HarnessName, userFile } from "./user-file.ts";

/** A Repo of the user: its name, its folder, and the rungs and the gate keys of its `.lander.toml`. The name is the last part of the folder, and the `repo` row of the Repo has it. */
type Repo = { name: string; path: AbsolutePath } & RepoSettings;

/** The configuration of Lander. Each key has its value or its default. */
export type Config = Omit<Parsed<typeof userFile>, "repos"> & { chat: { harness: HarnessName; command: Command }; repos: Repo[] };

/** Reads `config.toml` and the `.lander.toml` of each Repo. A bad file throws one ConfigError. */
export async function loadConfig(file: string): Promise<Config> {
  return checkConfig(file, await readText(file));
}

/** Checks a text of `config.toml` and the `.lander.toml` of each Repo, as `loadConfig` does. A bad file throws one ConfigError. */
export async function checkConfig(file: string, text: string): Promise<Config> {
  const user = userFile.parse(readToml(file, text), { file, key: "" });
  const repos: Repo[] = [];
  for (const { path } of user.repos) {
    const repo = join(path, ".lander.toml");
    repos.push({ name: basename(path), path, ...repoFile.parse(readToml(repo, await readText(repo)), { file: repo, key: "" }) });
  }
  const chat = user.chat.harness ?? user.mission.harness;
  return { ...user, chat: { ...user.chat, harness: chat, command: user.chat.command ?? defaultCommand[chat] }, repos };
}

/** The text of a file. A missing file reads as an empty file. */
export async function readText(file: string): Promise<string> {
  const source = Bun.file(file);
  return (await source.exists()) ? source.text() : "";
}

/** The TOML of a text of the file. Bad TOML throws one ConfigError. */
export function readToml(file: string, text: string): object {
  try {
    return Bun.TOML.parse(text);
  } catch (error) {
    if (!(error instanceof BuildMessage)) throw error;
    const at: At = { file, key: `line ${error.position?.line}` };
    throw new ConfigError(at, `valid TOML, but the TOML parser says "${error.message}"`);
  }
}
