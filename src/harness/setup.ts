import type { SharedSkill, SkillFolder } from "../core/config/skills.ts";

/** A choice of the command of a harness that the setup asks for. */
type OptionKind = "model" | "permission mode" | "effort";

/**
 * One option of the command of a harness: the flag that the harness takes, and the values that the setup lists. The setup lists
 * "the default of the harness" first, which adds no flag.
 */
export type CommandOption = { readonly kind: OptionKind; readonly flag: string; readonly values: readonly string[] };

/**
 * How a harness reads the shared skill folder `F`: it reads the skills of the folder, it reads them only through a folder of its own,
 * or it does not read them. Lander reads no folder of a harness, so for a folder of its own the harness gives `check`, a command
 * that shows the folder, and `repair`, the command that links it to the shared folder. For a folder that the harness does not read,
 * `repair` gives the command that makes a skill of the folder a skill of the harness. The user runs each command, because it reads or
 * writes a folder of the harness.
 */
type SkillReach<F extends SkillFolder> =
  | { readonly reads: true }
  | { readonly reads: "through"; readonly check: string; readonly repair: string }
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

/**
 * What the harness needs to find a shared skill: nothing, the check of a folder of its own and the repair command of that folder, or
 * the repair command of the skill.
 */
export type Reach =
  | { readonly kind: "reads" }
  | { readonly kind: "through"; readonly check: string; readonly repair: string }
  | { readonly kind: "missing"; readonly repair: string };

function reachIn<F extends SkillFolder>(reach: SkillReach<F>, skill: Extract<SharedSkill, { folder: F }>): Reach {
  if (reach.reads === true) return { kind: "reads" };
  if (reach.reads === "through") return { kind: "through", check: reach.check, repair: reach.repair };
  return { kind: "missing", repair: reach.repair(skill) };
}

/** What the harness of the setup data needs to find the shared skill. */
export function reachOf(setup: HarnessSetup, skill: SharedSkill): Reach {
  return skill.folder === "home" ? reachIn(setup.skills.home, skill) : reachIn(setup.skills.repo, skill);
}
