import { prepareAgent, type Control, type Target } from "../telemetry/agent.ts";
import type { Launched } from "../telemetry/launch/launch.ts";
import { usageOf } from "./usage.ts";

/** The target of `lander start`: an Issue by its key or URL, a request with no Issue in a Repo, a Project by its title or URL, or a PR by its URL or owner/name#number. */
function targetOf(args: readonly string[]): Target | undefined {
  const [first, second, third, ...rest] = args;
  if (first === undefined || rest.length > 0) return undefined;
  if (first === "--project") return second !== undefined && third === undefined ? { kind: "project", reference: second, repo: undefined } : undefined;
  if (first === "--pr") return second !== undefined && third === undefined ? { kind: "pull_request", reference: second } : undefined;
  if (first !== "--repo") return second === undefined ? { kind: "issue", reference: first } : undefined;
  return second !== undefined && third !== undefined && third.trim() !== "" ? { kind: "request", repo: second, text: third } : undefined;
}

/** Starts the agent, after the yes of the user on the terminal when the start has a question. It gives undefined after a no. */
async function confirmedStart(control: Control, target: Target) {
  const prepared = await prepareAgent(control, target);
  if (prepared.question !== undefined && !confirm(prepared.question)) return undefined;
  return prepared.start();
}

/**
 * The tab of the agent as the user finds it in Rex: its name, or a new tab when Lander chose no name, so Rex shows the title of the
 * harness, and the Rex session. The block ID at the end lets a script or an agent find the tab too.
 */
function tabText({ tab, tabName, rexSession }: Launched): string {
  return `${tabName === undefined ? "a new Rex tab" : `the Rex tab "${tabName}"`} of the Rex session ${rexSession} (${tab.block})`;
}

/**
 * `lander start` starts an agent for the target, prints its tab, and waits for its session, because only this process writes the session.
 * The wait can last until the user answers a question in the agent tab, for example a trust dialog, so the command says that it waits.
 * It exits with 0 when the harness gives the session, and with 1 and the reason for a wrong target, a no, or a start with no session.
 */
export async function startCommand(control: Control, args: readonly string[]): Promise<number> {
  const target = targetOf(args);
  if (target === undefined) {
    console.error(usageOf("start"));
    return 1;
  }
  return confirmedStart(control, target)
    .then(async (launched) => {
      if (launched === undefined) {
        console.error("The agent did not start.");
        return 1;
      }
      console.log(`Agent ${launched.id} runs in ${tabText(launched)}.`);
      console.log(`Lander waits for the session of agent ${launched.id} from its harness. The agent tab can ask you a question first, for example whether you trust the folder.`);
      console.log(`Agent ${launched.id} has the session ${await launched.session}.`);
      return 0;
    })
    .catch((error: Error) => {
      console.error(error.message);
      return 1;
    });
}
