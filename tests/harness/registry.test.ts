import { expect, test } from "bun:test";
import { registry } from "../../src/harness/registry.ts";
import type { HarnessSetup } from "../../src/harness/setup.ts";
import { fakeHarness } from "./fake.ts";

const setup: HarnessSetup = { mission: [], chat: [], skills: { home: { reads: true }, repo: { reads: true } } };

test("the registry gives the registration of each harness name", () => {
  const flywheel = { harness: "flywheel", adapter: fakeHarness(), setup } as const;
  const claude = { harness: "claude", adapter: fakeHarness(), setup } as const;
  const registered = registry([flywheel, claude]);
  expect(registered("flywheel")).toBe(flywheel);
  expect(registered("claude")).toBe(claude);
});

test("the registry fails for a harness name that no adapter registered", () => {
  const registered = registry([{ harness: "flywheel", adapter: fakeHarness(), setup }]);
  expect(() => registered("openai")).toThrow('No adapter registered the harness "openai".');
});
