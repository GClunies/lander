import type { AbsolutePath, HarnessName } from "../../core/config/user-file.ts";
import { isTable } from "../../core/config/field.ts";
import { quote, runCommand } from "../command.ts";
import type { HarnessAdapter, Mission, SessionId, Status, Tab } from "../contract.ts";
import { isRunning, openTab, waitForExit } from "../rex.ts";
import type { HarnessSetup } from "../setup.ts";
import { stoppable } from "../stoppable.ts";
import { openChat } from "./acp.ts";
import { chatsMade, statusNow, tookPrompt, turnFacts } from "./facts.ts";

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
 * it. A prompt that Flywheel refuses fails. The ACP connection stays until Flywheel answers the prompt, at the end of the turn that took it.
 */
async function send(folder: AbsolutePath, chat: SessionId, prompt: string): Promise<void> {
  const since = Date.now();
  const connection = await openChat(folder, chat);
  const answered = connection.prompt(prompt);
  let settled = false;
  const settle = () => {
    settled = true;
    connection.close();
  };
  answered.then(settle, settle);
  // A search that fails tells nothing about the prompt, and a send that fails must mean that the chat did not take the prompt, so the
  // send waits for the next search or for the answer of Flywheel.
  while (!settled && !(await tookPrompt(folder, chat, prompt, since).catch(() => false))) await Bun.sleep(pollMs);
  if (settled) await answered;
}

/** Sends the first prompt to the chat of a new tab, and gives the chat when the chat took the prompt. */
async function firstTurn(folder: AbsolutePath, since: number, prompt: string): Promise<SessionId> {
  const chat = await chatOfTab(folder, since);
  await send(folder, chat, prompt);
  return chat;
}

async function* statuses(tab: Tab | Mission, stopped: Promise<void>): AsyncGenerator<Status> {
  const { block, folder } = tab;
  const exit = waitForExit(block);
  // The statuses end when the program of the tab exits, or when their consumer stops them.
  const end = Promise.race([exit.ended, stopped]);
  try {
    if (!(await isRunning(block))) return;
    // Flywheel reports a status only for a chat, so a tab with no session yet has no status until its program exits.
    if (!("session" in tab)) {
      await end;
      return;
    }
    const { session } = tab;
    let ended = false;
    end.then(() => (ended = true));
    let facts = await turnFacts(folder, session);
    let current = statusNow(facts);
    let after = facts.at(-1)?.position;
    yield current;
    while (!ended) {
      await Promise.race([Bun.sleep(pollMs), end]);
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
  deliver: ({ session, folder }, fact) => send(folder, session, fact),
  status: (tab) => stoppable((stopped) => statuses(tab, stopped)),
  ask: async (launch, question, signal) => answerOf(await runCommand(launch, ["--headless", "--task", question, "--jsonl"], signal)),
  probes: () => ({ subagents: true, worktrees: "on_request" }),
};

/**
 * The TUI of Flywheel 0.1.5 has no flag for the model or the permissions, so a mission command has no option. `flywheel --help` gives
 * `--model` and `--effort` for `--headless --task`, which the chat runs: a model tier, and the effort levels of Flywheel.
 * Flywheel reads `~/.agents/skills`, and in a Repo it reads `.flywheel/skills` and not `.agents/skills`. A link in `.flywheel/skills`
 * to the shared skill makes the skill a skill of Flywheel. A test with the installed flywheel confirms this: tests/integration/skills.test.ts.
 */
const setup: HarnessSetup = {
  mission: [],
  chat: [
    { kind: "model", flag: "--model", values: ["powerful", "mid", "cheap"] },
    { kind: "effort", flag: "--effort", values: ["low", "medium", "high", "xhigh", "max"] },
  ],
  skills: {
    home: { reads: true },
    repo: { reads: false, repair: ({ name, repo }) => `cd ${quote(repo.path)} && mkdir -p .flywheel/skills && ln -s ../../.agents/skills/${quote(name)} .flywheel/skills/` },
  },
};

export const registration = { harness: "flywheel", adapter, setup } satisfies { harness: HarnessName; adapter: HarnessAdapter; setup: HarnessSetup };
