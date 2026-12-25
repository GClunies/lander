import { agentInputsOf, agentStatesOf, itemText } from "../board/lines.ts";
import { agentIdOf, type Item, itemsOf, reviewItems } from "../board/tree.ts";
import type { AgentRow } from "../core/agent.ts";
import { readProjectReviews } from "../core/project.ts";
import { readReviewQueue } from "../core/review-queue.ts";
import { readWork } from "../core/work.ts";
import { type Contact, type Control, watchAgents } from "../telemetry/agent.ts";
import { telemetryLine } from "../telemetry/process/socket.ts";
import { usageOf } from "./usage.ts";

/**
 * How long `lander status` waits for the first status of the agents that run, and for the state line of telemetry. A harness can give no
 * status for a long time, for example Flywheel for a tab with no session.
 */
const statusWait = 2_000;

/** The first contact of each agent, from one watch of each, which stops after the first contact of each agent or after the wait. */
async function contactsNow(control: Control, agents: readonly AgentRow[]): Promise<ReadonlyMap<number, Contact>> {
  const { promise: each, resolve } = Promise.withResolvers<void>();
  const watches = watchAgents(
    control.adapterFor,
    () => {
      if (watches.contacts().size === agents.length) resolve();
    },
    (error) => console.error(error.message),
  );
  watches.update(agents);
  if (agents.length === 0) resolve();
  // The timer of the wait ends with the wait, so the process exits as soon as each agent answers.
  const wait = setTimeout(resolve, statusWait);
  await each;
  clearTimeout(wait);
  const contacts = watches.contacts();
  await watches.stop();
  return contacts;
}

/**
 * `lander status`: prints the board now, from the database, so it needs no board that runs. Each line of the review queue, Project review, owner, Repo, Project,
 * Issue, and request gives the text of `itemText`, with the done Issues too, and a line whose agent runs names the state of the
 * agent with its reason in words and the ID of its Rex tab. The state of a lost agent comes from the state line of telemetry: with no
 * telemetry of this build that answers in the wait, nothing resumes the agent, so it needs the user.
 */
export async function printStatus(control: Control, args: readonly string[]): Promise<number> {
  if (args.length > 0) {
    console.error(usageOf("status"));
    return 1;
  }
  const { db, config } = control;
  const work = readWork(db, config);
  const view = { closed: new Set<string>(), filter: "", done: true };
  const items = [...reviewItems(readReviewQueue(db, config.review_queue, config.repos), readProjectReviews(db, config.repos), view), ...itemsOf(work, view)];
  const [contacts, telemetry] = await Promise.all([contactsNow(control, work.agents), telemetryLine(db.filename, statusWait)]);
  const states = agentStatesOf(items, agentInputsOf(work, contacts, config, telemetry && { kind: "runs", ...telemetry }));
  const textOf = (item: Item) => {
    const agentId = agentIdOf(item);
    const tab = work.agents.find((row) => row.id === agentId)?.block;
    return itemText(item, tab === undefined ? undefined : { tab, state: states.get(item.id) });
  };
  console.log(items.length === 0 ? "No Repos yet." : items.map(textOf).join("\n"));
  return 0;
}
