import { expect, test } from "bun:test";
import { recordsOf, statusOf } from "../../../src/harness/program-status.ts";

// The fixtures are outputs of `com.superlogical.terminal.program_status` for tabs where claude 2.1.332 ran.
const statusIn = async (name: string) => statusOf(recordsOf(await Bun.file(`${import.meta.dir}/fixtures/${name}`).text()));

test("Claude is idle when it starts, works in a turn, and is idle after the turn", async () => {
  expect(await statusIn("status-startup.json")).toEqual({ kind: "idle" });
  expect(await statusIn("status-turn.json")).toEqual({ kind: "working" });
  expect(await statusIn("status-done.json")).toEqual({ kind: "idle" });
});

test("the trust dialog of a new folder needs the user for a permission", async () => {
  expect(await statusIn("status-trust.json")).toEqual({ kind: "needs_user", reason: "permission" });
});

test("a question of Claude needs the user while the record of its tool call still works", async () => {
  expect(await statusIn("status-question.json")).toEqual({ kind: "needs_user", reason: "question" });
});

test("the record of a tool call does not change the status of the root record", async () => {
  expect(await statusIn("status-tool.json")).toEqual({ kind: "working" });
});

test("a tab whose program reported no status has no status yet", async () => {
  expect(await statusIn("status-none.json")).toBeUndefined();
});
