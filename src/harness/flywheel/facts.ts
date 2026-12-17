import { z } from "zod";
import { isTable } from "../../core/config/field.ts";
import type { AbsolutePath } from "../../core/config/user-file.ts";
import type { SessionId } from "../contract.ts";

/** One fact of the fact store of a folder. */
type StoreFact = { readonly type: string; readonly session: SessionId };

/** Parses the output of `flywheel events search --json` into the facts of the store. It skips the log records. */
function storeFacts(output: string): StoreFact[] {
  return output
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .flatMap((line) => {
      const fact: unknown = JSON.parse(line);
      if (!isTable(fact) || fact.source !== "store" || typeof fact.type !== "string" || typeof fact.sessionId !== "string") return [];
      return [{ type: fact.type, session: fact.sessionId as SessionId }];
    });
}

async function search(folder: AbsolutePath, args: readonly string[]): Promise<string> {
  const run = Bun.spawn(["flywheel", "events", "search", ...args, "--json", "--limit", "0"], { cwd: folder, stdout: "pipe", stderr: "pipe" });
  const [output, errors, code] = await Promise.all([run.stdout.text(), run.stderr.text(), run.exited]);
  if (code !== 0) throw new Error(`flywheel events search in ${folder} exited with code ${code}: ${errors.trim()}`);
  return output;
}

/** The entries of a fact that Flywheel appended entries to a chat. A user message is one kind of entry, and its content is the text of the message. */
const appended = z
  .object({ source: z.literal("store"), type: z.literal("chat.entries.appended"), payload: z.object({ entries: z.array(z.unknown()) }) }) // terminology: keep, the field of the Flywheel fact
  .transform((fact) => fact.payload.entries); // terminology: keep, the field of the Flywheel fact
const userMessage = z.object({ kind: z.literal("message"), message: z.object({ kind: z.literal("user"), content: z.string() }) });

/** The texts of the user messages in the `chat.entries.appended` facts of the output of `flywheel events search --json`, in order. */
function userMessagesOf(output: string): string[] {
  return output
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .flatMap((line) => {
      const entries = appended.safeParse(JSON.parse(line));
      if (!entries.success) return [];
      return entries.data.flatMap((entry) => {
        const user = userMessage.safeParse(entry);
        return user.success ? [user.data.message.content] : [];
      });
    });
}

/** Whether the chat took the prompt at or after the time: Flywheel appended the prompt to the chat as a user message, also into a turn that runs. */
export async function tookPrompt(folder: AbsolutePath, chat: SessionId, prompt: string, since: number): Promise<boolean> {
  return userMessagesOf(await search(folder, ["--session", chat, "--type", "chat.entries.appended", "--since", String(since)])).includes(prompt);
}

/** The chats that Flywheel made in the folder, in order. The arguments narrow the search, for example to one session. */
export async function chatsMade(folder: AbsolutePath, args: readonly string[]): Promise<StoreFact[]> {
  const facts = storeFacts(await search(folder, ["--type", "chat.tree.created", ...args]));
  return facts.filter(({ type }) => type === "chat.tree.created");
}
