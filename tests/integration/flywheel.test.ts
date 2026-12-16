import type { AbsolutePath, Command } from "../../src/core/config/user-file.ts";
import type { Tab } from "../../src/harness/contract.ts";
import { registration } from "../../src/harness/flywheel/index.ts";
import { rexSession, testContract } from "../harness/contract.ts";
import { scratchFolder } from "../scratch.ts";
import { rexSessionId } from "./rex-session.ts";

// The contract suite against the installed flywheel. Run `bun run test:flywheel` while the Rex server runs: the tab of each mission opens in the Rex session `lander tests`, which you make before the run.

const command = "flywheel" as Command;

async function scratchRepo(): Promise<AbsolutePath> {
  const folder = scratchFolder("lander-flywheel-");
  await Bun.$`git -C ${folder} init -q`;
  await Bun.$`git -C ${folder} -c user.name=lander -c user.email=lander@example.invalid commit -q --allow-empty -m init`;
  return folder as AbsolutePath;
}

/** Closes the tab of the mission, as the user does. */
async function exit({ block }: Tab): Promise<void> {
  await Bun.$`rex block close -s ${block} ${block}`.quiet();
}

await rexSessionId(rexSession);
// Flywheel makes the chat of the tab when it starts, and it asks nothing before, so the suite has no folder where Flywheel asks first.
testContract("flywheel", async () => ({ adapter: registration.adapter, folder: await scratchRepo(), command, exit }), undefined);
