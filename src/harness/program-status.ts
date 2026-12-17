import { z } from "zod";
import type { RexBlockId, Status } from "./contract.ts";
import { lines } from "./lines.ts";
import { isRunning, rex, waitForExit } from "./rex.ts";
import { stoppable } from "./stoppable.ts";

// OSC 7501 is the program status protocol of Rex: https://www.superlogical.com/rex/docs/build/program-status

/** One OSC 7501 record of a tab, as Rex gives it. Rex leaves out the kind of a blocked record when the program gave none. */
const programRecord = z.object({ state: z.string(), kind: z.enum(["permission", "question", "auth"]).optional(), updated_at: z.string() });

/** The OSC 7501 records of a tab, by the ID of each record. The root record has the ID "". */
export type ProgramRecords = ReadonlyMap<string, z.output<typeof programRecord>>;

/** The result of `com.superlogical.terminal.program_status`. Rex leaves out the ID of the root record. */
const programStatus = z.object({ records: z.array(programRecord.extend({ id: z.string().default("") })) });

/** A block event of `rex events --json`: the block, the name of the change, and the body of the change. */
const blockEvent = z
  .object({ payload: z.object({ event: z.object({ type: z.literal("block_event"), payload: z.object({ block_id: z.string(), name: z.string(), payload: z.unknown() }) }) }) }) // terminology: keep, the fields of the Rex event
  .transform(({ payload: { event } }) => ({ block: event.payload.block_id, name: event.payload.name, body: event.payload.payload })); // terminology: keep, the fields of the Rex event
const statusChanged = z.object({ id: z.string(), record: programRecord });
/** Rex lists each record that it removes: the records below a cleared record too, and each record of the tab for a clear with no ID or when the program exits. */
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
export function recordsOf(output: string): ProgramRecords {
  return new Map(programStatus.parse(JSON.parse(output)).records.map(({ id, ...record }) => [id, record]));
}

/** The records after one line of `rex events --json`. A line about another block, or about another change, leaves the records as they are. */
export function afterEvent(records: ProgramRecords, block: RexBlockId, line: string): ProgramRecords {
  const event = blockEvent.safeParse(JSON.parse(line));
  if (!event.success || event.data.block !== block) return records;
  const { name, body } = event.data;
  if (name === "program_status_removed") {
    const { ids } = statusRemoved.parse(body);
    return new Map([...records].filter(([id]) => !ids.includes(id)));
  }
  if (name !== "program_status_changed") return records;
  const { id, record } = statusChanged.parse(body);
  // A change that is older than the record that Lander read is a change that the record already holds.
  const held = records.get(id);
  if (held !== undefined && Date.parse(record.updated_at) < Date.parse(held.updated_at)) return records;
  return new Map(records).set(id, record);
}

/**
 * The status that the records give, or undefined while the program has not reported its own status in the root record.
 * A blocked record of any ID needs the user. Else the root record gives the status, so the record of a tool call does not change it.
 */
export function statusOf(records: ProgramRecords): Status | undefined {
  const blocked = [...records.values()].find(({ state }) => state === "blocked");
  // A program can leave out the kind. The user must then answer in the tab.
  if (blocked !== undefined) return statuses[blocked.kind ?? "question"];
  const root = records.get("");
  if (root === undefined) return undefined;
  return root.state === "working" ? statuses.working : statuses.idle;
}

/**
 * Gives the status of the program in a tab now, then each change, from the OSC 7501 records of the tab.
 * It reads the records one time, then applies each change and each removal that `rex events` gives, so it loses no change.
 * It gives no status while the records give none. It ends when the program of the tab exits, at once for a tab that is gone, and at once
 * when its consumer stops it.
 */
export function programStatuses(block: RexBlockId): AsyncIterable<Status> {
  return stoppable((stopped) => statusesOf(block, stopped));
}

async function* statusesOf(block: RexBlockId, stopped: Promise<void>): AsyncGenerator<Status> {
  const exit = waitForExit(block);
  const events = Bun.spawn(["rex", "events", "-s", block, "--json"], { stdout: "pipe", stderr: "ignore" });
  try {
    if (!(await isRunning(block))) return;
    const stream = lines(events.stdout);
    const ended = Promise.race([exit.ended, stopped]).then(() => ({ done: true, value: undefined }) as const);
    const next = () => Promise.race([stream.next(), ended]);
    // The first event is the connection of `rex events` itself. The first read of the records comes after it, so no change is lost.
    if ((await next()).done === true) return;
    const { code, output } = await rex("api", "call", "-s", block, "com.superlogical.terminal.program_status", JSON.stringify({ block_id: block, args: {} }));
    // Rex fails the call for a tab that closed after the check above.
    if (code !== 0) return;
    let records = recordsOf(output);
    let current: Status | undefined;
    for (;;) {
      const status = statusOf(records);
      if (status !== undefined && status !== current) yield (current = status);
      const event = await next();
      if (event.done === true) return;
      records = afterEvent(records, block, event.value);
    }
  } finally {
    exit.stop();
    events.kill();
  }
}
