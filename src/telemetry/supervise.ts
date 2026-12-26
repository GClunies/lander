import type { Config } from "../core/config/load.ts";
import { recordDoneFacts } from "../core/done.ts";
import { mergeKindOf, recordMergeableFacts } from "../core/merge.ts";
import { recordPromoteFacts } from "../core/promote.ts";
import { deliverSignals, type AgentRow, endingAgents, readAgents, undeliveredSignals } from "../core/agent.ts";
import { type HistoryState, type NeedsYouReason, recordState } from "../core/metrics/history.ts";
import { readWorkRows } from "../core/rows.ts";
import { isFinal, olderPullRequestOpen, type Stage, stage } from "../core/stage.ts";
import type { Agent } from "../harness/contract.ts";
import { type AgentState, agentOf, agentState, canResume, type Contact, type Control, permits, resumeAgent, type Tabs, watchAgents } from "./agent.ts";
import { cleanUp } from "./end.ts";
import { isQuiet, type Notification } from "./notify.ts";
import type { Pending, Resumed } from "./process/socket.ts";
import { factLine } from "./prompt.ts";

/** What the notification of an agent that needs the user says of the reason, and what `t` on the board does then. */
function needText(reason: NeedsYouReason, row: AgentRow): string {
  switch (reason) {
    case "stuck":
      return "It is stuck: its turn ended, and only you can move it. Press t on the board to go to its tab.";
    case "lost":
      return row.session === null
        ? "Lander lost contact with it before its harness gave a session. Press t on the board to close its tab and remove it, so its work can start again."
        : "Lander lost contact with it and did not resume it. Press t on the board to resume it.";
    default:
      return `The harness reports: ${reason}. Press t on the board to go to its tab.`;
  }
}

/**
 * The state of an agent on a line, as its history holds it, with the stage of the line: a harness turn runs while the harness reports a
 * turn, the agent waits while it works with no turn, for example idle or lost while telemetry can resume it, or it needs the user.
 */
function historyOf(state: AgentState, contact: Contact, stage: Stage["kind"] | null): HistoryState {
  if (state.kind === "needs_you") return { kind: "needs_you", reason: state.reason, stage };
  return { kind: contact.kind === "working" ? "turn" : "waiting", reason: null, stage };
}

/**
 * Keeps each agent that runs informed. It watches the status of each agent through the harness contract, and delivers each new
 * signal of its Issues and its request as a line with its ID, the fact, and a link while the status permits it, also to a stuck agent,
 * because a new fact can wake it. It resumes a lost agent one time while it runs, when `canResume` holds and no resume of the agent
 * runs, at the lost contact and at each `reconcile`, so an agent that `canResume` allows later, for example after `auto_resume` turned
 * on, resumes too. When a resume ends, with or without success, `onResumed` gets each resume that ended, so the board and `lander status`
 * show what telemetry can still resume. With `rexFound` false, the process found no rex, so it watches no agent: it delivers no signal,
 * resumes no agent, and writes no warning for an agent. At each status of an agent, at each `reconcile`, and after each resume, it
 * decides the state of each agent with `agentState`, one state for each Issue or request of the agent, and the agent needs the user
 * when one of them does. Each state that differs from the newest `agent_state` row of the agent gets a row of its history, with the stage
 * of the line that decided it, and `stop` writes that telemetry observes no agent that runs from then. When an agent starts to need the
 * user, it sends one notification with the reason, and none again until the agent works, unless the channel is "none" or the time is
 * in the quiet time. It keeps that per tab, so an agent that ended leaves nothing for a new agent that gets its ID. It starts no agent:
 * only the user starts one. `reconcile` writes the fact of each PR that is mergeable, of each merge commit that can go to its rung, and
 * of each Issue or request that is done, and reads the agents and the signals again. It also watches each agent that ended and keeps its rows, and when the turn of that agent has ended, idle or lost, it
 * closes its tab with `close`, removes its worktree, and deletes its branch one time. A yes of the user on the board to a promotion
 * commits a row, so the next `reconcile` writes the fact of that promotion. `configure` gives it a new config, for example after the
 * setup wrote `config.toml`, and each later step uses that config. `stop` starts no new step and stops the watches. It gives each step
 * that runs, and a promise that ends when each step and each watch ends, so the exit of the process leaves no process of a watch.
 */
