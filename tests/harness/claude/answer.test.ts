import { expect, test } from "bun:test";
import { answerOf } from "../../../src/harness/claude/index.ts";

// ask-ok.json is the output of `claude --model haiku --tools Read,Grep,Glob -p --no-session-persistence --output-format json` from claude 2.1.332.
const fixture = Bun.file(`${import.meta.dir}/fixtures/ask-ok.json`).text();

test("the answer is the result of the JSON that Claude prints", async () => {
  expect(answerOf(await fixture)).toBe("ok");
});

test("the answer comes after the output of the startup files of the shell", async () => {
  expect(answerOf(`direnv: loading .envrc\n${await fixture}`)).toBe("ok");
});
