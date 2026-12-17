import { expect, test } from "bun:test";
import { adapterFor } from "../../../src/harness/adapters.ts";
import { registration } from "../../../src/harness/openai/index.ts";

test("the adapter list gives the OpenAI adapter for its harness name", () => {
  expect(adapterFor("openai")).toBe(registration.adapter);
  expect(adapterFor("openai").subagents()).toEqual({ subagents: true, worktrees: "on_request" });
});
