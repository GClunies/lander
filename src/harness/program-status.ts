import { z } from "zod";
import type { RexBlockId, Status } from "./contract.ts";
import { isRunning, rex, waitForExit } from "./rex.ts";

// OSC 7501 is the program status protocol of Rex: https://www.superlogical.com/rex/docs/build/program-status

/** The OSC 7501 records of a tab, as `com.superlogical.terminal.program_status` gives them. Rex leaves out the ID of the root record, and the kind of a blocked record when the program gave none. */
const programStatus = z.object({
  records: z.array(z.object({ id: z.string().optional(), state: z.string(), kind: z.enum(["permission", "question", "auth"]).optional() })),
});

type ProgramRecord = z.output<typeof programStatus>["records"][number];

/** An event of `rex events --json` that tells that a program in a tab reported a status. */
const statusEvent = z.object({
  payload: z.object({ event: z.object({ type: z.literal("block_event"), payload: z.object({ block_id: z.string(), name: z.literal("program_status_changed") }) }) }),
});

/** The status of the records, or undefined before the program reports its own status in the root record. A blocked record of any ID needs the user. Else the root record gives the status, so the record of a tool call does not change it. */
function statusOf(records: readonly ProgramRecord[]): Status | undefined {
  const blocked = records.find(({ state }) => state === "blocked");
  // A program can leave out the kind. The user must then answer in the tab.
  if (blocked !== undefined) return { kind: "needs_user", reason: blocked.kind ?? "question" };
  const root = records.find(({ id }) => id === undefined);
  if (root === undefined) return undefined;
  // Rex tells its clients to read a state that they do not know as idle.
  return root.state === "working" ? { kind: "working" } : { kind: "idle" };
}

/** The status in the output of `com.superlogical.terminal.program_status`. */
export function statusIn(output: string): Status | undefined {
  return statusOf(programStatus.parse(JSON.parse(output)).records);
}

function isStatusChange(line: string, block: RexBlockId): boolean {
  const event = statusEvent.safeParse(JSON.parse(line));
  return event.success && event.data.payload.event.payload.block_id === block;
}

async function statusNow(block: RexBlockId): Promise<Status | undefined> {
  const { code, output } = await rex("api", "call", "-s", block, "com.superlogical.terminal.program_status", JSON.stringify({ block_id: block, args: {} }));
  // Rex fails the call for a tab that is gone. The statuses of the tab end when `rex wait` returns.
  return code === 0 ? statusIn(output) : undefined;
}

async function* lines(stream: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let rest = "";
  for await (const chunk of stream) {
    const parts = (rest + decoder.decode(chunk, { stream: true })).split("\n");
    rest = parts.pop() ?? "";
    yield* parts;
  }
}

function key(status: Status | undefined): string | undefined {
  return status?.kind === "needs_user" ? `${status.kind}:${status.reason}` : status?.kind;
}

/**
 * Gives the status of the program in a tab now, then each change, from the OSC 7501 records of the tab.
 * Each `program_status_changed` event of the tab in `rex events` makes it read the records again, so a record that the program cleared, or that Rex dropped, is gone.
 * It ends when the program of the tab exits, and at once for a tab that is gone.
 */
export async function* programStatuses(block: RexBlockId): AsyncGenerator<Status> {
  const exit = waitForExit(block);
  const events = Bun.spawn(["rex", "events", "-s", block, "--json"], { stdout: "pipe", stderr: "ignore" });
  try {
    if (!(await isRunning(block))) return;
    const stream = lines(events.stdout);
    const ended = exit.ended.then(() => ({ done: true, value: undefined }) as const);
    const next = () => Promise.race([stream.next(), ended]);
    // The first event is the connection of `rex events` itself. The first read of the records comes after it, so no change is lost.
    if ((await next()).done === true) return;
    let current = await statusNow(block);
    if (current !== undefined) yield current;
    for (let event = await next(); event.done !== true; event = await next()) {
      if (!isStatusChange(event.value, block)) continue;
      const status = await statusNow(block);
      if (status !== undefined && key(status) !== key(current)) yield (current = status);
    }
  } finally {
    exit.stop();
    events.kill();
  }
}
