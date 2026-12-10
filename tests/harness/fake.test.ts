import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AbsolutePath } from "../../src/harness/contract.ts";
import { testContract } from "./contract.ts";
import { fakeHarness } from "./fake.ts";

async function scratchFolder(): Promise<AbsolutePath> {
  return (await mkdtemp(join(tmpdir(), "lander-fake-"))) as AbsolutePath;
}

testContract("fake", async () => {
  const fake = fakeHarness();
  return { adapter: fake, folder: await scratchFolder(), exit: fake.exit };
});

test("a session of the fake keeps its first prompt and each fact, also after a resume", async () => {
  const fake = fakeHarness();
  const folder = await scratchFolder();
  const first = await fake.start({ folder, prompt: "Count from 1 to 200." });
  await fake.deliver(first, "check `test` failed on PR 12");
  fake.exit(first);
  const again = await fake.resume(first.session, folder);
  await fake.deliver(again, "PR 12 merged");
  expect(fake.prompts(again.session)).toEqual(["Count from 1 to 200.", "check `test` failed on PR 12", "PR 12 merged"]);
});
