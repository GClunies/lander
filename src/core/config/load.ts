import { join } from "node:path";
import { ConfigError, type Parsed } from "./field.ts";
import { type RepoSettings, repoFile } from "./repo-file.ts";
import { type RepoEntry, userFile } from "./user-file.ts";

/** A Repo of the user: its name, its folder, and the sources of its Issues, with the rungs, the branch prefix, and the gate keys of its `.lander.toml`. */
type Repo = RepoEntry & RepoSettings;

/** The keys of `config.toml`. Each key has its value or its default. Each Repo has no key of its `.lander.toml`. */
export type UserConfig = Parsed<typeof userFile>;

/** The configuration of Lander: the keys of `config.toml`, and the `.lander.toml` of each Repo. */
export type Config = Omit<UserConfig, "repos"> & { repos: Repo[] };

/** The Repos of the config, by name. A reader of open work reads only the rows of these Repos, and the rows of each other Repo stay. */
export type ConfigRepos = readonly Pick<Config["repos"][number], "name">[];

/** The names of the Repos as one JSON array, for `json_each` in a query. */
export function repoNames(repos: ConfigRepos): string {
  return JSON.stringify(repos.map(({ name }) => name));
}

/** The `config.toml` of the user, in the home folder. */
export function userConfigFile(home: string): string {
  return join(home, ".config", "lander", "config.toml");
}

/** Reads `config.toml` and the `.lander.toml` of each Repo. A bad file throws one ConfigError. */
export async function loadConfig(file: string): Promise<Config> {
  return checkConfig(file, await readText(file));
}

/**
 * A reader of the config for a process that runs for a long time, for example telemetry and the board. Each call reads `config.toml` and
 * the `.lander.toml` of each Repo that it names, and checks the config again only when one of these texts changed since the last check,
 * so a new Repo or a new rung needs no restart. A change that fails the check keeps the config before it, and `refused` gets the
 * ConfigError one time for that change. A file that cannot be read rejects the call, and the next call reads it again.
 */
export async function followConfig(file: string, refused: (error: ConfigError) => void): Promise<() => Promise<Config>> {
  let texts = await sourceTexts(file);
  let config = await loadConfig(file);
  return async () => {
    const now = await sourceTexts(file);
    if (now === texts) return config;
    try {
      config = await loadConfig(file);
    } catch (error) {
      if (!(error instanceof ConfigError)) throw error;
      refused(error);
    }
    texts = now;
    return config;
  };
}

/** The texts of `config.toml` and of the `.lander.toml` of each Repo that it names, as one string. A `config.toml` that fails its check names no Repo. */
async function sourceTexts(file: string): Promise<string> {
  const text = await readText(file);
  let repos: readonly RepoEntry[] = [];
  try {
    repos = checkUserConfig(file, text).repos;
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
  }
  return JSON.stringify([text, ...(await Promise.all(repos.map((repo) => readText(repoFileOf(repo)))))]);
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
  return userFile.parse(readToml(file, text), { file, key: "" });
}

/** Reads the `.lander.toml` in the folder of the Repo. A bad file throws one ConfigError. */
export async function loadRepo(repo: RepoEntry): Promise<Repo> {
  const file = repoFileOf(repo);
  return { ...repo, ...repoFile.parse(readToml(file, await readText(file)), { file, key: "" }) };
}

const repoFileOf = (repo: RepoEntry): string => join(repo.path, ".lander.toml");

/** The text of a file. A missing file reads as an empty file. */
export async function readText(file: string): Promise<string> {
  const source = Bun.file(file);
  return (await source.exists()) ? source.text() : "";
}

/** The TOML of a text of the file. Bad TOML throws one ConfigError. The SyntaxError of `Bun.TOML.parse` gives no line of the text, so the error names the whole file. */
export function readToml(file: string, text: string): object {
  try {
    return Bun.TOML.parse(text);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new ConfigError({ file, key: "the file" }, `valid TOML, but the TOML parser says "${error.message}"`);
  }
}
