import { findIssue } from "../core/agent.ts";
import { findProject } from "../core/project.ts";
import { addDelete, deleteEffect, type DeleteSubject, hasLinks, type IssueChoice, linkLines, moveChoices, type ProjectChoice, readDeleteSubject, rewireLines } from "../core/sync/delete.ts";
import type { Named } from "../core/sync/values.ts";
import type { Control } from "../telemetry/agent.ts";
import type { TelemetryWatch } from "../telemetry/process/background.ts";
import { usageOf } from "./usage.ts";
import { settle, until, withTelemetry } from "./writes.ts";

/** A choice flag of a delete with its value, or with "" for a flag that takes no value. */
type Given = { flag: string; value: string };

/** The arguments of a delete: the reference of the target, the choice flags in their order, and whether `--yes` is given. */
type DeleteArgs = { reference: string; choices: Given[]; yes: boolean };

/**
 * The arguments of a delete. `choiceFlags` names each choice flag that the command takes, and whether it takes a value. Gives undefined for
 * no reference, a flag that the command does not take, a flag given twice, and a flag with no value.
 */
function parseDelete(args: readonly string[], choiceFlags: Readonly<Record<string, boolean>>): DeleteArgs | undefined {
  const [reference, ...rest] = args;
  if (reference === undefined || reference.startsWith("--")) return undefined;
  const parsed: DeleteArgs = { reference, choices: [], yes: false };
  for (let at = 0; at < rest.length; at += 1) {
    const flag = rest[at] ?? "";
    if (flag === "--yes" && !parsed.yes) parsed.yes = true;
    else if (Object.hasOwn(choiceFlags, flag) && !parsed.choices.some((given) => given.flag === flag)) {
      if (choiceFlags[flag] === true) at += 1;
      const value = choiceFlags[flag] === true ? rest[at] : "";
      if (value === undefined) return undefined;
      parsed.choices.push({ flag, value });
    } else return undefined;
  }
  return parsed;
}

/** The one choice flag of the arguments, or undefined with none. Two choice flags throw, because each one says what to do with the links. */
function choiceOf({ choices }: DeleteArgs): Given | undefined {
  const [first, ...others] = choices;
  if (others.length > 0) throw new Error(`Give ${choices.map(({ flag }) => flag).join(" or ")}, not both.`);
  return first;
}

/** What the Tracker does on the delete, and each link that it breaks and each agent that runs, indented. */
function subjectLines(subject: DeleteSubject): string[] {
  return [deleteEffect(subject), ...linkLines(subject).map((line) => `  ${line}`)];
}

/** What the choice does with the links: the re-wire writes, or that the user cleans up. A target with no link needs no line. */
function choiceLines(subject: DeleteSubject, keep: boolean, rewire: readonly string[]): string[] {
  if (!hasLinks(subject)) return [];
  if (keep) return ["Lander changes no other Issue, so you clean up the links."];
  return rewire.length === 0 ? [] : ["Lander re-wires the links first:", ...rewire.map((line) => `  ${line}`)];
}

/** A delete that the user chose: the words for its target, what it shows, and the add of its writes, the delete last. */
type Chosen = { name: string; lines: string[]; add: (now: number) => number[] };

/**
 * Prints what the delete does, and asks the user on a terminal for a yes to it, unless `--yes` is given. Then it makes sure that
 * telemetry runs, adds the writes only once telemetry of this build runs, because telemetry of another build would send them wrong, and
 * waits until each write settles. Off a terminal with no `--yes` it throws, because an agent or a script cannot answer.
 */
async function deleteChosen(control: Control, telemetry: TelemetryWatch, { name, lines, add }: Chosen, yes: boolean): Promise<number> {
  if (!yes && process.stdin.isTTY !== true) throw new Error([...lines, `Off a terminal Lander cannot ask, so give --yes to delete ${name}.`].join("\n"));
  for (const line of lines) console.log(line);
  if (!yes && !confirm(`Delete ${name}?`)) {
    console.error("Lander deleted nothing.");
    return 1;
  }
  return withTelemetry(telemetry, async (stopped, runs) => {
    if ((await until(stopped, () => (runs() ? true : undefined))) === undefined) {
      console.error(`${stopped()} So Lander deleted nothing.`);
      return 1;
    }
    return settle(control.db, control.config.repos, stopped, add(control.now()));
  });
}

