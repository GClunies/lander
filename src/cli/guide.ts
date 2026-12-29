import glossary from "../../GLOSSARY.md" with { type: "text" };
import configuration from "../../docs/configuration.md" with { type: "text" };
import { ConfigError } from "../core/config/field.ts";
import { loadConfig } from "../core/config/load.ts";
import { nextStep } from "../core/config/next-step.ts";
import { installCommand } from "../core/config/skills.ts";
import { usageOf } from "./usage.ts";

/** The words of the glossary. Its "Words to avoid" table is for the lint of contributors, and it spells the words that an agent must not learn. */
const words = glossary.split("\n## Words to avoid\n")[0] ?? glossary;

const about = `# Lander

Lander executes software work with agents. Each Repo has Issues in GitHub or Linear, and Projects that group them. Lander starts each agent in its own Rex tab. An agent executes one Issue, one request, or the Issues of a Project, or it reviews a PR or the merged changes of a Project. Telemetry polls GitHub and Linear in the background, stores each signal, and delivers it to the agent of its Issue or request. Only a signal moves an Issue or request to its next stage, up the rungs of its Repo, until it is landed.

## How to work with Lander

- Run \`lander status\` to see the board now: each owner, Repo, Project, Issue, request, line of the review queue, and Project review, with its stage, the reason, the status of its agent, and the ID of the Rex tab of its agent.
- Only Lander starts the work of an Issue, a Project, or a request: the user starts it from the board, or an agent runs \`lander start\`. Lander then runs the work in a new agent in its own Rex tab, so \`lander status\` shows which agent works on which Issue, and in which tab. Work that starts in any other place has no line on the board.
- Make, edit, and delete the Issues and Projects of a Repo with \`lander issue new\`, \`lander issue edit\`, \`lander issue delete\`, \`lander project edit\`, and \`lander project delete\`, not with \`gh\`, \`linear\`, or the web page of the Tracker. Lander sends its own change at once and reads it back, so the board shows it within seconds, and a change made in any other way shows only at the next poll. The \`lander\` CLI makes no Project, so make a Project in the Tracker, and the board shows it at the next poll.
- When you make or edit an Issue, for example with \`lander issue new\`, do not do its work in your own session. Run \`lander start\` for it only when the user asks. Otherwise the user starts it from the board.
- When one Issue must land before another, because it needs the change of the other or the user or an Issue sets the order, record the order as a blocked-by link with \`lander issue edit <issue> --add-blocker <blocker>\`, after \`lander issue new\` when the Issue is new. Text in the body can give the reason, but Lander reads only the link. Issues that only change the same file or take the next free migration number get no link, because either order works and a link stops parallel work.
- When GitHub says that an open PR conflicts with its base branch, the stage of its Issue or request is \`conflict\`. When the Repo requires an up-to-date branch and the PR is behind its base branch, the stage is \`behind\`. Lander tells the agent of the PR to update the branch, so do not update it yourself. The line shows \`■ needs you\` only when that agent stops.
- Each agent runs in its own Rex tab. Use the Rex skill for Rex, for example to read the screen of the tab of an agent by the ID that \`lander status\` gives.
- Use the \`lander\` CLI in any way that you need.
- To set up or tune Lander, run the \`lander-setup\` skill. If you do not have it, install it with \`${installCommand("lander-setup")}\`. \`lander guide config\` prints the reference of \`config.toml\` and \`.lander.toml\`.`;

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
 * `lander guide`: prints the guide for an agent: what Lander is and how to work with it, the words of `GLOSSARY.md` with no "Words to
 * avoid" table, the usage of each command, and the next setup step of `config.toml`. `lander guide config` prints `docs/configuration.md`. The binary holds both files as
 * text, so the guide matches the installed version. A bad `config.toml` or `.lander.toml` does not stop the guide, which names the repair as its next step.
 */
export async function printGuide(configFile: string, args: readonly string[]): Promise<number> {
  const [part, ...rest] = args;
  if (rest.length > 0 || (part !== undefined && part !== "config")) {
    console.error(usageOf("guide"));
    return 1;
  }
  console.log(part === "config" ? configuration.trimEnd() : [about, words.trimEnd(), `## Commands\n\n${usageOf()}`, `## Setup\n\n${await nextStepText(configFile)}`].join("\n\n"));
  return 0;
}
