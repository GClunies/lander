import { join } from "node:path";
import { type At, ConfigError, type Parsed } from "./field.ts";
import { type RepoSettings, repoFile } from "./repo-file.ts";
import { type HarnessName, userFile } from "./user-file.ts";

/** A Repo of the user: its folder, with the rungs and the merge mode of its `.lander.toml`. */
type Repo = { path: string } & RepoSettings;

/** The configuration of Lander. Each key has its value or its default. */
export type Config = Omit<Parsed<typeof userFile>, "repos"> & { chat: { harness: HarnessName }; repos: Repo[] };

/** Reads `config.toml` and the `.lander.toml` of each Repo. A bad file throws one ConfigError. */
export async function loadConfig(file: string): Promise<Config> {
  const user = userFile.parse(await readToml(file), root(file));
  const repos: Repo[] = [];
  for (const { path } of user.repos) {
    const repoConfig = join(path, ".lander.toml");
    repos.push({ path, ...repoFile.parse(await readToml(repoConfig), root(repoConfig)) });
  }
  return { ...user, chat: { ...user.chat, harness: user.chat.harness ?? user.mission.harness }, repos };
}

function root(file: string): At {
  return { file, key: "" };
}

/** A missing file reads as an empty file. */
async function readToml(file: string): Promise<unknown> {
  const source = Bun.file(file);
  if (!(await source.exists())) return undefined;
  const text = await source.text();
  try {
    return Bun.TOML.parse(text);
  } catch (error) {
    if (!(error instanceof BuildMessage)) throw error;
    throw new ConfigError({ file, key: `line ${error.position?.line}` }, `valid TOML, but the TOML parser says "${error.message}"`);
  }
}
