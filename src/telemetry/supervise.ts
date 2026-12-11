import type { Config } from "../core/config/load.ts";
import { recordMergeableFacts } from "../core/merge.ts";
import { recordPromoteFacts } from "../core/promote.ts";
import { autoQueue, forgetDeliveries, type MissionRow, readMissions, recordDeliveries, undeliveredSignals } from "../core/mission.ts";
import { type Contact, type Control, missionOf, permits, prepareMission, resumeMission, watchMissions } from "./mission.ts";
import { isQuiet, type Notification } from "./notify.ts";

/**
 * Keeps each mission that runs informed. It watches the status of each mission through the harness contract, and delivers each new
 * signal of its payload as a fact with a link while the status permits it. It resumes a lost mission one time while it runs, unless
 * `auto_resume` is false. When a mission starts to need the user, it sends one notification, unless the channel is "none" or the
 * time is in the quiet time. With an `auto_start_label`, it starts an auto mission for each Issue of the queue, one at a time, while
 * fewer than `max_auto_missions` auto missions run. `reconcile` writes the fact of each PR that is mergeable and of each merge
 * commit that can go to its rung, and reads the missions, the signals, and the queue again. A yes of the user on the board commits a
 * row, so the next `reconcile` writes the fact of that PR or of that promotion. `configure` gives it a new config, for example after the
 * setup wrote `config.toml`, and each later step uses that config.
 */
export function superviseMissions(
  control: Control,
  warn: (message: string) => void,
  notify: ((notification: Notification) => Promise<void>) | undefined,
): { reconcile(): void; configure(config: Config): void; stop(): void } {
  const { db } = control;
  let current = control;
  /** The missions whose delivery runs. */
  const delivering = new Set<number>();
  /** The missions that this process resumed by itself. A mission that is lost again stays lost, and the board shows lost contact. */
  const resumed = new Set<number>();
  /**
   * Whether an auto start runs, and the Issues of the auto starts that failed. A failed start gets no second try while this process
   * runs. One auto start runs at a time, because a start writes the `mission` row that counts its slot only after its tab opens. The
   * session comes later, so this process writes it, and a start whose harness gives no session fails.
   */
  let starting = false;
  const failed = new Set<number>();

  function startAutoMissions(): void {
    const { mission } = current.config;
    if (mission.auto_start_label === undefined || starting) return;
    const { ready, running } = autoQueue(db, mission.auto_start_label);
    const issue = ready.find(({ id }) => !failed.has(id));
    if (issue === undefined || running >= mission.max_auto_missions) return;
    starting = true;
    const fail = (error: unknown) => {
      failed.add(issue.id);
      warn(`The auto mission for ${issue.url} did not start, and Lander does not try it again until telemetry starts again. ${String(error)}`);
    };
    prepareMission(current, { kind: "issue", reference: issue.url }, "auto")
      .then((prepared) => prepared.start())
      .then(
        ({ session }) => {
          starting = false;
          reconcile();
          session.then(reconcile, fail);
        },
        (error: unknown) => {
          starting = false;
          fail(error);
        },
      );
  }

  /**
   * Delivers the new signals in one message, one fact on each line. The `delivery` rows come first, so a crash cannot give a signal two
   * times. A mission gets no signal before its harness gives the session, and the write of the session reads the missions again.
   */
  async function deliver(row: MissionRow): Promise<void> {
    const mission = missionOf(row);
    if (!("session" in mission) || delivering.has(row.id)) return;
    delivering.add(row.id);
    try {
      for (let signals = undeliveredSignals(db, row.id); signals.length > 0 && permits(watches.contacts().get(row.id)); signals = undeliveredSignals(db, row.id)) {
        recordDeliveries(db, row.id, signals);
        try {
          await current.adapterFor(row.harness).deliver(mission, signals.map(({ fact, url }) => `${fact}: ${url}`).join("\n"));
        } catch (error) {
          forgetDeliveries(db, row.id, signals);
          warn(`The delivery to mission ${row.id} failed, and the next status of the mission tries again. ${String(error)}`);
          return;
        }
      }
    } finally {
      delivering.delete(row.id);
    }
  }

  async function resume(row: MissionRow): Promise<void> {
    // A mission with no session has nothing to resume: its start failed, and the start removes it.
    if (!current.config.mission.auto_resume || resumed.has(row.id) || row.session === null) return;
    // The mission can be in a final stage now, or another process resumed it in a new tab.
    const now = readMissions(db, current.config).find(({ id }) => id === row.id);
    if (now?.block !== row.block) return;
    resumed.add(row.id);
    try {
      await resumeMission(current, now);
    } catch (error) {
      warn(`Lander could not resume mission ${row.id}, so the board shows lost contact. ${String(error)}`);
      return;
    }
    reconcile();
  }

  /** The notification of a stop: the mission, the reason that the harness gave, and the way to its tab. Lander knows no other reason. */
  function notifyStop(row: MissionRow, reason: string): void {
    if (notify === undefined || isQuiet(current.config.notifications.quiet_time, current.now())) return;
    const message = `${row.label}. The harness reports: ${reason}. Press t on the board, or run: rex block focus ${row.block}`;
    notify({ title: `Lander: mission ${row.id} needs you`, message }).catch((error: unknown) => warn(`The notification of mission ${row.id} failed. ${String(error)}`));
  }

  function onContact(row: MissionRow, contact: Contact, before: Contact | undefined): void {
    // One stop is one run of needs_user statuses, so the stop gets one notification.
    if (contact.kind === "needs_user" && before?.kind !== "needs_user") notifyStop(row, contact.reason);
    if (contact.kind === "lost") void resume(row);
    else if (permits(contact)) void deliver(row);
  }

  const watches = watchMissions(control.adapterFor, onContact, (error) => warn(error.message));

  function reconcile(): void {
    recordMergeableFacts(db, current.config, current.now);
    recordPromoteFacts(db, current.config, current.now);
    const missions = readMissions(db, current.config);
    watches.update(missions);
    for (const row of missions) if (permits(watches.contacts().get(row.id))) void deliver(row);
    startAutoMissions();
  }

  return {
    reconcile,
    configure(config) {
      current = { ...current, config };
    },
    stop: () => watches.stop(),
  };
}
