import { expect, test } from "bun:test";
import { statusIn } from "../../../src/harness/program-status.ts";

// The fixtures are outputs of `com.superlogical.terminal.program_status` for tabs where claude 2.1.332 ran.
const statusOf = async (name: string) => statusIn(await Bun.file(`${import.meta.dir}/fixtures/${name}`).text());

test("Claude is idle when it starts, works in a turn, and is idle after the turn", async () => {
  expect(await statusOf("status-startup.json")).toEqual({ kind: "idle" });
  expect(await statusOf("status-turn.json")).toEqual({ kind: "working" });
  expect(await statusOf("status-done.json")).toEqual({ kind: "idle" });
});

test("the trust dialog of a new folder needs the user for a permission", async () => {
  expect(await statusOf("status-trust.json")).toEqual({ kind: "needs_user", reason: "permission" });
});

test("a question of Claude needs the user while the record of its tool call still works", async () => {
  expect(await statusOf("status-question.json")).toEqual({ kind: "needs_user", reason: "question" });
});

test("the record of a tool call does not change the status of the root record", async () => {
  expect(await statusOf("status-tool.json")).toEqual({ kind: "working" });
});

test("a tab whose program reported no status has no status yet", async () => {
  expect(await statusOf("status-none.json")).toBeUndefined();
});
