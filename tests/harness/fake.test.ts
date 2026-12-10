import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AbsolutePath, Command } from "../../src/core/config/user-file.ts";
import { testContract } from "./contract.ts";
import { fakeHarness } from "./fake.ts";

async function scratchRepo(): Promise<AbsolutePath> {
  const folder = await mkdtemp(join(tmpdir(), "lander-fake-"));
  await Bun.$`git init -q ${folder}`;
  return folder as AbsolutePath;
}

const command = "fake" as Command;

testContract("fake", async () => {
  const fake = fakeHarness();
  return { adapter: fake, folder: await scratchRepo(), command, chatCommand: command, exit: fake.exit };
});

test("a session of the fake keeps its first prompt and each fact, also after a resume", async () => {
  const fake = fakeHarness();
  const launch = { command, folder: await scratchRepo() };
  const first = await fake.start({ ...launch, prompt: "Count from 1 to 200." });
  await fake.deliver(first, "check `test` failed on PR 12");
  fake.exit(first);
  const again = await fake.resume(first.session, launch);
  await fake.deliver(again, "PR 12 merged");
  expect(fake.prompts(again.session)).toEqual(["Count from 1 to 200.", "check `test` failed on PR 12", "PR 12 merged"]);
});
