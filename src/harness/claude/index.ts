import type { HarnessName } from "../../core/config/user-file.ts";
import { quote } from "../command.ts";
import type { HarnessAdapter, RexBlockId, SessionId, Status } from "../contract.ts";
import { programStatuses } from "../program-status.ts";
import { openTab, typeInto } from "../rex.ts";
import type { HarnessSetup } from "../setup.ts";

/** Waits until Claude in the tab reports a status that `ready` accepts. It fails when Claude exits first, and `before` tells what Claude did not do. */
async function reported(block: RexBlockId, ready: (status: Status) => boolean, before: string): Promise<void> {
  for await (const status of programStatuses(block)) if (ready(status)) return;
  throw new Error(`Claude exited before ${before}.`);
}

/**
 * The Claude adapter. The TUI runs in the tab with the session ID that the adapter makes, and Claude reports its status with OSC 7501.
 * Deliver types into the tab, because an ACP client of Claude forks the session.
 */
const adapter: HarnessAdapter = {
  // Claude reports idle before it takes the first prompt, and in a new folder it asks the user to trust the folder first.
  // So the session comes when Claude reports the turn of the first prompt.
  async start({ prompt, skill, ...launch }) {
    const session = crypto.randomUUID() as SessionId;
    const block = await openTab(launch, ["--session-id", session, skill === undefined ? prompt : `/${skill} ${prompt}`]);
    return { tab: { block, folder: launch.folder }, session: reported(block, ({ kind }) => kind === "working", `it took the first prompt in ${launch.folder}`).then(() => session) };
  },
  async resume(session, launch) {
    const block = await openTab(launch, ["--resume", session]);
    await reported(block, () => true, `it reported a status of the session ${session} in ${launch.folder}`);
    return { session, block, folder: launch.folder };
  },
  async deliver({ block }, fact) {
    // A bracketed paste keeps each line of the fact in one prompt. Enter in its own write sends the prompt.
    await typeInto(block, `\x1b[200~${fact}\x1b[201~`);
    await typeInto(block, "\r");
  },
  status: ({ block }) => programStatuses(block),
  subagents: () => ({ subagents: true, worktrees: "per_subagent" }),
};

/**
 * Claude reads the skills of its own folders, and no shared skill folder. It reads `~/.agents/skills` only when its folder of the skills of
 * the user links to it, and a link in `.claude/skills` of a Repo to a shared skill makes the skill a skill of Claude. A test with the
 * installed claude confirms this: tests/integration/skills.test.ts.
 */
const setup: HarnessSetup = {
  skills: {
    home: {
      reads: "through",
      check: `ls -ld "\${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills"`,
      repair: `mkdir -p "\${CLAUDE_CONFIG_DIR:-$HOME/.claude}" && { test -e "\${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills" || ln -s ~/.agents/skills "\${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills"; }`,
    },
    repo: { reads: false, repair: ({ name, repo }) => `cd ${quote(repo.path)} && mkdir -p .claude/skills && ln -s ../../.agents/skills/${quote(name)} .claude/skills/` },
  },
};

export const registration = { harness: "claude", adapter, setup } satisfies { harness: HarnessName; adapter: HarnessAdapter; setup: HarnessSetup };