export function superviseAgents(
  control: Control,
  warn: (message: string) => void,
  notify: ((notification: Notification) => Promise<void>) | undefined,
  rexFound: boolean,
  onResumed: (resumed: readonly Resumed[]) => void,
  close: Tabs["close"],
): { reconcile(): void; configure(config: Config): void; stop(): { readonly pending: readonly Pending[]; readonly ended: Promise<void> } } {
  const { db } = control;
  let current = control;
  let stopped = false;
  /** Each step that runs: a delivery, a resume, or a cleanup. */
  const running = new Map<Pending, Promise<void>>();
  /** Each resume by this process that ended. An agent that is lost again stays lost, and it needs the user. */
  const resumed: Resumed[] = [];
  /** The tabs of the agents whose last state needs the user, so each of them got its one notification. */
  const needingYou = new Set<string>();
  const works = db.query<{ id: number }, [number]>("SELECT id FROM work WHERE agent_id = ?");
  /** The agents that ended and wait for their cleanup, as the last `reconcile` read them. */
  let ending = new Set<number>();
  /** The agents whose cleanup failed in this process. The next telemetry process tries again, so a fault gives one warning. */
  const unclean = new Set<number>();

  const runs = (match: (pending: Pending) => boolean) => [...running.keys()].some(match);
  const resumable = (row: AgentRow) => canResume(row, { autoResume: current.config.agent.auto_resume, rexFound, resumed });
  /** Whether the turn of the agent has ended: it is idle, or its tab is gone. */
  const turnEnded = (contact: Contact | undefined) => contact?.kind === "idle" || contact?.kind === "lost";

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

  /** Resumes the lost agent, and when the resume ends, it adds the resume to `resumed`, tells `onResumed`, and reconciles. */
  function resume(row: AgentRow): void {
    // An agent with no session has nothing to resume: its start removes it when the harness gives no session, and `goToAgent` removes it when it is lost after its start process stopped.
    if (stopped || row.session === null || !resumable(row) || runs((pending) => pending.kind === "resume" && pending.agent === row.id)) return;
    const { session, block: from } = row;
    // The agent can have ended now, or another process resumed it in a new tab.
    const now = readAgents(db, current.config).find(({ id }) => id === row.id);
    if (now?.block !== from) return;
    track(
      { kind: "resume", agent: row.id },
      resumeAgent(current, now, "telemetry")
        .then(
          () => true,
          (error: unknown) => {
            warn(`Lander could not resume agent ${row.id}, so the board shows lost contact. ${String(error)}`);
            return false;
          },
        )
        .then((moved) => {
          resumed.push({ session, from, moved });
          onResumed([...resumed]);
          // The reconcile watches the new tab of a resumed agent first, so the lost contact of its old tab decides no state.
          reconcile();
        }),
    );
  }

  /** Cleans up the agent that ended, one time, after its turn ended. A cleanup that fails gives a warning, and the next telemetry process tries again. */
  function clean(row: AgentRow): void {
    if (stopped || unclean.has(row.id) || runs((pending) => pending.kind === "cleanup" && pending.agent === row.id)) return;
    track(
      { kind: "cleanup", agent: row.id },
      cleanUp(db, row, close, current.now).then(
        (text) => {
          console.log(text);
          reconcile();
        },
        (error: unknown) => {
          unclean.add(row.id);
          warn(`Lander could not clean up agent ${row.id}, and the next telemetry process tries again. ${String(error)}`);
        },
      ),
    );
  }

  /**
   * The state of the agent with the contact, with the stage of the line that decided it. An agent with Issues or a request has one state
   * for each of them that is not done, from its stage and, in `mergeable`, the merge action of its PR, and it needs the user when one of
   * them does, else the first of them decides. When each of them is done, only the end of the agent moves it, and the first of them gives
   * the stage. An agent with neither is a review agent or a Project-review agent, with no stage.
   */
  function stateOf(row: AgentRow, contact: Contact): HistoryState {
    const facts = { contact, firstPrompt: row.session !== null, undelivered: undeliveredSignals(db, row.id).length > 0, resumable: resumable(row) };
    const lines = works.all(row.id).map(({ id }) => {
      const work = readWorkRows(db, id);
      return { work, now: stage(work) };
    });
    const [first] = lines;
    if (first === undefined) return historyOf(agentState(facts, { kind: "review" }), contact, null);
    const [open, ...more] = lines.filter(({ now }) => !isFinal(now));
    if (open === undefined) return historyOf(agentState(facts, { kind: "done" }), contact, first.now.kind);
    const states = [open, ...more].map(({ work, now }) =>
      historyOf(agentState(facts, { kind: "work", stage: now, olderOpen: olderPullRequestOpen(work.pullRequests), merge: mergeKindOf(db, current.config, now) }), contact, now.kind),
    );
    return states.find(({ kind }) => kind === "needs_you") ?? historyOf({ kind: "working" }, contact, open.now.kind);
  }

  /**
   * Decides the state of the agent, writes it to the history of the agent, and sends one notification when it starts to need the user. A
   * contact that is undefined changes nothing.
   */
  function evaluate(row: AgentRow, contact: Contact | undefined): void {
    if (contact === undefined) return;
    const state = stateOf(row, contact);
    recordState(db, row, state, current.now());
    if (state.kind !== "needs_you") needingYou.delete(row.block);
    else if (!needingYou.has(row.block)) {
      needingYou.add(row.block);
      notifyNeed(row, state.reason);
    }
  }

  /** The notification of an agent that needs the user: the agent, the reason, and what `t` on the board does. */
  function notifyNeed(row: AgentRow, reason: NeedsYouReason): void {
    if (notify === undefined || isQuiet(current.config.notifications.quiet_time, current.now())) return;
    const message = `${row.label}. ${needText(reason, row)}`;
    notify({ title: `Lander: agent ${row.id} needs you`, message }).catch((error: unknown) => warn(`The notification of agent ${row.id} failed. ${String(error)}`));
  }

  /**
   * Cleans up an agent that ended when its turn has ended, and gives it nothing else. Resumes an agent that runs when its contact is lost,
   * delivers to it when its contact permits it, and decides its state.
   */
  function act(row: AgentRow, contact: Contact | undefined): void {
    if (ending.has(row.id)) {
      if (turnEnded(contact)) clean(row);
      return;
    }
    if (contact?.kind === "lost") resume(row);
    else if (permits(contact)) deliver(row);
    evaluate(row, contact);
  }

  const watches = watchAgents(control.adapterFor, act, (error) => warn(error.message));

  function reconcile(): void {
    if (stopped) return;
    recordMergeableFacts(db, current.config, current.now);
    recordPromoteFacts(db, current.config, current.now);
    recordDoneFacts(db, current.now);
    const agents = readAgents(db, current.config);
    const ended = endingAgents(db);
    ending = new Set(ended.map(({ id }) => id));
    watches.update(rexFound ? [...agents, ...ended] : []);
    const contacts = watches.contacts();
    for (const row of [...agents, ...ended]) act(row, contacts.get(row.id));
  }

  return {
    reconcile,
    configure(config) {
      current = { ...current, config };
    },
    stop() {
      stopped = true;
      const watched = watches.stop();
      // After the watches stop, no state of an agent is decided, so this row stays the newest until the next telemetry process observes the agent.
      for (const row of readAgents(db, current.config)) recordState(db, row, { kind: "unobserved", reason: null, stage: null }, current.now());
      return { pending: [...running.keys()], ended: Promise.all([watched, Promise.allSettled(running.values())]).then(() => undefined) };
    },
  };
}
