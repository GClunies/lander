import glossary from "../../GLOSSARY.md" with { type: "text" };
import configuration from "../../docs/configuration.md" with { type: "text" };
import { ConfigError } from "../core/config/field.ts";
import { loadConfig } from "../core/config/load.ts";
import { nextStep } from "../core/config/next-step.ts";
import { usageOf } from "./usage.ts";

const about = `# Lander

Lander plans and executes software work with agents. Each Repo has Issues in GitHub or Linear, and Projects that group them. A mission is one agent in its own Rex tab: it plans or executes one payload or many. Telemetry polls GitHub and Linear in the background, stores each signal, and delivers it to the mission of its payload. Only a signal moves a payload to its next stage, up the rungs of its Repo, until it is landed.

## How to work with Lander

- Run \`lander status\` to see the board now: each Repo, Project, Issue, payload, and line of the review queue, with its stage, the reason, the status of its mission, and the ID of the Rex tab of its mission.
- Each mission runs in its own Rex tab. Use the Rex skill for Rex, for example to read the screen of the tab of a mission by the ID that \`lander status\` gives.
- Use the \`lander\` CLI in any way that you need.
- To set up or tune Lander, run the \`lander-setup\` skill. If you do not have it, install it with \`npx skills add GClunies/lander --skill lander-setup -g -a universal -y\`. \`lander guide config\` prints the reference of \`config.toml\` and \`.lander.toml\`.`;

/** The next setup step of the config as a line of the guide. A config that fails the check of the loader needs its repair first, and the error names its file. */
async function nextStepText(configFile: string): Promise<string> {
  try {
    const step = nextStep(await loadConfig(configFile));
    return step === undefined ? "None: the config has each step of the setup." : `Next: ${step.text}. ${step.ask}`;
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    return `Repair the config first: ${error.message}`;
  }
}

/**
 * `lander guide`: prints the guide for an agent: what Lander is and how to work with it, the words of `GLOSSARY.md`, the usage of each
 * command, and the next setup step of `config.toml`. `lander guide config` prints `docs/configuration.md`. The binary holds both files as
 * text, so the guide matches the installed version. A bad `config.toml` or `.lander.toml` does not stop the guide, which names the repair as its next step.
 */
export async function printGuide(configFile: string, args: readonly string[]): Promise<number> {
  const [part, ...rest] = args;
  if (rest.length > 0 || (part !== undefined && part !== "config")) {
    console.error(usageOf("guide"));
    return 1;
  }
  console.log(part === "config" ? configuration.trimEnd() : [about, glossary.trimEnd(), `## Commands\n\n${usageOf()}`, `## Setup\n\n${await nextStepText(configFile)}`].join("\n\n"));
  return 0;
}
