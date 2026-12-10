import { forgetDeliveries, type MissionRow, readMissions, recordDeliveries, undeliveredSignals } from "../core/mission.ts";
import { type Contact, type Control, missionOf, resumeMission, watchContact } from "./mission.ts";

/** The watch of one tab of a mission: the last contact, and whether a delivery runs. */
type Watch = { block: string; contact: Contact | undefined; delivering: boolean; stop: () => void };

/** A delivery is possible only while the session is working or idle, as the harness contract states. */
function permits(contact: Contact | undefined): boolean {
  return contact?.kind === "working" || contact?.kind === "idle";
}

/**
 * Keeps each mission that runs informed. It watches the status of each mission through the harness contract, and delivers each new
 * signal of its payload as a fact with a link while the status permits it. It resumes a lost mission one time while it runs, unless
 * `auto_resume` is false. `reconcile` reads the missions and the signals again.
 */
export function superviseMissions(control: Control, warn: (message: string) => void): { reconcile(): void; stop(): void } {
  const { db } = control;
  const watches = new Map<number, Watch>();
  /** The missions that this process resumed by itself. A mission that is lost again stays lost, and the board shows lost contact. */
  const resumed = new Set<number>();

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

  function watch(row: MissionRow): Watch {
    const watched: Watch = { block: row.block, contact: undefined, delivering: false, stop: () => undefined };
    const onContact = (contact: Contact) => {
      watched.contact = contact;
      if (contact.kind === "lost") void resume(row, watched);
      else if (permits(contact)) void deliver(row, watched);
    };
    watched.stop = watchContact(control.adapterFor(row.harness), missionOf(row), onContact, (error) => warn(error.message));
    return watched;
  }

  function reconcile(): void {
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
  }

  return {
    reconcile,
    stop() {
      for (const known of watches.values()) known.stop();
      watches.clear();
    },
  };
}
