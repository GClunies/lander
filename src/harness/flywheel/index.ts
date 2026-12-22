import type { AbsolutePath, HarnessName } from "../../core/config/user-file.ts";
import { quote } from "../command.ts";
import type { HarnessAdapter, RexBlockId, SessionId } from "../contract.ts";
import { programStatuses } from "../program-status.ts";
import { openTab, typeInto } from "../rex.ts";
import type { HarnessSetup } from "../setup.ts";
import { openChat } from "./acp.ts";
import { chatsMade, tookPrompt } from "./facts.ts";

const pollMs = 500;
const chatWaitMs = 60_000;

/** The chat that the TUI in a new tab makes when it starts. Each agent has its own folder, so the first chat in the folder after the tab opened is the chat of the tab. */
async function chatOfTab(folder: AbsolutePath, since: number): Promise<SessionId> {
  let failure: unknown;
  for (const deadline = Date.now() + chatWaitMs; Date.now() < deadline; await Bun.sleep(pollMs)) {
    try {
      const [first] = await chatsMade(folder, ["--since", String(since)]);
      if (first !== undefined) return first.session;
    } catch (error) {
      // The search fails until the TUI has made the fact store of a new folder.
      failure = error;
    }
  }
  throw new Error(`Flywheel made no chat in ${folder} in ${chatWaitMs / 1000} s.`, { cause: failure });
}

/**
 * Sends a prompt to the chat over ACP, and returns when the chat took the prompt, also into a turn that runs, or when Flywheel answered
 * it. A prompt that Flywheel refuses fails. The ACP connection ends when the send returns, so no process of Lander waits for the end of
 * the turn: the turn that took the prompt runs on in Flywheel without the connection.
 */
async function send(folder: AbsolutePath, chat: SessionId, prompt: string): Promise<void> {
  const since = Date.now();
  const connection = await openChat(folder, chat);
  try {
    const answered = connection.prompt(prompt);
    let settled = false;
    const settle = () => {
      settled = true;
    };
    answered.then(settle, settle);
    // A search that fails tells nothing about the prompt, and a send that fails must mean that the chat did not take the prompt, so the
    // send waits for the next search or for the answer of Flywheel.
    while (!settled && !(await tookPrompt(folder, chat, prompt, since).catch(() => false))) await Bun.sleep(pollMs);
    if (settled) await answered;
  } finally {
    connection.close();
  }
}

/** Sends the first prompt to the chat of a new tab, and gives the chat when the chat took the prompt. */
async function firstTurn(folder: AbsolutePath, since: number, prompt: string): Promise<SessionId> {
  const chat = await chatOfTab(folder, since);
  await send(folder, chat, prompt);
  return chat;
}

/**
 * Opens the chat in the TUI of the tab. The TUI has no flag that opens a chat by its ID, but its session picker (ctrl+s) shows only the
 * chat whose ID is the whole search, and Enter opens it. The keys go after the TUI reports its first status, when it reads keys. Each key
 * goes in a write of its own, because the TUI drops the ID that comes in the same write as ctrl+s.
 */
async function openInTab(block: RexBlockId, chat: SessionId, folder: AbsolutePath): Promise<void> {
  for await (const _status of programStatuses(block)) {
    for (const keys of ["\x13", chat, "\r"]) await typeInto(block, keys);
    return;
  }
  throw new Error(`Flywheel exited before it opened the chat ${chat} in ${folder}.`);
}

/**
 * The Flywheel adapter. The TUI runs in the tab, reports its status with OSC 7501, and the adapter reaches its chat by the chat ID.
 * Deliver uses ACP, because the TUI and an ACP client share one chat.
 */
const adapter: HarnessAdapter = {
  async start({ prompt, skill, ...launch }) {
    const since = Date.now();
    const block = await openTab(launch, []);
    return { tab: { block, folder: launch.folder }, session: firstTurn(launch.folder, since, skill === undefined ? prompt : `Run the ${skill} skill.\n\n${prompt}`) };
  },
  async resume(session, launch) {
    if ((await chatsMade(launch.folder, ["--session", session])).length === 0) throw new Error(`Flywheel has no chat ${session} in ${launch.folder}.`);
    const block = await openTab(launch, []);
    await openInTab(block, session, launch.folder);
    return { session, block, folder: launch.folder };
  },
  deliver: ({ session, folder }, fact) => send(folder, session, fact),
  status: ({ block }) => programStatuses(block),
  subagents: () => ({ subagents: true, worktrees: "on_request" }),
};

/**
 * Flywheel reads `~/.agents/skills`, and in a Repo it reads `.flywheel/skills` and not `.agents/skills`. A link in `.flywheel/skills`
 * to the shared skill makes the skill a skill of Flywheel. A test with the installed flywheel confirms this: tests/integration/skills.test.ts.
 */
const setup: HarnessSetup = {
  skills: {
    home: { reads: true },
    repo: { reads: false, repair: ({ name, repo }) => `cd ${quote(repo.path)} && mkdir -p .flywheel/skills && ln -s ../../.agents/skills/${quote(name)} .flywheel/skills/` },
  },
};

export const registration = { harness: "flywheel", adapter, setup } satisfies { harness: HarnessName; adapter: HarnessAdapter; setup: HarnessSetup };
