import { isTable } from "../../core/config/field.ts";
import type { AbsolutePath } from "../../core/config/user-file.ts";
import type { SessionId } from "../contract.ts";
import { lines } from "../lines.ts";

/** A connection to one Flywheel chat over ACP version 1, from a `flywheel --headless` process of its own. The tab shows each turn of the chat at once. */
type Chat = {
  /** Sends one prompt to the chat. It resolves when Flywheel answers the prompt, at the end of the turn that took it. */
  prompt(text: string): Promise<void>;
  /** Stops the process of the connection. */
  close(): void;
};

type Reply = { resolve(): void; reject(error: Error): void };

/** Opens the chat: `initialize`, then `session/load`. The agent replays the history of the chat, and the connection reads only the replies to its own requests. */
export async function openChat(folder: AbsolutePath, chat: SessionId): Promise<Chat> {
  const agent = Bun.spawn(["flywheel", "--headless"], { cwd: folder, stdin: "pipe", stdout: "pipe", stderr: "ignore" });
  const replies = new Map<number, Reply>();
  let next = 0;

  const fail = (error: Error) => {
    for (const reply of replies.values()) reply.reject(error);
    replies.clear();
  };
  // Updates and the requests of the agent have a method. The connection answers no request of the agent, so a permission prompt waits for the user in the tab.
  const onLine = (line: string) => {
    const message: unknown = line.startsWith("{") ? JSON.parse(line) : undefined;
    if (!isTable(message) || typeof message.id !== "number" || "method" in message) return;
    const reply = replies.get(message.id);
    replies.delete(message.id);
    if (isTable(message.error)) reply?.reject(new Error(`Flywheel refused a request for the chat ${chat}: ${String(message.error.message)}`));
    else reply?.resolve();
  };
  (async () => {
    for await (const line of lines(agent.stdout)) onLine(line);
  })().catch(fail);
  agent.exited.then((code) => fail(new Error(`flywheel --headless for the chat ${chat} exited with code ${code}.`)));

  const request = (method: string, params: Record<string, unknown>): Promise<void> => {
    const reply = Promise.withResolvers<void>();
    replies.set(next, reply);
    agent.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: next++, method, params })}\n`);
    agent.stdin.flush();
    return reply.promise;
  };

  try {
    await request("initialize", { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } });
    await request("session/load", { sessionId: chat, cwd: folder, mcpServers: [] });
  } catch (error) {
    agent.kill();
    throw error;
  }
  return {
    prompt: (text) => request("session/prompt", { sessionId: chat, prompt: [{ type: "text", text }] }),
    close: () => agent.kill(),
  };
}
