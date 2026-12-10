import { recordReadyFacts } from "../core/merge.ts";
import { recordPromoteFacts } from "../core/promote.ts";
import { autoQueue, forgetDeliveries, type MissionRow, readMissions, recordDeliveries, undeliveredSignals } from "../core/mission.ts";
import { type Contact, type Control, missionOf, resumeMission, startMission, watchContact } from "./mission.ts";
import { isQuiet, type Notification } from "./notify.ts";

/** The watch of one tab of a mission: the last contact, and whether a delivery runs. */
type Watch = { block: string; contact: Contact | undefined; delivering: boolean; stop: () => void };

/** A delivery is possible only while the session is working or idle, as the harness contract states. */
function permits(contact: Contact | undefined): boolean {
  return contact?.kind === "working" || contact?.kind === "idle";
}

/**
 * Keeps each mission that runs informed. It watches the status of each mission through the harness contract, and delivers each new
 * signal of its payload as a fact with a link while the status permits it. It resumes a lost mission one time while it runs, unless
 * `auto_resume` is false. When a mission starts to need the user, it sends one notification, unless the channel is "none" or the
 * time is in the quiet time. With an `auto_start_label`, it starts an auto mission for each Issue of the queue, one at a time, while
 * fewer than `max_auto_missions` auto missions run. `reconcile` writes the fact of each PR that is ready to merge and of each merge
 * commit that can go to its rung, and reads the missions, the signals, and the queue again. A yes of the user on the board commits a
 * row, so the next `reconcile` writes the fact of that PR or of that promotion.
 */
export function superviseMissions(
  control: Control,
  warn: (message: string) => void,
  notify: ((notification: Notification) => Promise<void>) | undefined,
): { reconcile(): void; stop(): void } {
  const { db } = control;
  const watches = new Map<number, Watch>();
  /** The missions that this process resumed by itself. A mission that is lost again stays lost, and the board shows lost contact. */
  const resumed = new Set<number>();
  /**
   * Whether an auto start runs, and the Issues of the auto starts that failed. A failed start gets no second try while this process
   * runs. One auto start runs at a time, because `git worktree add` fails when another one adds a worktree to the same repo.
   */
  let starting = false;
  const failed = new Set<number>();

  function startAutoMissions(): void {
    const { mission } = control.config;
    if (mission.auto_start_label === undefined || starting) return;
    const { ready, running } = autoQueue(db, mission.auto_start_label);
    const issue = ready.find(({ id }) => !failed.has(id));
    if (issue === undefined || running >= mission.max_auto_missions) return;
    starting = true;
    startMission(control, { kind: "issue", reference: issue.url }, "auto").then(
      () => {
        starting = false;
        reconcile();
      },
      (error: unknown) => {
        starting = false;
        failed.add(issue.id);
        warn(`The auto mission for ${issue.url} did not start, and Lander does not try it again until telemetry starts again. ${String(error)}`);
      },
    );
  }

  /** Delivers the new signals in one message, one fact on each line. The `delivery` rows come first, so a crash cannot give a signal two times. */
  async function deliver(row: MissionRow, watch: Watch): Promise<void> {
    if (watch.delivering) return;
    watch.delivering = true;
    try {
      for (let signals = undeliveredSignals(db, row.id); signals.length > 0 && permits(watch.contact); signals = undeliveredSignals(db, row.id)) {
        recordDeliveries(db, row.id, signals);
        try {
          await control.adapterFor(row.harness).deliver(missionOf(row), signals.map(({ fact, url }) => `${fact}: ${url}`).join("\n"));
        } catch (error) {
          forgetDeliveries(db, row.id, signals);
          warn(`The delivery to mission ${row.id} failed, and the next status of the mission tries again. ${String(error)}`);
          return;
        }
      }
    } finally {
      watch.delivering = false;
    }
  }

  async function resume(row: MissionRow, watched: Watch): Promise<void> {
    if (!control.config.mission.auto_resume || resumed.has(row.id) || watches.get(row.id) !== watched) return;
    // The mission can be in a final stage now, or another process resumed it in a new tab.
    const now = readMissions(db).find(({ id }) => id === row.id);
    if (now?.block !== row.block) return;
    resumed.add(row.id);
    try {
      await resumeMission(control, now);
    } catch (error) {
      warn(`Lander could not resume mission ${row.id}, so the board shows lost contact. ${String(error)}`);
      return;
    }
    reconcile();
  }

  /** The notification of a stop: the mission, the reason that the harness gave, and the way to its tab. Lander knows no other reason. */
  function notifyStop(row: MissionRow, reason: string): void {
    if (notify === undefined || isQuiet(control.config.notifications.quiet_time, control.now())) return;
    const message = `${row.label}. The harness reports: ${reason}. Press t on the board, or run: rex block focus ${row.block}`;
    notify({ title: `Lander: mission ${row.id} needs you`, message }).catch((error: unknown) => warn(`The notification of mission ${row.id} failed. ${String(error)}`));
  }

  function watch(row: MissionRow): Watch {
    const watched: Watch = { block: row.block, contact: undefined, delivering: false, stop: () => undefined };
    const onContact = (contact: Contact) => {
      // One stop is one run of needs_user statuses, so the stop gets one notification.
      if (contact.kind === "needs_user" && watched.contact?.kind !== "needs_user") notifyStop(row, contact.reason);
      watched.contact = contact;
      if (contact.kind === "lost") void resume(row, watched);
      else if (permits(contact)) void deliver(row, watched);
    };
    watched.stop = watchContact(control.adapterFor(row.harness), missionOf(row), onContact, (error) => warn(error.message));
    return watched;
  }

  function reconcile(): void {
    recordReadyFacts(db, control.config, control.now);
    recordPromoteFacts(db, control.config, control.now);
    const missions = readMissions(db);
    for (const row of missions) {
      const known = watches.get(row.id);
      if (known?.block === row.block) {
        if (permits(known.contact)) void deliver(row, known);
        continue;
      }
      known?.stop();
      watches.set(row.id, watch(row));
    }
    for (const [id, known] of watches) {
      if (missions.some((row) => row.id === id)) continue;
      known.stop();
      watches.delete(id);
    }
    startAutoMissions();
  }

  return {
    reconcile,
    stop() {
      for (const known of watches.values()) known.stop();
      watches.clear();
    },
  };
}
