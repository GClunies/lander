import type { AbsolutePath } from "../../src/core/config/user-file.ts";
import type { HarnessAdapter, Mission, RexBlockId, SessionId, Status } from "../../src/harness/contract.ts";

/** One status of a tab, and a promise of the next one. The promise gives undefined when the program of the tab exits. */
type Link = { readonly status: Status; readonly next: Promise<Link | undefined> };

/** A Rex tab of the fake harness. It has no latest status after its program exits. */
type Tab = { latest: Link | undefined; settle(next: Link | undefined): void };

/** The fake adapter, with two controls for a test. */
type FakeHarness = HarnessAdapter & {
  /** Stops the program of the tab, as when the user closes the tab. */
  exit(mission: Mission): void;
  /** Gives the tab a status, as the harness does, for example a permission prompt that waits for the user. */
  report(mission: Mission, status: Status): void;
  /** The first prompt of the session, then each fact, in order. */
  prompts(session: SessionId): readonly string[];
};

/** Gives the tab its next status, or ends its statuses when the status is undefined. */
function report(tab: Tab, status: Status | undefined): void {
  const next = Promise.withResolvers<Link | undefined>();
  const link = status && { status, next: next.promise };
  tab.settle(link);
  tab.latest = link;
  tab.settle = next.resolve;
}

/** One turn of the agent: the tab works, and it is idle again on the next tick. A fact that comes in the turn joins the turn. */
function turn(tab: Tab): void {
  report(tab, { kind: "working" });
  setTimeout(() => {
    if (tab.latest !== undefined) report(tab, { kind: "idle" });
  });
}

async function* statuses(tab: Tab | undefined): AsyncGenerator<Status> {
  for (let link = tab?.latest; link !== undefined; link = await link.next) yield link.status;
}

/** A harness with no agent and no Rex, for tests. Each prompt is one turn that ends on the next tick. */
export function fakeHarness(): FakeHarness {
  const prompts = new Map<SessionId, string[]>();
  const tabs = new Map<RexBlockId, Tab>();

  function open(session: SessionId, folder: AbsolutePath): { mission: Mission; tab: Tab } {
    const mission = { session, block: crypto.randomUUID() as RexBlockId, folder };
    const tab: Tab = { latest: undefined, settle: () => undefined };
    report(tab, { kind: "idle" });
    tabs.set(mission.block, tab);
    return { mission, tab };
  }

  function current(mission: Mission): { tab: Tab; status: Status } {
    const tab = tabs.get(mission.block);
    if (tab?.latest === undefined) throw new Error(`The program of the fake tab ${mission.block} exited.`);
    return { tab, status: tab.latest.status };
  }

  return {
    async start({ folder, prompt }) {
      const session = crypto.randomUUID() as SessionId;
      prompts.set(session, [prompt]);
      const { mission, tab } = open(session, folder);
      turn(tab);
      return mission;
    },
    async resume(session, { folder }) {
      if (!prompts.has(session)) throw new Error(`The fake harness has no session ${session}.`);
      return open(session, folder).mission;
    },
    async deliver(mission, fact) {
      const { tab, status } = current(mission);
      prompts.get(mission.session)?.push(fact);
      if (status.kind !== "working") turn(tab);
    },
    status: (mission) => statuses(tabs.get(mission.block)),
    ask: async ({ folder }, question) => `The fake harness got the question "${question}" in ${folder}.`,
    probes: () => ({ subagents: false }),
    exit: (mission) => report(current(mission).tab, undefined),
    report: (mission, status) => report(current(mission).tab, status),
    prompts: (session) => prompts.get(session) ?? [],
  };
}
