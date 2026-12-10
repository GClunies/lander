import { expect, test } from "bun:test";
import { answerOf } from "../../../src/harness/openai/index.ts";

const fixture = (name: string) => Bun.file(`${import.meta.dir}/fixtures/${name}`).text();

test("the answer is the text of the last agent message", async () => {
  expect(answerOf(await fixture("exec-ok.jsonl"))).toBe("ok");
});

test("the answer of a turn that ran a command is the agent message, not the output of the command", async () => {
  expect(answerOf(await fixture("exec-read-only.jsonl"))).toBe("I couldn’t create `ask.txt` because this workspace is read-only.");
});
