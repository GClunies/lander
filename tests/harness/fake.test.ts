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

async function subject() {
  const fake = fakeHarness();
  return { fake, adapter: fake, folder: await scratchRepo(), command, chatCommand: command, exit: fake.exit };
}

testContract("fake", subject, async () => {
  const untrusted = await subject();
  untrusted.fake.distrust(untrusted.folder);
  return untrusted;
});

test("a session of the fake keeps its first prompt and each fact, also after a resume", async () => {
  const fake = fakeHarness();
  const launch = { command, folder: await scratchRepo() };
  const { tab, session } = await fake.start({ ...launch, prompt: "Count from 1 to 200." });
  const first = { ...tab, session: await session };
  await fake.deliver(first, "check `test` failed on PR 12");
  fake.exit(first);
  const again = await fake.resume(first.session, launch);
  await fake.deliver(again, "PR 12 merged");
  expect(fake.prompts(again.session)).toEqual(["Count from 1 to 200.", "check `test` failed on PR 12", "PR 12 merged"]);
});

test("a start where the fake asks first gets its session after the user answers in the tab, and the session takes the first prompt", async () => {
  const fake = fakeHarness();
  const folder = await scratchRepo();
  fake.distrust(folder);
  const { tab, session } = await fake.start({ command, folder, prompt: "Count from 1 to 200." });
  fake.answer(tab);
  expect(fake.prompts(await session)).toEqual(["Count from 1 to 200."]);
});