/** Runs the command, and gives 1 with the reason printed when it throws. */
async function refusing(command: () => Promise<number>): Promise<number> {
  try {
    return await command();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

/**
 * `lander issue delete <issue> [--rewire | --keep-links] [--yes]`: the delete of the Issue through its Tracker, after the re-wire writes
 * of `--rewire`. An Issue with links needs one of the two flags.
 */
export async function deleteIssue(control: Control, telemetry: TelemetryWatch, args: readonly string[]): Promise<number> {
  const parsed = parseDelete(args, { "--rewire": false, "--keep-links": false });
  if (parsed === undefined) {
    console.error(usageOf("issue"));
    return 1;
  }
  return refusing(async () => {
    const { db, config } = control;
    const subject = readDeleteSubject(db, { kind: "issue", id: findIssue(db, parsed.reference, config.repos).id }, config.repos);
    const name = `${subject.issue.key} ${subject.issue.values.title}`;
    const given = choiceOf(parsed);
    if (hasLinks(subject) && given === undefined) {
      const hint = `${name} has links, so give --rewire to re-wire them first, or --keep-links to delete only and clean them up yourself.`;
      throw new Error([...subjectLines(subject), hint].join("\n"));
    }
    const choice: IssueChoice = given?.flag === "--rewire" ? "rewire" : "keep";
    const lines = [...subjectLines(subject), ...choiceLines(subject, choice === "keep", rewireLines(subject, choice))];
    return deleteChosen(control, telemetry, { name, lines, add: (now) => addDelete(db, subject, choice, now) }, parsed.yes);
  });
}

/** The words for the values of `--move-to`: the name of each Project where the members can move, and none. */
function moveWords(choices: readonly Named[]): string {
  return [...new Set(choices.map(({ name }) => `"${name}"`)), "none"].join(", ");
}

/**
 * The Project of `--move-to`: the one choice with the name or the ID in the Tracker, or null for none. A value that names no choice
 * throws, and so does a name of two choices, with the ID of each, because only an ID then says which Project the user means.
 */
function moveToOf(choices: readonly Named[], value: string, title: string): Named | null {
  if (value === "none") return null;
  const found = choices.filter(({ id, name }) => id === value || name === value);
  const [only, ...others] = found;
  if (only === undefined) throw new Error(`The Issues of the Project "${title}" cannot move to a Project "${value}". Give --move-to one of ${moveWords(choices)}.`);
  if (others.length > 0) throw new Error(`${found.length} Projects where the Issues of the Project "${title}" can move have the name "${value}". Give --move-to the ID of one: ${found.map(({ id }) => id).join(", ")}.`);
  return only;
}

/**
 * `lander project delete <project> [--move-to <project>|none | --keep-issues] [--yes]`: the delete of the Project through its Tracker,
 * after the moves of its Issues of `--move-to`. A Project with Issues needs one of the two flags.
 */
async function deleteProject(control: Control, telemetry: TelemetryWatch, parsed: DeleteArgs): Promise<number> {
  const { db, config } = control;
  const subject = readDeleteSubject(db, { kind: "project", id: findProject(db, parsed.reference, config.repos).id }, config.repos);
  const { title } = subject.project;
  const given = choiceOf(parsed);
  const choices = moveChoices(db, subject);
  if (hasLinks(subject) && given === undefined) {
    const hint = `The Project "${title}" has Issues, so give --move-to one of ${moveWords(choices)} to move them first, or --keep-issues to delete only and move them yourself.`;
    throw new Error([...subjectLines(subject), hint].join("\n"));
  }
  // A Project with no Issue needs no choice, and a --move-to that it gets still names a Project to move to or none.
  const choice: ProjectChoice = given?.flag === "--move-to" ? { moveTo: moveToOf(choices, given.value, title) } : "keep";
  const lines = [...subjectLines(subject), ...choiceLines(subject, choice === "keep", rewireLines(subject, choice))];
  return deleteChosen(control, telemetry, { name: `the Project "${title}"`, lines, add: (now) => addDelete(db, subject, choice, now) }, parsed.yes);
}

/**
 * `lander project delete`: adds the delete of the Project with the moves of its Issues, makes sure that telemetry runs, and waits until
 * each write settles. Gives 0 when each write is done, and 1 when one is skipped or failed, when a flag is wrong, after a no, or when
 * telemetry cannot run.
 */
export async function projectCommand(control: Control, telemetry: TelemetryWatch, args: readonly string[]): Promise<number> {
  const [verb, ...rest] = args;
  const parsed = verb === "delete" ? parseDelete(rest, { "--move-to": true, "--keep-issues": false }) : undefined;
  if (parsed === undefined) {
    console.error(usageOf("project"));
    return 1;
  }
  return refusing(() => deleteProject(control, telemetry, parsed));
}
