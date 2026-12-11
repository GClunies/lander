import { stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { type At, ConfigError, type Parsed } from "./field.ts";
import { type RepoSettings, repoFile } from "./repo-file.ts";
import { type AbsolutePath, type Command, defaultCommand, type HarnessName, type RepoEntry, userFile } from "./user-file.ts";

/** A Repo of the user: its name, its folder, and the sources of its Issues, with the rungs and the gate keys of its `.lander.toml`. */
type Repo = RepoEntry & RepoSettings;

/** The keys of `config.toml`. Each key has its value or its default. Each Repo has no key of its `.lander.toml`. */
export type UserConfig = Parsed<typeof userFile> & { chat: { harness: HarnessName; command: Command } };

/** The configuration of Lander: the keys of `config.toml`, and the `.lander.toml` of each Repo. */
export type Config = Omit<UserConfig, "repos"> & { repos: Repo[] };

/** The `config.toml` of the user, in the home folder. */
export function userConfigFile(home: string): string {
  return join(home, ".config", "lander", "config.toml");
}

/** Reads `config.toml` and the `.lander.toml` of each Repo. A bad file throws one ConfigError. */
export async function loadConfig(file: string): Promise<Config> {
  return checkConfig(file, await readText(file));
}

/**
 * A reader of `config.toml` for a process that runs for a long time, for example telemetry. Each call reads the file, and checks it again
 * only when its text changed since the last check, so a new Repo of the setup needs no restart. A text that fails the check keeps the
 * config before it, and `refused` gets the ConfigError one time for that text.
 */
export async function followConfig(file: string, refused: (error: ConfigError) => void): Promise<() => Promise<Config>> {
  let text = await readText(file);
  let config = await checkConfig(file, text);
  return async () => {
    const now = await readText(file);
    if (now === text) return config;
    text = now;
    try {
      config = await checkConfig(file, now);
    } catch (error) {
      if (!(error instanceof ConfigError)) throw error;
      refused(error);
    }
    return config;
  };
}

/** Reads `config.toml`, and no `.lander.toml`. A bad file throws one ConfigError. */
export async function loadUserConfig(file: string): Promise<UserConfig> {
  return checkUserConfig(file, await readText(file));
}

/** Checks a text of `config.toml` and the `.lander.toml` of each Repo, as `loadConfig` does. A bad file throws one ConfigError. */
export async function checkConfig(file: string, text: string): Promise<Config> {
  const user = checkUserConfig(file, text);
  const repos: Repo[] = [];
  for (const repo of user.repos) repos.push(await loadRepo(repo));
  return { ...user, repos };
}

function checkUserConfig(file: string, text: string): UserConfig {
  const user = userFile.parse(readToml(file, text), { file, key: "" });
  const chat = user.chat.harness ?? user.mission.harness;
  return { ...user, chat: { ...user.chat, harness: chat, command: user.chat.command ?? defaultCommand[chat] } };
}

/** Reads the `.lander.toml` in the folder of the Repo. A bad file throws one ConfigError. */
export async function loadRepo(repo: RepoEntry): Promise<Repo> {
  const file = join(repo.path, ".lander.toml");
  return { ...repo, ...repoFile.parse(readToml(file, await readText(file)), { file, key: "" }) };
}

/** The result of the check of the folder of a Repo: the folder, with the reason when it fails, or only the reason when the text is not a folder. */
type FolderCheck = { readonly path: AbsolutePath; readonly fault: string | undefined } | { readonly path: undefined; readonly fault: string };

/**
 * Checks a folder of a Repo as the setup gets it, with the checks of the loader: the form of `repos.path`, a folder that exists, and a
 * `.lander.toml` in it that loads. Lander does not make or change `.lander.toml`, so the reason names the file.
 */
export async function checkRepoFolder(text: string): Promise<FolderCheck> {
  const message = (error: unknown) => {
    if (!(error instanceof ConfigError)) throw error;
    return error.message;
  };
  let path: AbsolutePath;
  try {
    path = userFile.fields.repos.item.fields.path.parse(text, { file: "config.toml", key: "repos.path" });
  } catch (error) {
    return { path: undefined, fault: message(error) };
  }
  if (!(await stat(path).then((found) => found.isDirectory(), () => false))) return { path, fault: `${path} is not a folder.` };
  const file = join(path, ".lander.toml");
  if (!(await Bun.file(file).exists())) return { path, fault: `${file} does not exist. Add it to the Repo: Lander does not write .lander.toml.` };
  return { path, fault: await loadRepo({ name: basename(path), path, github: [], linear: [] }).then(() => undefined, message) };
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
