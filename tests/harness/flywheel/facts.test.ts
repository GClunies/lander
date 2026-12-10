import { expect, test } from "bun:test";
import { statusNow, turnFactsOf } from "../../../src/harness/flywheel/facts.ts";

const fixture = (name: string) => Bun.file(`${import.meta.dir}/fixtures/${name}`).text();

test("the facts of a chat give each change of its status, and skip the other facts and the log records", async () => {
  const facts = turnFactsOf(await fixture("two-turns.jsonl"));
  expect(facts.map(({ position, status }) => [position, status.kind])).toEqual([
    [685, "working"],
    [705, "idle"],
    [752, "working"],
    [803, "working"],
    [819, "idle"],
  ]);
  expect(statusNow(facts)).toEqual({ kind: "idle" });
});

test("a question of the agent makes the chat need the user", async () => {
  expect(statusNow(turnFactsOf(await fixture("question.jsonl")))).toEqual({ kind: "needs_user", reason: "question" });
});

test("a chat with no turn is idle", () => {
  expect(statusNow([])).toEqual({ kind: "idle" });
});
