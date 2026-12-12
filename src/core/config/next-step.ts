import { kindOf } from "./kind-of.ts";
import type { Config } from "./load.ts";

/** A step of the setup that the config does not have yet: what it adds, and what the user asks the agent, which runs `skills/lander-setup/SKILL.md`. */
export type SetupStep = { readonly text: string; readonly ask: string };

const tune = "Ask your agent to tune Lander.";

/**
 * The next step of the setup, from `config.toml` and the `.lander.toml` of each Repo, in the order of the stages of the setup skill, or
 * undefined when the config has each step. It stores nothing, so a step goes away when the config has it. A step is only a state that
 * the user has not finished. `rungs = []` declares a Repo with no deploy target, and no `mission.auto_start_label` turns auto missions
 * off, so neither is a step.
 */
export function nextStep(config: Config): SetupStep | undefined {
  if (config.repos.length === 0) return { text: "add your first Repo", ask: "Ask your agent to set up Lander." };
  const qaSkill = config.harness[config.mission.harness].qa_skill;
  const unchecked = config.repos.find(({ rungs }) => rungs.some(({ qa }) => kindOf("qa", qa.kind).preference(qa, qaSkill) === undefined));
  if (unchecked !== undefined) return { text: `name a QA skill for the rungs of ${unchecked.name}`, ask: tune };
  if (config.review_queue.enabled && config.review_queue.rules.length === 0) return { text: "add the rules of the review queue", ask: tune };
  return undefined;
}
