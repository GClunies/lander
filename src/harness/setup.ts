import type { SharedSkill, SkillFolder } from "../core/config/skills.ts";

/** A choice of the command of a harness that the setup asks for. */
type OptionKind = "model" | "permission mode" | "effort";

/**
 * One option of the command of a harness: the flag that the harness takes, and the values that the setup lists. The setup lists
 * "the default of the harness" first, which adds no flag.
 */
export type CommandOption = { readonly kind: OptionKind; readonly flag: string; readonly values: readonly string[] };

/**
 * How a harness reads the shared skill folder `F`: it reads the skills of the folder, or it does not, and `repair` gives the command that
 * makes a skill of the folder a skill of the harness. The user runs the repair, because it writes to a folder of the harness.
 */
type SkillReach<F extends SkillFolder> =
  | { readonly reads: true }
  | { readonly reads: false; readonly repair: (skill: Extract<SharedSkill, { folder: F }>) => string };

/**
 * What the setup knows of a harness, as typed data: the options of the command of a mission and of the chat command, and how the
 * harness reads each shared skill folder. The program of each command is the default command of the harness in the config.
 */
export type HarnessSetup = {
  readonly mission: readonly CommandOption[];
  readonly chat: readonly CommandOption[];
  readonly skills: { readonly home: SkillReach<"home">; readonly repo: SkillReach<"repo"> };
};

/** The repair command that makes the shared skill a skill of the harness, or undefined when the harness reads the folder of the skill. */
export function repairOf(setup: HarnessSetup, skill: SharedSkill): string | undefined {
  if (skill.folder === "home") return setup.skills.home.reads ? undefined : setup.skills.home.repair(skill);
  return setup.skills.repo.reads ? undefined : setup.skills.repo.repair(skill);
}
