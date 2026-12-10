import { afterAll } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import type { AbsolutePath, Command } from "../../src/core/config/user-file.ts";
import type { Mission } from "../../src/harness/contract.ts";
import { registration } from "../../src/harness/openai/index.ts";
import { testContract } from "../harness/contract.ts";

// The contract suite against the installed codex. Run `bun run test:openai` in a Rex tab: the tab of each mission opens in the session of that tab.
// Codex asks the user to trust each new folder, and Lander never changes that choice. LANDER_OPENAI_REPO names a Git repo that the user trusts
// in Codex. Each test works in a new folder in that repo, and the suite removes the folders at the end.

function trustedRepo(): string {
  const repo = Bun.env.LANDER_OPENAI_REPO;
  if (repo === undefined) throw new Error("Set LANDER_OPENAI_REPO to a Git repo that you trust in Codex.");
  return repo;
}

const repo = trustedRepo();

/** A small model keeps the cost of the suite low. */
const command = "codex -m gpt-6-luna" as Command;
/** A read-only chat command, as the user writes it. */
const chatCommand = "codex -m gpt-6-luna -s read-only" as Command;
const folders: string[] = [];

async function scratchFolder(): Promise<AbsolutePath> {
  const folder = await mkdtemp(join(repo, "lander-openai-"));
  folders.push(folder);
  return folder as AbsolutePath;
}

/** Closes the tab of the mission, as the user does. */
async function exit({ block }: Mission): Promise<void> {
  await Bun.$`rex block close -s ${block} ${block}`.quiet();
}

afterAll(() => Promise.all(folders.map((folder) => rm(folder, { recursive: true, force: true }))));

testContract("openai", async () => ({ adapter: registration.adapter, folder: await scratchFolder(), command, chatCommand, exit }));
