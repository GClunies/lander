import { z } from "zod";
import type { AbsolutePath } from "../../core/config/user-file.ts";
import type { SessionId } from "../contract.ts";
import { lines } from "../lines.ts";

const pollMs = 500;

const reply = z.object({ id: z.number(), result: z.unknown(), error: z.object({ message: z.string() }).optional() });
const threadList = z.object({ data: z.array(z.object({ id: z.string(), createdAt: z.number() })) });

/**
 * The thread of the Codex TUI in a new tab: the first thread in the folder that Codex made at or after `since`, from `thread/list` of `codex app-server`.
 * Codex makes the thread when the first prompt starts its turn, so a trust dialog delays it until the user answers in the tab.
 * It waits for the thread until `exited` settles, and then it fails.
 */
export async function threadOfTab(folder: AbsolutePath, since: number, exited: Promise<void>): Promise<SessionId> {
  const server = Bun.spawn(["codex", "app-server"], { cwd: folder, stdin: "pipe", stdout: "pipe", stderr: "ignore" });
  const replies = lines(server.stdout);
  let next = 0;
  const send = (message: object) => {
    server.stdin.write(`${JSON.stringify(message)}\n`);
    server.stdin.flush();
  };
  // A notification has no ID, so the parse skips it.
  async function request<T>(method: string, params: object, shape: z.ZodType<T>): Promise<T> {
    const id = next++;
    send({ id, method, params });
    for (let line = await replies.next(); line.done !== true; line = await replies.next()) {
      const message = reply.safeParse(JSON.parse(line.value));
      if (!message.success || message.data.id !== id) continue;
      if (message.data.error !== undefined) throw new Error(`codex app-server refused ${method} in ${folder}: ${message.data.error.message}`);
      return shape.parse(message.data.result);
    }
    throw new Error(`codex app-server in ${folder} exited before it answered ${method}.`);
  }

  let stopped = false;
  exited.then(() => (stopped = true));
  try {
    await request("initialize", { clientInfo: { name: "lander", title: "Lander", version: "0.0.0" }, capabilities: null }, z.object({}));
    send({ method: "initialized" });
    // Codex gives the createdAt of a thread in whole seconds.
    const after = Math.floor(since / 1000);
    while (!stopped) {
      const { data } = await request("thread/list", { cwd: folder, useStateDbOnly: true }, threadList);
      const [first] = data.filter(({ createdAt }) => createdAt >= after).toSorted((a, b) => a.createdAt - b.createdAt);
      if (first !== undefined) return first.id as SessionId;
      await Promise.race([Bun.sleep(pollMs), exited]);
    }
    throw new Error(`The program of the tab in ${folder} exited before Codex made a thread.`);
  } finally {
    server.kill();
  }
}
