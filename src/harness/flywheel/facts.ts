import { z } from "zod";
import { isTable } from "../../core/config/field.ts";
import type { AbsolutePath } from "../../core/config/user-file.ts";
import type { SessionId, Status } from "../contract.ts";

/** The status that each typed fact of a Flywheel chat gives. Flywheel sends no OSC 7501, so the adapter reads these facts. */
const statusAfter = {
  "chat.turn.started": { kind: "working" },
  "chat.turn.stopped": { kind: "idle" },
  "agent_input.requested": { kind: "needs_user", reason: "question" },
  "agent_input.answered": { kind: "working" },
  "agent_input.withdrawn": { kind: "working" },
  "agent_input.cancelled": { kind: "working" },
} as const satisfies Record<string, Status>;

type TurnType = keyof typeof statusAfter;

/** One fact of the fact store of a folder, at its position in the store. */
type StoreFact = { readonly position: number; readonly type: string; readonly session: SessionId };

/** One fact that changes the status of a chat. */
export type TurnFact = { readonly position: number; readonly type: TurnType; readonly status: Status };

const turnTypes = Object.keys(statusAfter).flatMap((type) => ["--type", type]);

function isTurnType(type: string): type is TurnType {
  return Object.hasOwn(statusAfter, type);
}

/** Parses the output of `flywheel events search --json` into the facts of the store. It skips the log records, which have no position. */
function storeFacts(output: string): StoreFact[] {
  return output
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .flatMap((line) => {
      const fact: unknown = JSON.parse(line);
      if (!isTable(fact) || fact.source !== "store" || typeof fact.position !== "number") return [];
      if (typeof fact.type !== "string" || typeof fact.sessionId !== "string") return [];
      return [{ position: fact.position, type: fact.type, session: fact.sessionId as SessionId }];
    });
}

/** The facts in the output of `flywheel events search --json` that change the status of a chat, in order. */
export function turnFactsOf(output: string): TurnFact[] {
  return storeFacts(output).flatMap(({ position, type }) => (isTurnType(type) ? [{ position, type, status: statusAfter[type] }] : []));
}

/** The status of a chat after its facts. A chat with no turn is idle. */
export function statusNow(facts: readonly TurnFact[]): Status {
  return facts.at(-1)?.status ?? statusAfter["chat.turn.stopped"];
}

async function search(folder: AbsolutePath, args: readonly string[]): Promise<string> {
  const run = Bun.spawn(["flywheel", "events", "search", ...args, "--json", "--limit", "0"], { cwd: folder, stdout: "pipe", stderr: "pipe" });
  const [output, errors, code] = await Promise.all([run.stdout.text(), run.stderr.text(), run.exited]);
  if (code !== 0) throw new Error(`flywheel events search in ${folder} exited with code ${code}: ${errors.trim()}`);
  return output;
}

/** A fact that Flywheel appended entries to a chat. A user message is one kind of entry, and its content is the text of the message. */
const appended = z.object({ source: z.literal("store"), type: z.literal("chat.entries.appended"), payload: z.object({ entries: z.array(z.unknown()) }) });
const userMessage = z.object({ kind: z.literal("message"), message: z.object({ kind: z.literal("user"), content: z.string() }) });

/** The texts of the user messages in the `chat.entries.appended` facts of the output of `flywheel events search --json`, in order. */
function userMessagesOf(output: string): string[] {
  return output
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .flatMap((line) => {
      const fact = appended.safeParse(JSON.parse(line));
      if (!fact.success) return [];
      return fact.data.payload.entries.flatMap((entry) => {
        const user = userMessage.safeParse(entry);
        return user.success ? [user.data.message.content] : [];
      });
    });
}

/** Whether the chat took the prompt at or after the time: Flywheel appended the prompt to the chat as a user message, also into a turn that runs. */
export async function tookPrompt(folder: AbsolutePath, chat: SessionId, prompt: string, since: number): Promise<boolean> {
  return userMessagesOf(await search(folder, ["--session", chat, "--type", "chat.entries.appended", "--since", String(since)])).includes(prompt);
}

/** The facts of a chat that change its status, after a position of the store when one is given. */
export async function turnFacts(folder: AbsolutePath, chat: SessionId, after?: number): Promise<TurnFact[]> {
  const since = after === undefined ? [] : ["--after", String(after)];
  return turnFactsOf(await search(folder, ["--session", chat, ...turnTypes, ...since]));
}

/** The chats that Flywheel made in the folder, in order, with the position of each in the store. The arguments narrow the search, for example to one session. */
export async function chatsMade(folder: AbsolutePath, args: readonly string[]): Promise<StoreFact[]> {
  const facts = storeFacts(await search(folder, ["--type", "chat.tree.created", ...args]));
  return facts.filter(({ type }) => type === "chat.tree.created");
}
