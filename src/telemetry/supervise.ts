import type { Config } from "../core/config/load.ts";
import { recordMergeableFacts } from "../core/merge.ts";
import { recordPromoteFacts } from "../core/promote.ts";
import { deliverSignals, type AgentRow, readAgents, undeliveredSignals } from "../core/agent.ts";
import type { Agent } from "../harness/contract.ts";
import { type Contact, type Control, agentOf, permits, resumeAgent, watchAgents } from "./agent.ts";
import { isQuiet, type Notification } from "./notify.ts";
import type { Pending } from "./process/socket.ts";
import { factLine } from "./prompt.ts";

/**
 * Keeps each agent that runs informed. It watches the status of each agent through the harness contract, and delivers each new
 * signal of its Issues and its request as a line with its ID, the fact, and a link while the status permits it. It resumes a lost agent one time
 * while it runs, unless `auto_resume` is false. With `rexFound` false, the process found no rex, so it watches no agent: it delivers no
 * signal, resumes no agent, and writes no warning for an agent. When an agent starts to need the user, it sends one notification, unless the channel is "none" or the
 * time is in the quiet time. It starts no agent: only the user starts one. `reconcile` writes the fact of each PR that is mergeable and
 * of each merge commit that can go to its rung, and reads the agents and the signals again. A yes of the user on the board to a promotion
 * commits a row, so the next `reconcile` writes the fact of that promotion. `configure` gives it a new config, for example after the
 * setup wrote `config.toml`, and each later step uses that config. `stop` starts no new step and stops the watches. It gives each step
 * that runs, and a promise that ends when each step and each watch ends, so the exit of the process leaves no process of a watch.
 */
export function superviseAgents(
  control: Control,
  warn: (message: string) => void,
  notify: ((notification: Notification) => Promise<void>) | undefined,
  rexFound: boolean,
): { reconcile(): void; configure(config: Config): void; stop(): { readonly pending: readonly Pending[]; readonly ended: Promise<void> } } {
  const { db } = control;
  let current = control;
  let stopped = false;
  /** Each step that runs: a delivery or a resume. */
  const running = new Map<Pending, Promise<void>>();
  /** The agents that this process resumed by itself. An agent that is lost again stays lost, and the board shows lost contact. */
  const resumed = new Set<number>();

  const runs = (match: (pending: Pending) => boolean) => [...running.keys()].some(match);

  /** Keeps the step in `running` until it ends. */
  function track(pending: Pending, step: Promise<void>): void {
    running.set(pending, step);
    void step.finally(() => running.delete(pending));
  }

  /**
   * Delivers the new signals in one message, one line for each signal, with `deliverSignals`. So a stop that ends the process during a
   * delivery leaves its rows not finished, and the next process delivers the signals again with the mark of a fact that can be a repeat.
   * An agent gets no signal before its harness gives the session, and the write of the session reads the agents again.
   */
  function deliver(row: AgentRow): void {
    const agent = agentOf(row);
    if (stopped || !("session" in agent) || runs((pending) => pending.kind === "delivery" && pending.agent === row.id)) return;
    track({ kind: "delivery", agent: row.id }, deliverEach(row, agent));
  }

  async function deliverEach(row: AgentRow, agent: Agent): Promise<void> {
    const pending = () => undeliveredSignals(db, row.id);
    for (let signals = pending(); !stopped && signals.length > 0 && permits(watches.contacts().get(row.id)); signals = pending()) {
      const message = signals.map(factLine).join("\n");
      try {
        await deliverSignals(db, row.id, signals, () => current.adapterFor(row.harness).deliver(agent, message));
      } catch (error) {
        warn(`The delivery to agent ${row.id} failed, and the next status of the agent tries again. ${String(error)}`);
        return;
      }
    }
  }

  function resume(row: AgentRow): void {
    // An agent with no session has nothing to resume: its start removes it when the harness gives no session, and `goToAgent` removes it when it is lost after its start process stopped.
    if (stopped || !current.config.agent.auto_resume || resumed.has(row.id) || row.session === null) return;
    // The agent can be in a final stage now, or another process resumed it in a new tab.
    const now = readAgents(db, current.config).find(({ id }) => id === row.id);
    if (now?.block !== row.block) return;
    resumed.add(row.id);
    track(
      { kind: "resume", agent: row.id },
      resumeAgent(current, now).then(reconcile, (error: unknown) => warn(`Lander could not resume agent ${row.id}, so the board shows lost contact. ${String(error)}`)),
    );
  }

  /** The notification of a stop: the agent, the reason that the harness gave, and the way to its tab. Lander knows no other reason. */
  function notifyStop(row: AgentRow, reason: string): void {
    if (notify === undefined || isQuiet(current.config.notifications.quiet_time, current.now())) return;
    const message = `${row.label}. The harness reports: ${reason}. Press t on the board to go to its tab.`;
    notify({ title: `Lander: agent ${row.id} needs you`, message }).catch((error: unknown) => warn(`The notification of agent ${row.id} failed. ${String(error)}`));
  }

  function onContact(row: AgentRow, contact: Contact, before: Contact | undefined): void {
    // One stop is one run of needs_user statuses, so the stop gets one notification.
    if (contact.kind === "needs_user" && before?.kind !== "needs_user") notifyStop(row, contact.reason);
    if (contact.kind === "lost") resume(row);
    else if (permits(contact)) deliver(row);
  }

  const watches = watchAgents(control.adapterFor, onContact, (error) => warn(error.message));

  function reconcile(): void {
    if (stopped) return;
    recordMergeableFacts(db, current.now);
    recordPromoteFacts(db, current.config, current.now);
    const agents = readAgents(db, current.config);
    watches.update(rexFound ? agents : []);
    for (const row of agents) if (permits(watches.contacts().get(row.id))) deliver(row);
  }

  return {
    reconcile,
    configure(config) {
      current = { ...current, config };
    },
    stop() {
      stopped = true;
      const watched = watches.stop();
      return { pending: [...running.keys()], ended: Promise.all([watched, Promise.allSettled(running.values())]).then(() => undefined) };
    },
  };
}
