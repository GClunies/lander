import type { AbsolutePath } from "../../src/core/config/user-file.ts";
import type { HarnessAdapter, RexBlockId, SessionId, Status, Tab } from "../../src/harness/contract.ts";
import { stoppable } from "../../src/harness/stoppable.ts";

/** One status of a tab, and a promise of the next one. The promise gives undefined when the program of the tab exits. */
type Link = { readonly status: Status; readonly next: Promise<Link | undefined> };

/** A Rex tab of the fake harness. It has no latest status after its program exits. A tab that asks the user first holds its question until the user answers. */
type FakeTab = { latest: Link | undefined; settle(next: Link | undefined): void; question: PromiseWithResolvers<void> | undefined };

/** The fake adapter, with controls for a test. */
type FakeHarness = HarnessAdapter & {
  /** Makes the harness ask the user first in the folder, as a trust dialog does: a start there needs the user, and its session comes after `answer`. */
  distrust(folder: AbsolutePath): void;
  /** Answers the question of the tab, as the user does in the tab. */
  answer(tab: Tab): void;
  /** Stops the program of the tab, as when the user closes the tab. A question of the tab then gets no answer, so its start gets no session. */
  exit(tab: Tab): void;
  /** Gives the tab a status, as the harness does, for example a permission prompt that waits for the user. */
  report(tab: Tab, status: Status): void;
  /** The first prompt of the session, then each fact, in order. */
  prompts(session: SessionId): readonly string[];
};

/** Gives the tab its next status, or ends its statuses when the status is undefined. */
function report(tab: FakeTab, status: Status | undefined): void {
  const next = Promise.withResolvers<Link | undefined>();
  const link = status && { status, next: next.promise };
  tab.settle(link);
  tab.latest = link;
  tab.settle = next.resolve;
}

/** One turn of the agent: the tab works, and it is idle again on the next tick. A fact that comes in the turn joins the turn. */
function turn(tab: FakeTab): void {
  report(tab, { kind: "working" });
  setTimeout(() => {
    if (tab.latest !== undefined) report(tab, { kind: "idle" });
  });
}

async function* statuses(tab: FakeTab | undefined, stopped: Promise<void>): AsyncGenerator<Status> {
  const end = stopped.then(() => undefined);
  for (let link = tab?.latest; link !== undefined; link = await Promise.race([link.next, end])) yield link.status;
}

/** A harness with no agent and no Rex, for tests. Each prompt is one turn that ends on the next tick. */
export function fakeHarness(): FakeHarness {
  const prompts = new Map<SessionId, string[]>();
  const tabs = new Map<RexBlockId, FakeTab>();
  const distrusted = new Set<AbsolutePath>();

  function open(folder: AbsolutePath): { tab: Tab; state: FakeTab } {
    const tab = { block: crypto.randomUUID() as RexBlockId, folder };
    const state: FakeTab = { latest: undefined, settle: () => undefined, question: undefined };
    report(state, { kind: "idle" });
    tabs.set(tab.block, state);
    return { tab, state };
  }

  function current(tab: Tab): { state: FakeTab; status: Status } {
    const state = tabs.get(tab.block);
    if (state?.latest === undefined) throw new Error(`The program of the fake tab ${tab.block} exited.`);
    return { state, status: state.latest.status };
  }

  /** The session of the first prompt, which the harness takes in one turn. */
  function firstTurn(state: FakeTab, prompt: string): SessionId {
    const session = crypto.randomUUID() as SessionId;
    prompts.set(session, [prompt]);
    turn(state);
    return session;
  }

  return {
    async start({ folder, prompt }) {
      const { tab, state } = open(folder);
      if (!distrusted.has(folder)) return { tab, session: Promise.resolve(firstTurn(state, prompt)) };
      state.question = Promise.withResolvers<void>();
      report(state, { kind: "needs_user", reason: "permission" });
      return { tab, session: state.question.promise.then(() => firstTurn(state, prompt)) };
    },
    async resume(session, { folder }) {
      if (!prompts.has(session)) throw new Error(`The fake harness has no session ${session}.`);
      return { ...open(folder).tab, session };
    },
    async deliver(mission, fact) {
      const { state, status } = current(mission);
      prompts.get(mission.session)?.push(fact);
      if (status.kind !== "working") turn(state);
    },
    status: (tab) => stoppable((stopped) => statuses(tabs.get(tab.block), stopped)),
    ask: async ({ folder }, question) => `The fake harness got the question "${question}" in ${folder}.`,
    probes: () => ({ subagents: false }),
    distrust(folder) {
      distrusted.add(folder);
    },
    answer(tab) {
      const { state } = current(tab);
      state.question?.resolve();
      state.question = undefined;
    },
    exit(tab) {
      const { state } = current(tab);
      state.question?.reject(new Error(`The program of the fake tab ${tab.block} exited before the user answered its question.`));
      report(state, undefined);
    },
    report: (tab, status) => report(current(tab).state, status),
    prompts: (session) => prompts.get(session) ?? [],
  };
}
