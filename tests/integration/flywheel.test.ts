import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AbsolutePath, Command } from "../../src/core/config/user-file.ts";
import type { Tab } from "../../src/harness/contract.ts";
import { registration } from "../../src/harness/flywheel/index.ts";
import { testContract } from "../harness/contract.ts";

// The contract suite against the installed flywheel. Run `bun run test:flywheel` in a Rex tab: the tab of each mission opens in the session of that tab.

const command = "flywheel" as Command;
/** A read-only chat command, as the user writes it: the tools that write are off. */
const chatCommand = "flywheel --disable-tool write --disable-tool edit --disable-tool bash --disable-tool code" as Command;

async function scratchRepo(): Promise<AbsolutePath> {
  const folder = await mkdtemp(join(tmpdir(), "lander-flywheel-"));
  await Bun.$`git -C ${folder} init -q`;
  await Bun.$`git -C ${folder} -c user.name=lander -c user.email=lander@example.invalid commit -q --allow-empty -m init`;
  return folder as AbsolutePath;
}

/** Closes the tab of the mission, as the user does. */
async function exit({ block }: Tab): Promise<void> {
  await Bun.$`rex block close -s ${block} ${block}`.quiet();
}

// Flywheel makes the chat of the tab when it starts, and it asks nothing before, so the suite has no folder where Flywheel asks first.
testContract("flywheel", async () => ({ adapter: registration.adapter, folder: await scratchRepo(), command, chatCommand, exit }), undefined);
