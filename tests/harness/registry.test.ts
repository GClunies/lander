import { expect, test } from "bun:test";
import { registry } from "../../src/harness/registry.ts";
import { fakeHarness } from "./fake.ts";

test("the registry gives the adapter that registered each harness name", () => {
  const flywheel = fakeHarness();
  const claude = fakeHarness();
  const adapterFor = registry([
    { harness: "flywheel", adapter: flywheel },
    { harness: "claude", adapter: claude },
  ]);
  expect(adapterFor("flywheel")).toBe(flywheel);
  expect(adapterFor("claude")).toBe(claude);
});

test("the registry fails for a harness name that no adapter registered", () => {
  const adapterFor = registry([{ harness: "flywheel", adapter: fakeHarness() }]);
  expect(() => adapterFor("openai")).toThrow('No adapter registered the harness "openai".');
});
