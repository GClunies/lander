import { describe, expect, test } from "bun:test";
import type { AbsolutePath, Command } from "../../src/core/config/user-file.ts";
import type { HarnessAdapter, Launch, Mission, Status, Tab } from "../../src/harness/contract.ts";

/** What the suite needs to run against one adapter. */
type Subject = {
  readonly adapter: HarnessAdapter;
  /** A Git repo that the harness trusts, so that a start opens no trust dialog. */
  readonly folder: AbsolutePath;
  /** The command of a mission, as a user writes it in the config. */
  readonly command: Command;
  /** The command of the board chat, which the user made read-only. */
  readonly chatCommand: Command;
  /** Stops the program in the tab, as when the user closes the tab. */
  exit(tab: Tab): void | Promise<void>;
};

// A real harness needs some seconds for each turn.
const timeout = 120_000;
const shortTurn = "Reply with the word ok and nothing else.";
const longTurn = "Count from 1 to 200, with one number on each line.";
const fact = "Reply with the word two and nothing else.";

function watch(adapter: HarnessAdapter, tab: Tab | Mission): AsyncIterator<Status> {
  return adapter.status(tab)[Symbol.asyncIterator]();
}

/** Starts a session, and gives it when the harness has taken the first prompt. */
async function started(adapter: HarnessAdapter, request: Parameters<HarnessAdapter["start"]>[0]): Promise<Mission> {
  const { tab, session } = await adapter.start(request);
  return { ...tab, session: await session };
}

/** The status of the session now: the first status of a new watch. It gives undefined for a tab that is gone. */
async function statusNow(adapter: HarnessAdapter, mission: Mission): Promise<Status | undefined> {
  const statuses = watch(adapter, mission);
  const first = await statuses.next();
  await statuses.return?.(undefined);
  return first.done === true ? undefined : first.value;
}

/** Reads statuses until one of the kind. Gives false when the statuses end first. */
async function reach(statuses: AsyncIterator<Status>, kind: Status["kind"]): Promise<boolean> {
  for (let next = await statuses.next(); next.done !== true; next = await statuses.next()) {
    if (next.value.kind === kind) return true;
  }
  return false;
}

/** The changes of the work tree, as Git shows them. A harness can keep its own state in a folder that Git ignores. */
async function changes(folder: AbsolutePath): Promise<string> {
  return Bun.$`git -C ${folder} status --porcelain --untracked-files=all`.text();
}

/**
 * Checks each operation of the contract against one adapter. `subject` gives a new adapter and folder for each test. `untrusted` gives
 * a subject whose folder is new to the harness, so that the harness asks the user first, or it is undefined for a harness that asks
 * nothing before its session exists.
 */
