import { expect, test } from "bun:test";
import { answerOf } from "../../../src/harness/flywheel/index.ts";

const fixture = (name: string) => Bun.file(`${import.meta.dir}/fixtures/${name}`).text();

test("the answer is the final message of the chat.terminal record", async () => {
  expect(answerOf(await fixture("ask-ok.jsonl"))).toBe("ok");
});

test("a question that Flywheel does not complete fails with its termination", async () => {
  const output = await fixture("ask-refused.txt");
  expect(() => answerOf(output)).toThrow('Flywheel ended the question with no answer: {"version":2,"deadlineFired":false}');
});
