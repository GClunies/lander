import { itemText, type MissionNow } from "../board/lines.ts";
import { itemsOf, reviewItems } from "../board/tree.ts";
import type { MissionRow } from "../core/mission.ts";
import { readReviewQueue } from "../core/review-queue.ts";
import { readWork } from "../core/work.ts";
import { type Contact, type Control, watchMissions } from "../telemetry/mission.ts";
import { usageOf } from "./usage.ts";

/** How long `lander status` waits for the first status of the missions that run. A harness can give no status for a long time, for example Flywheel for a tab with no session. */
const statusWait = 2_000;

/** The first contact of each mission, from one watch of each, which stops after the first contact of each mission or after the wait. */
async function contactsNow(control: Control, missions: readonly MissionRow[]): Promise<ReadonlyMap<number, Contact>> {
  const { promise: each, resolve } = Promise.withResolvers<void>();
  const watches = watchMissions(
    control.adapterFor,
    () => {
      if (watches.contacts().size === missions.length) resolve();
    },
    (error) => console.error(error.message),
  );
  watches.update(missions);
  if (missions.length === 0) resolve();
  // The timer of the wait ends with the wait, so the process exits as soon as each mission answers.
  const wait = setTimeout(resolve, statusWait);
  await each;
  clearTimeout(wait);
  const contacts = watches.contacts();
  await watches.stop();
  return contacts;
}

/**
 * `lander status`: prints the board now, from the database, so it needs no board that runs. Each line of the review queue, Repo, Project,
 * Issue, and payload gives the text of `itemText`, with the landed Issues too, and a line whose mission runs names the status of the
 * mission and the ID of its Rex tab.
 */
export async function printStatus(control: Control, args: readonly string[]): Promise<number> {
  if (args.length > 0) {
    console.error(usageOf("status"));
    return 1;
  }
  const { db, config } = control;
  const work = readWork(db, config);
  const view = { closed: new Set<string>(), filter: "", landed: true };
  const items = [...reviewItems(readReviewQueue(db, config.review_queue, config.repos), view), ...itemsOf(work, view)];
  const contacts = await contactsNow(control, work.missions);
  const missions = new Map(work.missions.map((row): [number, MissionNow] => [row.id, { tab: row.block, contact: contacts.get(row.id) }]));
  console.log(items.length === 0 ? "No Repos yet." : items.map((item) => itemText(item, missions)).join("\n"));
  return 0;
}
