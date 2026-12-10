import { expect, test } from "bun:test";
import { adapterFor } from "../../src/harness/adapters.ts";
import { registration } from "../../src/harness/flywheel/index.ts";

test("the adapter list gives the Flywheel adapter for its harness name", () => {
  expect(adapterFor("flywheel")).toBe(registration.adapter);
  expect(adapterFor("flywheel").probes()).toEqual({ subagents: true, worktrees: "on_request" });
});
