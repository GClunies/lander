import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AbsolutePath, Command } from "../../src/core/config/user-file.ts";
import { registration } from "../../src/harness/claude/index.ts";
import type { Tab } from "../../src/harness/contract.ts";
import { rexSession, testContract } from "../harness/contract.ts";
import { scratchFolder } from "../scratch.ts";
import { rexSessionId } from "./rex-session.ts";

// The contract suite against the installed claude. Run `bun run test:claude` while the Rex server runs: the tab of each mission opens in the Rex session `lander tests`, which you make before the run.
// Claude asks the user to trust each new Git repo, and it trusts each worktree of a repo that the user trusts. So each test gets a new worktree of one repo.
// Before the first run, run claude in that repo, $TMPDIR/lander-claude-repo, and pick "Yes, I trust this folder".

/** The command of a mission, as a user writes it in the config. The small model keeps the cost of the suite low. */
const command = "claude --model haiku" as Command;

/** The repo that the user trusts. The suite makes it on its first run. */
async function trustedRepo(): Promise<string> {
  const repo = join(tmpdir(), "lander-claude-repo");
  if ((await Bun.$`git -C ${repo} rev-parse --verify -q HEAD`.nothrow().quiet()).exitCode === 0) return repo;
  await Bun.$`mkdir -p ${repo}`;
  await Bun.$`git -C ${repo} init -q`;
  await Bun.$`git -C ${repo} -c user.name=lander -c user.email=lander@example.invalid commit -q --allow-empty -m init`;
  return repo;
}

async function worktree(): Promise<AbsolutePath> {
  const folder = join(scratchFolder("lander-claude-"), "repo");
  await Bun.$`git -C ${await trustedRepo()} worktree add -q --detach ${folder} HEAD`;
  return folder as AbsolutePath;
}

/** A new Git repo that Claude does not trust, so that Claude asks the user to trust it. The suite never answers. */
async function newRepo(): Promise<AbsolutePath> {
  const folder = scratchFolder("lander-claude-new-");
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
  "claude",
  async () => ({ adapter: registration.adapter, folder: await worktree(), command, exit }),
  async () => ({ adapter: registration.adapter, folder: await newRepo(), command, exit }),
);
