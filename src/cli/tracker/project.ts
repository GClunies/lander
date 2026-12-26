import { findProject } from "../../core/project.ts";
import { readProjectValues } from "../../core/sync/values.ts";
import { addEdit, type ProjectChange } from "../../core/sync/write.ts";
import type { Control } from "../../telemetry/agent.ts";
import type { TelemetryWatch } from "../../telemetry/process/background.ts";
import { deleteProject } from "./delete.ts";
import { bodyOf } from "./issue.ts";
import { usageOf } from "../usage.ts";
import { refusing, settle, withTelemetry } from "./writes.ts";

/** The flags of `lander project edit`, each with the field of the Project that it sets. */
const textFlags = { "--summary": "summary", "--body-file": "body" } as const satisfies Record<string, ProjectChange["field"]>;

/** A flag of `lander project edit` with its value. */
type Given = { flag: keyof typeof textFlags; value: string };

/**
 * The arguments of `lander project edit`: the reference of the Project and its flags in their order. Gives undefined for no reference, no
 * flag, a flag that the command does not take, a flag given twice, and a flag with no value.
 */
function parseEdit(args: readonly string[]): { reference: string; flags: Given[] } | undefined {
  const [reference, ...rest] = args;
  if (reference === undefined || reference.startsWith("--")) return undefined;
  const flags: Given[] = [];
  for (let at = 0; at < rest.length; at += 2) {
    const flag = rest[at] ?? "";
    const value = rest[at + 1];
    if (value === undefined || !Object.hasOwn(textFlags, flag) || flags.some((given) => given.flag === flag)) return undefined;
    flags.push({ flag: flag as Given["flag"], value });
  }
  return flags.length === 0 ? undefined : { reference, flags };
}

/**
 * `lander project edit <project> [--summary <text>] [--body-file <file>|-]`: one write for each flag, both or none. The base of each write
 * is the text that telemetry last read.
 */
async function edit(control: Control, telemetry: TelemetryWatch, reference: string, flags: readonly Given[]): Promise<number> {
  const { db, config } = control;
  const project = readProjectValues(db, findProject(db, reference, config.repos).id);
  const changes = await Promise.all(
    flags.map(async ({ flag, value }): Promise<ProjectChange> => ({ field: textFlags[flag], kind: "set", value: flag === "--body-file" ? await bodyOf(value) : value })),
  );
  const now = control.now();
  const ids = db.transaction(() => changes.map((change) => addEdit(db, project, change, now))).immediate();
  return withTelemetry(telemetry, (stopped) => settle(db, config.repos, stopped, ids));
}

/**
 * `lander project edit` and `lander project delete`: adds the writes of the user, makes sure that telemetry runs as the board does, and
 * waits until telemetry settles each write. Gives 0 when each write is done, and 1 when one is skipped or failed, when a flag is wrong,
 * after a no to the question of a delete, or when telemetry cannot run.
 */
export async function projectCommand(control: Control, telemetry: TelemetryWatch, args: readonly string[]): Promise<number> {
  const [verb, ...rest] = args;
  if (verb === "delete") return deleteProject(control, telemetry, rest);
  const parsed = verb === "edit" ? parseEdit(rest) : undefined;
  if (parsed === undefined) {
    console.error(usageOf("project"));
    return 1;
  }
  return refusing(() => edit(control, telemetry, parsed.reference, parsed.flags));
}
