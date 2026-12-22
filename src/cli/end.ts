import { findIssue } from "../core/agent.ts";
import { closeTab } from "../harness/rex.ts";
import type { Control } from "../telemetry/agent.ts";
import { prepareEnd } from "../telemetry/end.ts";
import { usageOf } from "./usage.ts";

/**
 * `lander end <issue> [--yes]` ends the agent of the Issue with that key or URL, as `E` on the board does: it prints the question, which
 * names the commits of the work of the agent that are not on the default branch, and on a terminal it asks for a yes, unless `--yes` is
 * given. Off a terminal with no `--yes` it ends nothing, because an agent or a script cannot answer.
 */
export async function endCommand(control: Control, args: readonly string[]): Promise<number> {
  const yes = args.includes("--yes");
  const [reference, ...rest] = args.filter((arg) => arg !== "--yes");
  if (reference === undefined || reference.startsWith("--") || rest.length > 0) {
    console.error(usageOf("end"));
    return 1;
  }
  return endIssueAgent(control, reference, yes).catch((error: unknown) => {
    if (!(error instanceof Error)) throw error;
    console.error(error.message);
    return 1;
  });
}

async function endIssueAgent(control: Control, reference: string, yes: boolean): Promise<number> {
  const issue = findIssue(control.db, reference, control.config.repos);
  if (issue.agent_id === null) throw new Error(`${issue.key} has no agent.`);
  const { question, end } = await prepareEnd(control, issue.agent_id, closeTab);
  if (!yes && process.stdin.isTTY !== true) throw new Error(`${question}\nOff a terminal Lander cannot ask, so give --yes to end agent ${issue.agent_id}.`);
  if (yes) console.log(question);
  else if (!confirm(question)) {
    console.error("Lander ended no agent.");
    return 1;
  }
  console.log(await end());
  return 0;
}
