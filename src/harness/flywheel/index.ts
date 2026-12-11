import type { AbsolutePath, HarnessName } from "../../core/config/user-file.ts";
import { isTable } from "../../core/config/field.ts";
import { runCommand } from "../command.ts";
import type { HarnessAdapter, Mission, SessionId, Status, Tab } from "../contract.ts";
import { isRunning, openTab, waitForExit } from "../rex.ts";
import { openChat } from "./acp.ts";
import { chatsMade, statusNow, turnFacts } from "./facts.ts";

const pollMs = 500;
const chatWaitMs = 60_000;

/** The final message in the output of `flywheel --headless --task --jsonl`. */
export function answerOf(output: string): string {
  for (const line of output.split("\n").filter((text) => text.startsWith("{"))) {
    const record: unknown = JSON.parse(line);
    if (!isTable(record) || record.kind !== "chat.terminal") continue;
    if (record.completed === true && typeof record.finalMessage === "string") return record.finalMessage;
    throw new Error(`Flywheel ended the question with no answer: ${JSON.stringify(record.termination)}`);
  }
  throw new Error("Flywheel printed no chat.terminal record.");
}

/** The chat that the TUI in a new tab makes when it starts. Each mission has its own folder, so the first chat in the folder after the tab opened is the chat of the tab. */
async function chatOfTab(folder: AbsolutePath, since: number): Promise<{ chat: SessionId; position: number }> {
  let failure: unknown;
  for (const deadline = Date.now() + chatWaitMs; Date.now() < deadline; await Bun.sleep(pollMs)) {
    try {
      const [first] = await chatsMade(folder, ["--since", String(since)]);
      if (first !== undefined) return { chat: first.session, position: first.position };
    } catch (error) {
      // The search fails until the TUI has made the fact store of a new folder.
      failure = error;
    }
  }
  throw new Error(`Flywheel made no chat in ${folder} in ${chatWaitMs / 1000} s.`, { cause: failure });
}

async function turnStarted(folder: AbsolutePath, chat: SessionId, after: number): Promise<boolean> {
  return (await turnFacts(folder, chat, after)).some(({ type }) => type === "chat.turn.started");
}

/** Sends the first prompt to the chat of a new tab, and gives the chat when the turn of the prompt starts. The ACP connection stays until Flywheel answers the prompt. */
async function firstTurn(folder: AbsolutePath, since: number, prompt: string): Promise<SessionId> {
  const { chat, position } = await chatOfTab(folder, since);
  const connection = await openChat(folder, chat);
  const answered = connection.prompt(prompt);
  let settled = false;
  const settle = () => {
    settled = true;
    connection.close();
  };
  answered.then(settle, settle);
  while (!settled && !(await turnStarted(folder, chat, position))) await Bun.sleep(pollMs);
  if (settled) await answered;
  return chat;
}

async function* statuses(tab: Tab | Mission): AsyncGenerator<Status> {
  const { block, folder } = tab;
  const exit = waitForExit(block);
  try {
    if (!(await isRunning(block))) return;
    // Flywheel reports a status only for a chat, so a tab with no session yet has no status until its program exits.
    if (!("session" in tab)) {
      await exit.ended;
      return;
    }
    const { session } = tab;
    let ended = false;
    exit.ended.then(() => (ended = true));
    let facts = await turnFacts(folder, session);
    let current = statusNow(facts);
    let after = facts.at(-1)?.position;
    yield current;
    while (!ended) {
      await Promise.race([Bun.sleep(pollMs), exit.ended]);
      facts = await turnFacts(folder, session, after);
      after = facts.at(-1)?.position ?? after;
      for (const { status } of facts) if (status.kind !== current.kind) yield (current = status);
    }
  } finally {
    exit.stop();
  }
}

/**
 * The Flywheel adapter. The TUI runs in the tab, and the adapter reaches its chat by the chat ID.
 * Deliver uses ACP, because the TUI and an ACP client share one chat. Status reads the typed facts of `flywheel events search`.
 */
const adapter: HarnessAdapter = {
  async start({ command, folder, prompt, skill }) {
    const since = Date.now();
    const block = await openTab({ command, folder }, []);
    return { tab: { block, folder }, session: firstTurn(folder, since, skill === undefined ? prompt : `Run the ${skill} skill.\n\n${prompt}`) };
  },
  // The TUI has no flag that opens a chat by its ID. The new tab opens the TUI in the folder, and the user picks the chat with ctrl+s. Deliver and status reach the chat by its ID.
  async resume(session, launch) {
    if ((await chatsMade(launch.folder, ["--session", session])).length === 0) throw new Error(`Flywheel has no chat ${session} in ${launch.folder}.`);
    return { session, block: await openTab(launch, []), folder: launch.folder };
  },
  async deliver({ session, folder }, fact) {
    const connection = await openChat(folder, session);
    try {
      await connection.prompt(fact);
    } finally {
      connection.close();
    }
  },
  status: statuses,
  ask: async (launch, question, signal) => answerOf(await runCommand(launch, ["--headless", "--task", question, "--jsonl"], signal)),
  probes: () => ({ subagents: true, worktrees: "on_request" }),
};

export const registration = { harness: "flywheel", adapter } satisfies { harness: HarnessName; adapter: HarnessAdapter };
