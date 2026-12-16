import type { AbsolutePath, Command } from "../../src/core/config/user-file.ts";
import type { Tab } from "../../src/harness/contract.ts";
import { registration } from "../../src/harness/openai/index.ts";
import { rexSession, testContract } from "../harness/contract.ts";
import { scratchFolder } from "../scratch.ts";
import { rexSessionId } from "./rex-session.ts";

// The contract suite against the installed codex. Run `bun run test:openai` while the Rex server runs: the tab of each mission opens in the Rex session `lander tests`, which you make before the run.
// Codex asks the user to trust each new folder, and Lander never changes that choice. LANDER_OPENAI_REPO names a Git repo that the user trusts
// in Codex. Each test works in a new folder in that repo, and the test removes the folder at its end.

function trustedRepo(): string {
  const repo = Bun.env.LANDER_OPENAI_REPO;
  if (repo === undefined) throw new Error("Set LANDER_OPENAI_REPO to a Git repo that you trust in Codex.");
  return repo;
}

const repo = trustedRepo();

/** A small model keeps the cost of the suite low. */
const command = "codex -m gpt-6-luna" as Command;

/** A new folder in the repo of LANDER_OPENAI_REPO. */
const trustedFolder = () => scratchFolder("lander-openai-", repo) as AbsolutePath;

/** A new Git repo outside the repo of LANDER_OPENAI_REPO, so that Codex asks the user to trust it. The suite never answers. */
async function newRepo(): Promise<AbsolutePath> {
  const folder = scratchFolder("lander-openai-new-");
  await Bun.$`git -C ${folder} init -q`;
  await Bun.$`git -C ${folder} -c user.name=lander -c user.email=lander@example.invalid commit -q --allow-empty -m init`;
  return folder as AbsolutePath;
}

/** Closes the tab, as the user does. */
async function exit({ block }: Tab): Promise<void> {
  await Bun.$`rex block close -s ${block} ${block}`.quiet();
}

await rexSessionId(rexSession);
testContract(
  "openai",
  async () => ({ adapter: registration.adapter, folder: trustedFolder(), command, exit }),
  async () => ({ adapter: registration.adapter, folder: await newRepo(), command, exit }),
);
