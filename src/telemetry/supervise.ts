import type { Config } from "../core/config/load.ts";
import { recordMergeableFacts } from "../core/merge.ts";
import { recordPromoteFacts } from "../core/promote.ts";
import { autoQueue, deliverSignals, type MissionRow, readMissions, undeliveredSignals } from "../core/mission.ts";
import type { Mission } from "../harness/contract.ts";
import { type Contact, type Control, missionOf, permits, prepareMission, resumeMission, watchMissions } from "./mission.ts";
import { isQuiet, type Notification } from "./notify.ts";
import type { Pending } from "./process/socket.ts";
import { factLine } from "./prompt.ts";

/**
 * Keeps each mission that runs informed. It watches the status of each mission through the harness contract, and delivers each new
 * signal of its payload as a line with its ID, the fact, and a link while the status permits it. It resumes a lost mission one time
 * while it runs, unless `auto_resume` is false. When a mission starts to need the user, it sends one notification, unless the channel is "none" or the
 * time is in the quiet time. With an `auto_start_label`, it starts an auto mission for each Issue of the queue, one at a time, while
 * fewer than `max_auto_missions` auto missions run. `reconcile` writes the fact of each PR that is mergeable and of each merge
 * commit that can go to its rung, and reads the missions, the signals, and the queue again. A yes of the user on the board commits a
 * row, so the next `reconcile` writes the fact of that PR or of that promotion. `configure` gives it a new config, for example after the
 * setup wrote `config.toml`, and each later step uses that config. `stop` starts no new step and stops the watches. It gives each step
 * that runs, and a promise that ends when each step and each watch ends, so the exit of the process leaves no process of a watch.
 */
export function superviseMissions(
  control: Control,
  warn: (message: string) => void,
  notify: ((notification: Notification) => Promise<void>) | undefined,
): { reconcile(): void; configure(config: Config): void; stop(): { readonly pending: readonly Pending[]; readonly ended: Promise<void> } } {
  const { db } = control;
  let current = control;
  let stopped = false;
  /** Each step that runs: a delivery, an auto start, an auto mission that waits for its session, or a resume. */
  const running = new Map<Pending, Promise<void>>();
  /** The missions that this process resumed by itself. A mission that is lost again stays lost, and the board shows lost contact. */
  const resumed = new Set<number>();
  /** The Issues of the auto starts that failed. A failed start gets no second try while this process runs. */
  const failed = new Set<number>();

  const runs = (match: (pending: Pending) => boolean) => [...running.keys()].some(match);

  /** Keeps the step in `running` until it ends, and gives a promise that ends after that. */
  function track(pending: Pending, step: Promise<void>): Promise<void> {
    running.set(pending, step);
    return step.finally(() => running.delete(pending));
  }

  /**
   * One auto start runs at a time, because a start writes the `mission` row that counts its slot only after its tab opens. The session
   * comes later, so this process writes it, and a start whose harness gives no session fails.
   */
  function startAutoMissions(): void {
    const { mission } = current.config;
    if (stopped || mission.auto_start_label === undefined || runs(({ kind }) => kind === "start")) return;
    const { ready, running: count } = autoQueue(db, mission.auto_start_label);
    const issue = ready.find(({ id }) => !failed.has(id));
    if (issue === undefined || count >= mission.max_auto_missions) return;
    void track({ kind: "start", issue: issue.url }, startAuto(issue)).then(reconcile);
  }

  async function startAuto(issue: { id: number; url: string }): Promise<void> {
    const fail = (error: unknown) => {
      failed.add(issue.id);
      warn(`The auto mission for ${issue.url} did not start, and Lander does not try it again until telemetry starts again. ${String(error)}`);
    };
    try {
      const { id, session } = await (await prepareMission(current, { kind: "issue", reference: issue.url }, "auto")).start();
      void track({ kind: "session", mission: id }, session.then(reconcile, fail));
    } catch (error) {
      fail(error);
    }
  }

  /**
   * Delivers the new signals in one message, one line for each signal, with `deliverSignals`. So a stop that ends the process during a
   * delivery leaves its rows not finished, and the next process delivers the signals again with the mark of a fact that can be a repeat.
   * A mission gets no signal before its harness gives the session, and the write of the session reads the missions again.
   */
  function deliver(row: MissionRow): void {
    const mission = missionOf(row);
    if (stopped || !("session" in mission) || runs((pending) => pending.kind === "delivery" && pending.mission === row.id)) return;
    void track({ kind: "delivery", mission: row.id }, deliverEach(row, mission));
  }

  async function deliverEach(row: MissionRow, mission: Mission): Promise<void> {
    for (let signals = undeliveredSignals(db, row.id); !stopped && signals.length > 0 && permits(watches.contacts().get(row.id)); signals = undeliveredSignals(db, row.id)) {
      const message = signals.map(factLine).join("\n");
      try {
        await deliverSignals(db, row.id, signals, () => current.adapterFor(row.harness).deliver(mission, message));
      } catch (error) {
        warn(`The delivery to mission ${row.id} failed, and the next status of the mission tries again. ${String(error)}`);
        return;
      }
    }
  }

  function resume(row: MissionRow): void {
    // A mission with no session has nothing to resume: its start failed, and the start removes it.
    if (stopped || !current.config.mission.auto_resume || resumed.has(row.id) || row.session === null) return;
    // The mission can be in a final stage now, or another process resumed it in a new tab.
    const now = readMissions(db, current.config).find(({ id }) => id === row.id);
    if (now?.block !== row.block) return;
    resumed.add(row.id);
    void track(
      { kind: "resume", mission: row.id },
      resumeMission(current, now).then(reconcile, (error: unknown) => warn(`Lander could not resume mission ${row.id}, so the board shows lost contact. ${String(error)}`)),
    );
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
    if (contact.kind === "lost") resume(row);
    else if (permits(contact)) deliver(row);
  }

  const watches = watchMissions(control.adapterFor, onContact, (error) => warn(error.message));

  function reconcile(): void {
    if (stopped) return;
    recordMergeableFacts(db, current.config, current.now);
    recordPromoteFacts(db, current.config, current.now);
    const missions = readMissions(db, current.config);
    watches.update(missions);
    for (const row of missions) if (permits(watches.contacts().get(row.id))) deliver(row);
    startAutoMissions();
  }

  /** Ends when no step runs. An auto start that ends can add the wait for its session. */
  async function idle(): Promise<void> {
    while (running.size > 0) await Promise.allSettled(running.values());
  }

  return {
    reconcile,
    configure(config) {
      current = { ...current, config };
    },
    stop() {
      stopped = true;
      const watched = watches.stop();
      return { pending: [...running.keys()], ended: Promise.all([watched, idle()]).then(() => undefined) };
    },
  };
}
