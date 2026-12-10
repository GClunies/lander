import { describe, expect, test } from "bun:test";
import type { AbsolutePath, Command } from "../../src/core/config/user-file.ts";
import type { HarnessAdapter, Launch, Mission, Status } from "../../src/harness/contract.ts";

/** What the suite needs to run against one adapter. */
type Subject = {
  readonly adapter: HarnessAdapter;
  /** A Git repo that the harness trusts, so that a start opens no trust dialog. */
  readonly folder: AbsolutePath;
  /** The command of a mission, as a user writes it in the config. */
  readonly command: Command;
  /** The command of the board chat, which the user made read-only. */
  readonly chatCommand: Command;
  /** Stops the program in the tab of the mission, as when the user closes the tab. */
  exit(mission: Mission): void | Promise<void>;
};

// A real harness needs some seconds for each turn.
const timeout = 120_000;
const shortTurn = "Reply with the word ok and nothing else.";
const longTurn = "Count from 1 to 200, with one number on each line.";
const fact = "Reply with the word two and nothing else.";

function watch(adapter: HarnessAdapter, mission: Mission): AsyncIterator<Status> {
  return adapter.status(mission)[Symbol.asyncIterator]();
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

/** Checks each operation of the contract against one adapter. `subject` gives a new adapter and folder for each test. */
export function testContract(harness: string, subject: () => Promise<Subject>): void {
  describe(`the ${harness} adapter`, () => {
    test(
      "start opens a session, and the session is idle after its first turn",
      async () => {
        const { adapter, folder, command, exit } = await subject();
        const mission = await adapter.start({ command, folder, prompt: shortTurn });
        expect(mission.folder).toBe(folder);
        expect(await reach(watch(adapter, mission), "idle")).toBe(true);
        await exit(mission);
      },
      timeout,
    );

    test(
      "deliver gives a fact to an idle session, and the session takes it in one turn",
      async () => {
        const { adapter, folder, command, exit } = await subject();
        const mission = await adapter.start({ command, folder, prompt: shortTurn });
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
        const mission = await adapter.start({ command, folder, prompt: longTurn });
        const statuses = watch(adapter, mission);
        expect(await reach(statuses, "working")).toBe(true);
        await adapter.deliver(mission, fact);
        expect(await reach(statuses, "idle")).toBe(true);
        await exit(mission);
      },
      timeout,
    );

    test(
      "status ends when the program of the tab exits, and at once for a tab that is gone",
      async () => {
        const { adapter, folder, command, exit } = await subject();
        const mission = await adapter.start({ command, folder, prompt: shortTurn });
        const all = Array.fromAsync(adapter.status(mission), ({ kind }) => kind);
        expect(await reach(watch(adapter, mission), "idle")).toBe(true);
        await exit(mission);
        expect(await all).toContain("idle");
        expect(await Array.fromAsync(adapter.status(mission))).toEqual([]);
      },
      timeout,
    );

    test(
      "resume opens a new tab on the session, and the session takes a fact",
      async () => {
        const { adapter, folder, command, exit } = await subject();
        const launch: Launch = { command, folder };
        const first = await adapter.start({ ...launch, prompt: shortTurn });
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