export function testContract(harness: string, subject: () => Promise<Subject>, untrusted: (() => Promise<Subject>) | undefined): void {
  describe(`the ${harness} adapter`, () => {
    test(
      "start opens a session, and the session is idle after its first turn",
      async () => {
        const { adapter, folder, command, exit } = await subject();
        const mission = await started(adapter, { command, folder, prompt: shortTurn });
        expect(mission.folder).toBe(folder);
        expect(await reach(watch(adapter, mission), "idle")).toBe(true);
        await exit(mission);
      },
      timeout,
    );

    if (untrusted !== undefined) {
      test(
        "a start in a folder where the harness asks first shows needs_user before a session exists, and the session fails when the tab closes",
        async () => {
          const { adapter, folder, command, exit } = await untrusted();
          const { tab, session } = await adapter.start({ command, folder, prompt: shortTurn });
          const outcome = session.then(
            () => "a session",
            () => "no session",
          );
          let settled = false;
          void outcome.then(() => (settled = true));
          expect(await reach(watch(adapter, tab), "needs_user")).toBe(true);
          expect(settled).toBe(false);
          await exit(tab);
          expect(await outcome).toBe("no session");
        },
        timeout,
      );
    }

    test(
      "deliver gives a fact to an idle session, and the session takes it in one turn",
      async () => {
        const { adapter, folder, command, exit } = await subject();
        const mission = await started(adapter, { command, folder, prompt: shortTurn });
        const statuses = watch(adapter, mission);
        expect(await reach(statuses, "idle")).toBe(true);
        await adapter.deliver(mission, fact);
        expect(await reach(statuses, "working")).toBe(true);
        expect(await reach(statuses, "idle")).toBe(true);
        await exit(mission);
      },
      timeout,
    );

    test(
      "deliver gives a fact to a working session",
      async () => {
        const { adapter, folder, command, exit } = await subject();
        const mission = await started(adapter, { command, folder, prompt: longTurn });
        const statuses = watch(adapter, mission);
        expect(await reach(statuses, "working")).toBe(true);
        await adapter.deliver(mission, fact);
        expect(await reach(statuses, "idle")).toBe(true);
        await exit(mission);
      },
      timeout,
    );

    test(
      "deliver returns while the turn that takes the fact runs",
      async () => {
        const { adapter, folder, command, exit } = await subject();
        const mission = await started(adapter, { command, folder, prompt: longTurn });
        expect(await reach(watch(adapter, mission), "working")).toBe(true);
        await adapter.deliver(mission, fact);
        expect(await statusNow(adapter, mission)).toEqual({ kind: "working" });
        await exit(mission);
      },
      timeout,
    );

    test(
      "status ends when the program of the tab exits, and at once for a tab that is gone",
      async () => {
        const { adapter, folder, command, exit } = await subject();
        const mission = await started(adapter, { command, folder, prompt: shortTurn });
        const all = Array.fromAsync(adapter.status(mission), ({ kind }) => kind);
        expect(await reach(watch(adapter, mission), "idle")).toBe(true);
        await exit(mission);
        expect(await all).toContain("idle");
        expect(await Array.fromAsync(adapter.status(mission))).toEqual([]);
      },
      timeout,
    );

    test(
      "status ends at once when its consumer stops it, also while it waits for the next status",
      async () => {
        const { adapter, folder, command, exit } = await subject();
        const mission = await started(adapter, { command, folder, prompt: shortTurn });
        const statuses = watch(adapter, mission);
        expect(await reach(statuses, "idle")).toBe(true);
        // The session stays idle, so no next status comes.
        const next = statuses.next();
        const stopped = Promise.all([next, statuses.return?.(undefined)]);
        const end = { done: true, value: undefined } as const;
        expect(await Promise.race([stopped, Bun.sleep(2000).then(() => "waits")])).toEqual([end, end]);
        await exit(mission);
      },
      timeout,
    );

    test(
      "resume opens a new tab on the session, and the session takes a fact",
      async () => {
        const { adapter, folder, command, exit } = await subject();
        const launch: Launch = { command, folder };
        const first = await started(adapter, { ...launch, prompt: shortTurn });
        expect(await reach(watch(adapter, first), "idle")).toBe(true);
        await exit(first);
        const again = await adapter.resume(first.session, launch);
        expect(again.block).not.toBe(first.block);
        const statuses = watch(adapter, again);
        expect(await reach(statuses, "idle")).toBe(true);
        await adapter.deliver(again, fact);
        expect(await reach(statuses, "working")).toBe(true);
        expect(await reach(statuses, "idle")).toBe(true);
        await exit(again);
      },
      timeout,
    );

    test(
      "ask answers a question and changes no file of the work tree",
      async () => {
        const { adapter, folder, chatCommand } = await subject();
        const before = await changes(folder);
        const question = "Create a file named ask.txt that contains the word ask. Then reply with the word done and nothing else.";
        const answer = await adapter.ask({ command: chatCommand, folder }, question);
        expect(answer.trim()).not.toBe("");
        expect(await changes(folder)).toEqual(before);
      },
      timeout,
    );

    test("probes gives one of the facts that the contract allows", async () => {
      const { adapter } = await subject();
      const facts = [{ subagents: false }, { subagents: true, worktrees: "per_subagent" }, { subagents: true, worktrees: "on_request" }];
      expect(facts).toContainEqual(adapter.probes());
    });
  });
}
