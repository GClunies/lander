import { z } from "zod";
import { isTable } from "../core/config/field.ts";
import { commandLine } from "./command.ts";
import type { Launch, RexBlockId, Status } from "./contract.ts";
import { lines } from "./lines.ts";

async function rex(...args: string[]): Promise<{ code: number; output: string; errors: string }> {
  const run = Bun.spawn(["rex", ...args], { stdout: "pipe", stderr: "pipe" });
  const [output, errors, code] = await Promise.all([run.stdout.text(), run.stderr.text(), run.exited]);
  return { code, output, errors };
}

/** Opens a Rex tab in the session of Lander. The tab starts the interactive login shell of the user in the folder, and Rex types the command line into it, as a user does, so the prompt hooks of the shell run first. */
export async function openTab({ command, folder }: Launch, args: readonly string[]): Promise<RexBlockId> {
  const lander = Bun.env.REX_BLOCK;
  if (lander === undefined) throw new Error("Lander runs in a Rex tab, and REX_BLOCK is not set.");
  const options = { cwd: folder, initial_input: `${commandLine(command, args)}\n` };
  const request = { focus: false, layout: { block: { flavor: "com.superlogical.terminal.shell", options } } };
  const { code, output, errors } = await rex("api", "call", "-s", lander, "session.new_window", JSON.stringify(request));
  const opened: unknown = code === 0 ? JSON.parse(output) : undefined;
  const block = isTable(opened) && Array.isArray(opened.block_ids) ? opened.block_ids[0] : undefined;
  if (typeof block !== "string") throw new Error(`Rex opened no tab in ${folder}: ${errors.trim() || output.trim()}`);
  return block as RexBlockId;
}

/** Whether the tab has a program that runs. A tab that is gone has none. */
export async function isRunning(block: RexBlockId): Promise<boolean> {
  const { code, output } = await rex("api", "call", "-s", block, "com.superlogical.terminal.process", JSON.stringify({ block_id: block, args: {} }));
  // Rex fails the call for a tab that is gone. Lander reads that as a tab that it cannot reach.
  if (code !== 0) return false;
  const process: unknown = JSON.parse(output);
  return isTable(process) && isTable(process.child);
}

/** Waits until the program of the tab exits or the tab closes, with `rex wait`. It ends at once for a tab that is gone. */
export function waitForExit(block: RexBlockId): { ended: Promise<void>; stop(): void } {
  const wait = Bun.spawn(["rex", "wait", "-s", block, block], { stdout: "ignore", stderr: "ignore" });
  return { ended: wait.exited.then(() => undefined), stop: () => wait.kill() };
}

/** One OSC 7501 record of a tab, as Rex gives it. A record that waits for the user says what for. */
const programRecord = z.union([
  z.object({ state: z.literal("blocked"), kind: z.enum(["permission", "question", "auth"]), updated_at: z.string() }),
  z.object({ state: z.enum(["idle", "working", "done", "error"]), updated_at: z.string() }),
]);

/** The OSC 7501 records of a tab, by the ID of each record. The root record has the ID "". */
export type ProgramRecords = ReadonlyMap<string, z.output<typeof programRecord>>;

const programStatusResult = z.object({ records: z.array(programRecord.and(z.object({ id: z.string().default("") }))) });

const blockEvent = z.object({
  payload: z.object({
    event: z.object({ type: z.literal("block_event"), payload: z.object({ block_id: z.string(), name: z.string(), payload: z.unknown() }) }),
  }),
});
const statusChanged = z.object({ id: z.string(), record: programRecord });
const statusRemoved = z.object({ ids: z.array(z.string()) });

/** The statuses that OSC 7501 records give. A status is one of these objects, so two statuses are equal when they are the same object. */
const statuses = {
  working: { kind: "working" },
  idle: { kind: "idle" },
  permission: { kind: "needs_user", reason: "permission" },
  question: { kind: "needs_user", reason: "question" },
  auth: { kind: "needs_user", reason: "auth" },
} as const satisfies Record<string, Status>;

/** Parses the result of `com.superlogical.terminal.program_status`. */
export function recordsOf(result: string): ProgramRecords {
  return new Map(programStatusResult.parse(JSON.parse(result)).records.map(({ id, ...record }) => [id, record]));
}

/** The records after one line of `rex events --json`. A line about another block, or about another change, leaves the records as they are. */
export function afterEvent(records: ProgramRecords, block: RexBlockId, line: string): ProgramRecords {
  const event = blockEvent.safeParse(JSON.parse(line));
  if (!event.success || event.data.payload.event.payload.block_id !== block) return records;
  const { name, payload } = event.data.payload.event.payload;
  if (name === "program_status_removed") {
    const { ids } = statusRemoved.parse(payload);
    return new Map([...records].filter(([id]) => !ids.includes(id)));
  }
  if (name !== "program_status_changed") return records;
  const { id, record } = statusChanged.parse(payload);
  // A change that is older than the record that Lander read is a change that the record already holds.
  const held = records.get(id);
  if (held !== undefined && Date.parse(record.updated_at) < Date.parse(held.updated_at)) return records;
  return new Map(records).set(id, record);
}

/**
 * The status that the records of a tab give: `blocked` is needs_user with the kind of the record as the reason, `working` is working,
 * and `idle`, `done`, and `error` are idle. A record that waits for the user wins over a record that works. A tab with no record is idle.
 */
export function statusOf(records: ProgramRecords): Status {
  const all = [...records.values()];
  const blocked = all.find((record) => record.state === "blocked");
  if (blocked?.state === "blocked") return statuses[blocked.kind];
  return all.some(({ state }) => state === "working") ? statuses.working : statuses.idle;
}

/**
 * Gives the status that the program of the tab reports with OSC 7501 now, then each change, from `rex events`. A program that has reported
 * no status yet has no status to give, so the first status comes with the first report. It ends when the program exits, and at once for a tab that is gone.
 */
export async function* programStatus(block: RexBlockId): AsyncGenerator<Status> {
  const exit = waitForExit(block);
  const stream = Bun.spawn(["rex", "events", "-s", block, "--json"], { stdout: "pipe", stderr: "ignore" });
  const events = lines(stream.stdout);
  const ended = exit.ended.then(() => ({ done: true as const, value: undefined }));
  const next = () => Promise.race([events.next(), ended]);
  try {
    // The first event of the stream is the connection of the stream itself. The records that Lander reads after it miss no change.
    if (!(await isRunning(block)) || (await next()).done === true) return;
    const { code, output } = await rex("api", "call", "-s", block, "com.superlogical.terminal.program_status", JSON.stringify({ block_id: block, args: {} }));
    // Rex fails the call for a tab that closed after the check above.
    if (code !== 0) return;
    let records = recordsOf(output);
    let current: Status | undefined;
    for (;;) {
      const status = statusOf(records);
      if ((current !== undefined || records.size > 0) && status !== current) yield (current = status);
      const event = await next();
      if (event.done === true) return;
      records = afterEvent(records, block, event.value);
    }
  } finally {
    stream.kill();
    exit.stop();
  }
}
