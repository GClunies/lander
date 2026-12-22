import { readdir } from "node:fs/promises";
import { join } from "node:path";
import type { AbsolutePath, SkillName } from "./user-file.ts";

/** A shared skill folder. It belongs to no harness: `~/.agents/skills` of the user, or `.agents/skills` in the folder of a Repo. */
export type SkillFolder = "home" | "repo";

/** A skill in a shared skill folder: its name, which is the name of its folder, and the shared folder, with the Repo of a folder of a Repo. */
export type SharedSkill =
  | { readonly name: SkillName; readonly folder: "home" }
  | { readonly name: SkillName; readonly folder: "repo"; readonly repo: { readonly name: string; readonly path: AbsolutePath } };

/** The names of the skills in a folder: each folder in it with a `SKILL.md`, by name. A folder that does not exist has no skills. */
async function skillsIn(folder: string): Promise<SkillName[]> {
  const entries = await readdir(folder).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return [];
    throw error;
  });
  const names = await Promise.all(
    entries.filter((name) => !name.startsWith(".")).map(async (name) => ((await Bun.file(join(folder, name, "SKILL.md")).exists()) ? [name as SkillName] : [])),
  );
  return names.flat().sort();
}

/** The skills of `~/.agents/skills` in the home folder, then the skills of `.agents/skills` of each Repo. Lander reads no folder of a harness. */
export async function sharedSkills(home: string, repos: readonly { readonly name: string; readonly path: AbsolutePath }[]): Promise<SharedSkill[]> {
  const own = (await skillsIn(join(home, ".agents", "skills"))).map((name): SharedSkill => ({ name, folder: "home" }));
  const inRepos = await Promise.all(
    repos.map(async (repo) => (await skillsIn(join(repo.path, ".agents", "skills"))).map((name): SharedSkill => ({ name, folder: "repo", repo }))),
  );
  return [...own, ...inRepos.flat()];
}

/** The command that installs a skill that Lander ships, for example `lander-setup`. */
export function installCommand(skill: string): string {
  return `npx skills add GClunies/lander --skill ${skill} -g -a universal -y`;
}

/** The shared folder of the skill, as the user writes it, for example `~/.agents/skills`. */
export function folderName(skill: SharedSkill): string {
  return skill.folder === "home" ? "~/.agents/skills" : join(skill.repo.path, ".agents", "skills");
}
