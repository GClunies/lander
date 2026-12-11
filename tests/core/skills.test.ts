import { expect, test } from "bun:test";
import { mkdtemp, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { folderName, sharedSkills } from "../../src/core/config/skills.ts";
import type { AbsolutePath } from "../../src/core/config/user-file.ts";

test("the shared skills are the folders with a SKILL.md in ~/.agents/skills and in .agents/skills of each Repo", async () => {
  const root = await mkdtemp(join(tmpdir(), "lander-skills-"));
  const home = join(root, "home");
  const repo = { name: "data", path: join(root, "data") as AbsolutePath };
  const skill = (folder: string, name: string) => Bun.write(join(folder, name, "SKILL.md"), `---\nname: ${name}\n---\n`);
  await skill(join(home, ".agents", "skills"), "grilling");
  await skill(join(home, ".agents", "skills"), "deslop");
  await skill(join(home, ".agents", "skills", ".trash"), "old");
  await Bun.write(join(home, ".agents", "skills", "notes", "README.md"), "no SKILL.md\n");
  await skill(join(root, "elsewhere"), "linked");
  await symlink(join(root, "elsewhere", "linked"), join(home, ".agents", "skills", "linked"));
  await skill(join(repo.path, ".agents", "skills"), "spike");

  const skills = await sharedSkills(home, [repo, { name: "web", path: join(root, "web") as AbsolutePath }]);
  expect<unknown>(skills).toEqual([
    { name: "deslop", folder: "home" },
    { name: "grilling", folder: "home" },
    { name: "linked", folder: "home" },
    { name: "spike", folder: "repo", repo },
  ]);
  expect(skills.map(folderName)).toEqual(["~/.agents/skills", "~/.agents/skills", "~/.agents/skills", join(repo.path, ".agents", "skills")]);
});
