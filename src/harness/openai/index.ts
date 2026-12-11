import { z } from "zod";
import type { HarnessName } from "../../core/config/user-file.ts";
import { runCommand } from "../command.ts";
import type { HarnessAdapter } from "../contract.ts";
import { programStatuses } from "../program-status.ts";
import { openTab, waitForExit } from "../rex.ts";
import type { CommandOption, HarnessSetup } from "../setup.ts";
import { threadOfTab } from "./threads.ts";

const agentMessage = z.object({ type: z.literal("item.completed"), item: z.object({ type: z.literal("agent_message"), text: z.string() }) });

/** The answer in the output of `codex exec --json`: the text of the last agent message. */
export function answerOf(output: string): string {
  const messages = output
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .flatMap((line) => {
      const event = agentMessage.safeParse(JSON.parse(line));
      return event.success ? [event.data.item.text] : [];
    });
  const answer = messages.at(-1);
  if (answer === undefined) throw new Error("Codex printed no agent message.");
  return answer;
}

/**
 * The OpenAI adapter, for the Codex CLI. The TUI runs in the tab, and the adapter reaches its thread by the thread ID.
 * Deliver uses `codex queue`, and status reads the OSC 7501 records that Codex sends to the tab.
 */
const adapter: HarnessAdapter = {
  async start({ command, folder, prompt, skill }) {
    const since = Date.now();
    const block = await openTab({ command, folder }, ["-C", folder, skill === undefined ? prompt : `$${skill}\n\n${prompt}`]);
    const exit = waitForExit(block);
    return { tab: { block, folder }, session: threadOfTab(folder, since, exit.ended).finally(exit.stop) };
  },
  // Codex can run a fact that waits in its queue before it reports a status, and then it reports no turn for that fact.
  // So resume returns when Codex reports its first status, and a fact that Lander delivers after that gets a turn that Codex reports.
  async resume(session, launch) {
    const block = await openTab(launch, ["resume", session]);
    const statuses = programStatuses(block)[Symbol.asyncIterator]();
    const first = await statuses.next();
    await statuses.return?.();
    if (first.done === true) throw new Error(`Codex exited before it opened the thread ${session} in ${launch.folder}.`);
    return { session, block, folder: launch.folder };
  },
  async deliver({ session, folder }, fact) {
    const run = Bun.spawn(["codex", "queue", "--thread", session, "--message", fact], { cwd: folder, stdout: "ignore", stderr: "pipe" });
    const [errors, code] = await Promise.all([run.stderr.text(), run.exited]);
    if (code !== 0) throw new Error(`codex queue for the thread ${session} exited with code ${code}: ${errors.trim()}`);
  },
  status: ({ block }) => programStatuses(block),
  ask: async (launch, question, signal) => answerOf(await runCommand(launch, ["exec", "--ephemeral", "--json", question], signal)),
  probes: () => ({ subagents: true, worktrees: "on_request" }),
};

// The flags come from `codex --help` of codex-cli 0.175.0, and the models are the listed models of `codex debug models`. Codex has no flag
// for the effort. The flags before `exec` also work for the chat.
const options: readonly CommandOption[] = [
  { kind: "model", flag: "--model", values: ["gpt-6.2-sol", "gpt-6.2-astra", "gpt-6.1-terra", "gpt-6.1-sol", "gpt-6-astra", "gpt-6-sol", "gpt-6-luna", "gpt-5.6-luna"] },
  { kind: "permission mode", flag: "--sandbox", values: ["read-only", "workspace-write", "danger-full-access"] },
];

/** Codex reads both shared skill folders. A test with the installed codex confirms this: tests/integration/skills.test.ts. */
const setup: HarnessSetup = { mission: options, chat: options, skills: { home: { reads: true }, repo: { reads: true } } };

export const registration = { harness: "openai", adapter, setup } satisfies { harness: HarnessName; adapter: HarnessAdapter; setup: HarnessSetup };
