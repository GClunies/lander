import { expect, test } from "bun:test";
import type { RexBlockId, Status } from "../../src/harness/contract.ts";
import { afterEvent, type ProgramRecords, recordsOf, statusOf } from "../../src/harness/program-status.ts";

// The events and the records come from real runs: Codex in a tab, and a program in a tab that sends OSC 7501 reports.
const fixture = async (name: string) => (await Bun.file(`${import.meta.dir}/fixtures/${name}`).text()).trim().split("\n");
const codexTab = "block:01a26116-8a6a-7ab6-bddf-3bde1db572a4" as RexBlockId;
const trustTab = "block:01a26112-6af9-737e-9fdd-39e3ac0719f8" as RexBlockId;
const programTab = "block:01a2611f-e5be-7dbb-8ec3-12835c539f23" as RexBlockId;
const treeTab = "block:01a26158-a300-730d-bac0-bc6c48a3cff5" as RexBlockId;
const none: ProgramRecords = new Map();

/** The statuses that the records give after each event, with no repeat and no missing status, as `programStatuses` gives them. */
function statuses(block: RexBlockId, lines: readonly string[], records = none): Status[] {
  const all: Status[] = [];
  const add = (status: Status | undefined) => {
    if (status !== undefined && status !== all.at(-1)) all.push(status);
  };
  add(statusOf(records));
  for (const line of lines) add(statusOf((records = afterEvent(records, block, line))));
  return all;
}

test("a tab works in each turn of Codex, and it is idle when Codex is done", async () => {
  expect(statuses(codexTab, await fixture("rex-codex-turns.jsonl"))).toEqual([
    { kind: "idle" },
    { kind: "working" },
    { kind: "idle" },
    { kind: "working" },
    { kind: "idle" },
  ]);
});

test("the trust dialog of Codex makes the tab need the user for a permission", async () => {
  const [records] = await fixture("rex-program-status.json");
  expect(statusOf(recordsOf(records ?? ""))).toEqual({ kind: "needs_user", reason: "permission" });
  expect(statuses(trustTab, await fixture("rex-codex-trust.jsonl"))).toEqual([{ kind: "needs_user", reason: "permission" }]);
});

test("a record that the program clears no longer counts, and a question makes the tab need the user", async () => {
  expect(statuses(programTab, await fixture("rex-clear.jsonl"))).toEqual([
    { kind: "needs_user", reason: "permission" },
    { kind: "idle" },
    { kind: "working" },
    { kind: "needs_user", reason: "question" },
    { kind: "idle" },
  ]);
});

test("a clear removes the records below the cleared record", async () => {
  const [root, parent, child, clear] = await fixture("rex-clear-tree.jsonl");
  expect(statuses(treeTab, [root ?? "", parent ?? "", child ?? "", clear ?? ""])).toEqual([
    { kind: "working" },
    { kind: "needs_user", reason: "question" },
    { kind: "working" },
  ]);
});

test("a tab has no status after Rex removes each record of the tab, for a clear with no ID and when the program exits", async () => {
  const lines = await fixture("rex-clear-tree.jsonl");
  const after = (count: number) => statusOf(lines.slice(0, count).reduce((records, line) => afterEvent(records, treeTab, line), none));
  expect(after(6)).toBeUndefined();
  expect(after(8)).toEqual({ kind: "needs_user", reason: "question" });
  expect(after(9)).toBeUndefined();
});

test("the events of another tab give the tab no status", async () => {
  expect(statuses(codexTab, await fixture("rex-codex-trust.jsonl"))).toEqual([]);
});

test("a change that is older than the record that Lander read leaves the record", async () => {
  const lines = await fixture("rex-codex-turns.jsonl");
  const last = lines.findLast((line) => line.includes('"state":"done"')) ?? "";
  const earlier = lines.findLast((line) => line.includes('"state":"working"')) ?? "";
  expect(statuses(codexTab, [last, earlier])).toEqual([{ kind: "idle" }]);
});
