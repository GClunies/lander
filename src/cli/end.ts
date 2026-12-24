import { endAsDone, findIssue, pullRequestAgent } from "../core/agent.ts";
import { closeTab } from "../harness/rex.ts";
import type { Control } from "../telemetry/agent.ts";
import { prepareEnd } from "../telemetry/end.ts";
import type { PullRequestName } from "../core/review-queue.ts";
import { pullRequestNamed } from "../telemetry/github.ts";
import { usageOf } from "./usage.ts";

/**
 * `lander end <issue> [--yes]` ends the agent of the Issue with that key or URL, as `E` on the board does: it prints the question, which
 * names the commits of the work of the agent that are not on the default branch, and on a terminal it asks for a yes, unless `--yes` is
 * given. Off a terminal with no `--yes`, a closing report on stdin ends the agent at done, as its first prompt tells it, and the reference
 * can also be a PR of its request. Off a terminal with no `--yes` and no report it ends nothing, because an agent or a script cannot answer.
 */
export async function endCommand(control: Control, args: readonly string[]): Promise<number> {
  const yes = args.includes("--yes");
  const [reference, ...rest] = args.filter((arg) => arg !== "--yes");
  if (reference === undefined || reference.startsWith("--") || rest.length > 0) {
    console.error(usageOf("end"));
    return 1;
  }
  const report = yes || process.stdin.isTTY === true ? "" : (await Bun.stdin.text()).trim();
  try {
    return report === "" ? await endIssueAgent(control, reference, yes) : endDone(control, reference, report);
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    console.error(error.message);
    return 1;
  }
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

/** The PR that the reference names, or undefined for a reference that names no PR, for example the key or the URL of an Issue. */
function pullRequestOf(reference: string): PullRequestName | undefined {
  try {
    return pullRequestNamed(reference);
  } catch {
    return undefined;
  }
}

/** The agent of the Issue, or of the request whose PR Lander follows, that the reference names, or the reason that it names none. */
function agentNamed({ db, config }: Control, reference: string): number {
  const pull = pullRequestOf(reference);
  if (pull !== undefined) {
    const agent = pullRequestAgent(db, pull.github_repo, pull.number);
    if (agent === undefined) throw new Error(`Lander follows no PR ${pull.github_repo}#${pull.number} of an agent.`);
    return agent;
  }
  const issue = findIssue(db, reference, config.repos);
  if (issue.agent_id === null) throw new Error(`${issue.key} has no agent.`);
  return issue.agent_id;
}

/**
 * Ends the agent at done with the closing report, and keeps its rows. Telemetry cleans up its tab, its worktree, and its branch after its turn.
 * Text on stdin whose first line is not `Done` is no closing report, so it ends nothing.
 */
function endDone(control: Control, reference: string, report: string): number {
  if (report.split("\n", 1)[0]?.trim() !== "Done") throw new Error("A closing report starts with the line Done, so Lander ended no agent.");
  const agent = agentNamed(control, reference);
  endAsDone(control.db, agent, report, control.now());
  console.log(`Agent ${agent} ended. When its turn ends, telemetry closes its Rex tab, removes its worktree, and deletes its branch.`);
  return 0;
}
