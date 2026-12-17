import { expect, test } from "bun:test";
import { adapterFor } from "../../src/harness/adapters.ts";
import { registration as claude } from "../../src/harness/claude/index.ts";
import { registration } from "../../src/harness/flywheel/index.ts";

test("the adapter list gives the Flywheel adapter for its harness name", () => {
  expect(adapterFor("flywheel")).toBe(registration.adapter);
  expect(adapterFor("flywheel").subagents()).toEqual({ subagents: true, worktrees: "on_request" });
});

test("the adapter list gives the Claude adapter for its harness name", () => {
  expect(adapterFor("claude")).toBe(claude.adapter);
  expect(adapterFor("claude").subagents()).toEqual({ subagents: true, worktrees: "per_subagent" });
});
