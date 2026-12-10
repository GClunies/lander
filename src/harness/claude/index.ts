import { z } from "zod";
import type { HarnessName } from "../../core/config/user-file.ts";
import { runCommand } from "../command.ts";
import type { HarnessAdapter, Launch, Mission, RexBlockId, SessionId, Status } from "../contract.ts";
import { programStatuses } from "../program-status.ts";
import { openTab, rex } from "../rex.ts";

/** The JSON that `claude -p --output-format json` prints for an answer. Claude exits with an error code for each other result. */
const answer = z.object({ type: z.literal("result"), subtype: z.literal("success"), result: z.string() });

/** The answer in the output of `claude -p --output-format json`. The JSON is the last line, after the output of the startup files of the shell. */
export function answerOf(output: string): string {
  return answer.parse(JSON.parse(output.trim().split("\n").at(-1) ?? "")).result;
}

/** Types text into the tab, as the user types it. */
async function type(block: RexBlockId, data: string): Promise<void> {
  const { code, errors } = await rex("api", "call", "-s", block, "com.superlogical.terminal.write", JSON.stringify({ block_id: block, args: { data } }));
  if (code !== 0) throw new Error(`Rex typed no text into the tab ${block}: ${errors.trim()}`);
}

/** Runs the command in a new tab, and gives the mission when Claude reports a status that `ready` accepts. It fails when Claude exits first. */
async function opened(launch: Launch, args: readonly string[], session: SessionId, ready: (status: Status) => boolean): Promise<Mission> {
  const block = await openTab(launch, args);
  for await (const status of programStatuses(block)) if (ready(status)) return { session, block, folder: launch.folder };
  throw new Error(`Claude exited in ${launch.folder} before it reported a status of the session ${session}.`);
}

/**
 * The Claude adapter. The TUI runs in the tab with the session ID that the adapter makes, and Claude reports its status with OSC 7501.
 * Deliver types into the tab, because an ACP client of Claude forks the session.
 */
const adapter: HarnessAdapter = {
  // Claude reports idle before it takes the first prompt. So start returns when the turn of the prompt starts, or when Claude needs the user, for example to trust a new folder.
  start({ command, folder, prompt, skill }) {
    const session = crypto.randomUUID() as SessionId;
    const first = skill === undefined ? prompt : `/${skill} ${prompt}`;
    return opened({ command, folder }, ["--session-id", session, first], session, ({ kind }) => kind !== "idle");
  },
  resume: (session, launch) => opened(launch, ["--resume", session], session, () => true),
  async deliver({ block }, fact) {
    // A bracketed paste keeps each line of the fact in one prompt. Enter in its own write sends the prompt.
    await type(block, `\x1b[200~${fact}\x1b[201~`);
    await type(block, "\r");
  },
  status: ({ block }) => programStatuses(block),
  ask: async (launch, question, signal) => answerOf(await runCommand(launch, ["-p", "--no-session-persistence", "--output-format", "json", question], signal)),
  probes: () => ({ subagents: true, worktrees: "per_subagent" }),
};

export const registration = { harness: "claude", adapter } satisfies { harness: HarnessName; adapter: HarnessAdapter };
