import { itemText, type AgentNow } from "../board/lines.ts";
import { itemsOf, reviewItems } from "../board/tree.ts";
import type { AgentRow } from "../core/agent.ts";
import { readProjectReviews } from "../core/project.ts";
import { readReviewQueue } from "../core/review-queue.ts";
import { readWork } from "../core/work.ts";
import { type Contact, type Control, watchAgents } from "../telemetry/agent.ts";
import { usageOf } from "./usage.ts";

/** How long `lander status` waits for the first status of the agents that run. A harness can give no status for a long time, for example Flywheel for a tab with no session. */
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
 * `lander status`: prints the board now, from the database, so it needs no board that runs. Each line of the review queue, Project review, Repo, Project,
 * Issue, and request gives the text of `itemText`, with the done Issues too, and a line whose agent runs names the status of the
 * agent and the ID of its Rex tab.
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
  const contacts = await contactsNow(control, work.agents);
  const agents = new Map(work.agents.map((row): [number, AgentNow] => [row.id, { tab: row.block, contact: contacts.get(row.id) }]));
  console.log(items.length === 0 ? "No Repos yet." : items.map((item) => itemText(item, agents)).join("\n"));
  return 0;
}
