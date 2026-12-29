import type { TrackerName } from "../../core/config/user-file.ts";
import type { Named, StoredIssue, Team, TrackerOption } from "../../core/sync/values.ts";
import { type Change, editable, priorities } from "../../core/sync/change.ts";
import { estimatesOff, type Write } from "../../core/sync/write.ts";
import { type IssueTexts, openText } from "./draft.ts";
import { type Act, type Candidate, type Choice, type Form, formLines, type Step, tail } from "./edit.ts";
import { broken, fit, type Line, line, outcomeParts, type Part, plain, widthOf, wrapParts } from "../lines.ts";

/** A field of an Issue that the board edits. */
export type Field = keyof (typeof editable)["github"] | keyof (typeof editable)["linear"];

/** The fields of an Issue of the Tracker, in the order of the rows at the top of its detail pane. */
export function fieldsOf(tracker: TrackerName): Field[] {
  return Object.keys(editable[tracker]) as Field[];
}

/** The label of the field on its row. A GitHub Issue has many Projects, and a Linear Issue one. */
function labelOf(tracker: TrackerName, field: Field): string {
  switch (field) {
    case "projects":
      return tracker === "github" ? "Projects" : "Project";
    case "blockers":
      return "blocked by";
    case "due_date":
      return "due date";
    default:
      return field;
  }
}

const none: Part = { text: "none", color: "faint" };

/** One value, or `none` for an empty one. */
function oneParts(text: string): Part[] {
  return text === "" ? [none] : [{ text: plain(text) }];
}

/** The values of a list, each whole, so that a row wraps only between two values, or `none`. */
function listParts(names: string[]): Part[] {
  if (names.length === 0) return [none];
  return names.flatMap((name, at): Part[] => [...(at === 0 ? [] : [{ text: " " }]), { text: plain(at === names.length - 1 ? name : `${name},`), whole: true }]);
}

/** The current value of a field, as its row shows it. The body shows its first line that is not blank. */
function valueParts({ source, values }: StoredIssue, field: Field): Part[] {
  switch (field) {
    case "title":
    case "state":
      return oneParts(values[field]);
    case "body":
      return oneParts(values.body.split(/\r?\n/).find((text) => text.trim() !== "")?.trim() ?? "");
    case "status":
      return listParts(values.status.map(({ project, option }) => `${project === null ? "" : `${project.name}: `}${option?.name ?? "none"}`));
    case "labels":
      return listParts(values.labels);
    case "projects":
    case "assignees":
      return listParts(values[field].map(({ name }) => name));
    case "blockers":
      return listParts(values.blockers.map(({ key }) => key));
    case "milestone":
      return oneParts(values.milestone?.name ?? "");
    case "priority":
      return values.priority === null ? [none] : [{ text: priorities[values.priority] ?? String(values.priority) }];
    case "estimate":
      return oneParts(values.estimate?.name ?? "");
    case "due_date":
      return oneParts(values.due_date ?? "");
    case "team":
      return oneParts(source);
  }
}

/** A list of values to pick, with an empty filter, and the reason that it has none when the reason is not that telemetry has not read them. */
function pick(title: string, choices: Choice[], empty?: string): Step {
  return { kind: "list", title, choices, index: Math.max(0, choices.findIndex(({ current }) => current)), filter: "", ...(empty === undefined ? {} : { empty }) };
}

/** A choice that adds the value when the Issue lacks it, and removes it when the Issue has it. */
function toggled(label: string, has: boolean, change: (kind: "add" | "remove") => Act): Choice {
  const kind = has ? "remove" : "add";
  return { label, current: has, does: kind, choose: () => change(kind) };
}

/**
 * The choices of a field of Named values: each value that the source offers, and each value that the Issue has that the source no longer
 * offers, for example a closed Project, so the user can remove it. A field that takes add and remove marks each value it has, and enter
 * adds a value or removes it. A field of one value sets it, and `none` clears it.
 */
function namedChoices(issue: StoredIssue, field: "projects" | "assignees", offered: Named[]): Choice[] {
  const current = issue.values[field];
  const values = [...offered, ...current.filter((value) => !offered.some(({ id }) => id === value.id))];
  const edit = (change: Change): Act => ({ kind: "edit", issue, change });
  const kinds: readonly string[] = editable[issue.tracker][field];
  if (kinds.includes("set")) {
    const cleared: Choice = { label: "none", current: current.length === 0, choose: () => edit({ field, kind: "set", value: null }) };
    return [cleared, ...values.map((value) => ({ label: value.name, current: current[0]?.id === value.id, choose: () => edit({ field, kind: "set", value }) }))];
  }
  return values.map((value) => toggled(value.name, current.some(({ id }) => id === value.id), (kind) => edit({ field, kind, value })));
}

/** The values of the kind that the source offers, with only the ID and the name of each. */
function offered(options: TrackerOption[], kind: TrackerOption["kind"], parent: string | null = null): Named[] {
  return options.filter((option) => option.kind === kind && option.parent === parent).map(({ id, name }) => ({ id, name }));
}

/**
 * What the steps of the fields read: the options of the source of the Issue, the Linear teams, the Issues that can block it, and its title
 * and its body with their drafts.
 */
export type FieldReads = { options: TrackerOption[]; teams: () => Team[]; blockers: () => Candidate[]; texts: () => IssueTexts };

/** The choices of the team of a Linear Issue: each team by its key and its name, with a mark on each team that no Repo names. */
function teamChoices(issue: StoredIssue, teams: Team[]): Choice[] {
  return teams.map((team) => ({
    label: plain(`${team.key}  ${team.name}`),
    ...(team.repo === null ? { value: { text: "leaves the board", color: "muted" } } : {}),
    current: team.key.toLowerCase() === issue.source.toLowerCase(),
    choose: () => ({ kind: "edit", issue, change: { field: "team", kind: "set", value: team.key } }),
  }));
}

/**
 * What enter on the field of the Issue does: the text field of the title with its draft or of the due date, a list of the values to
 * pick, or the editor on the body with its draft. The title of each step names the field.
 */
export function fieldStep(issue: StoredIssue, field: Field, reads: FieldReads): Step | Extract<Act, { kind: "editor" }> {
  const { key, values } = issue;
  const { options } = reads;
  const title = labelOf(issue.tracker, field);
  const edit = (change: Change): Act => ({ kind: "edit", issue, change });
  switch (field) {
    case "title":
    case "body":
      return openText(title, reads.texts()[field]);
    case "due_date":
      return { kind: "text", title, text: values.due_date ?? "", done: "save", ends: (text) => edit({ field, kind: "set", value: text.trim() === "" ? null : text.trim() }) };
    case "state":
      return pick(title, (["open", "closed"] as const).map((value) => ({ label: value, current: values.state === value, choose: () => edit({ field, kind: "set", value }) })));
    case "status":
      return pick(
        title,
        values.status.flatMap(({ project, option }) =>
          offered(options, "status", project?.id ?? null).map((value) => ({
            label: project === null ? value.name : `${project.name}: ${value.name}`,
            current: option?.id === value.id,
            choose: () => edit({ field, kind: "set", value: { project, name: value.name } }),
          })),
        ),
        values.status.length === 0 ? `${plain(key)} is in no GitHub Project, so it has no status. Add a Project first.` : undefined,
      );
    case "labels":
      return pick(
        title,
        offered(options, "label").map((value) => toggled(value.name, values.labels.includes(value.name), (kind) => edit({ field, kind, value }))),
      );
    case "projects":
      return pick(title, namedChoices(issue, field, offered(options, "project")));
    case "assignees":
      return pick(title, namedChoices(issue, field, offered(options, "person")));
    case "blockers": {
      const stored = reads.blockers();
      const listed = [...stored, ...values.blockers.filter((blocker) => !stored.some((other) => other.id === blocker.id)).map((blocker) => ({ ...blocker, title: "" }))];
      return pick(
        title,
        listed.map((blocker) =>
          toggled(
            plain(`${blocker.key}  ${blocker.title}`.trim()),
            values.blockers.some((other) => other.id === blocker.id),
            (kind) => edit({ field, kind, value: { id: blocker.id, key: blocker.key } }),
          ),
        ),
      );
    }
    case "milestone": {
      // A Linear project milestone belongs to the first Project of the Issue, and a GitHub milestone to no Project.
      const milestones = [...offered(options, "milestone"), ...(values.projects[0] === undefined ? [] : offered(options, "milestone", values.projects[0].id))];
      const cleared: Choice = { label: "none", current: values.milestone === null, choose: () => edit({ field, kind: "set", value: null }) };
      return pick(title, [cleared, ...milestones.map((value) => ({ label: value.name, current: values.milestone?.id === value.id, choose: () => edit({ field, kind: "set", value }) }))]);
    }
    case "priority":
      return pick(title, priorities.map((name, value) => ({ label: name, current: values.priority === value, choose: () => edit({ field, kind: "set", value }) })));
    case "estimate": {
      // A team with estimates off has no scale, so its list is empty and says why.
      const scale = offered(options, "estimate");
      const cleared: Choice = { label: "none", current: values.estimate === null, choose: () => edit({ field, kind: "set", value: null }) };
      const choices = scale.map((value): Choice => ({ label: value.name, current: values.estimate?.id === value.id, choose: () => edit({ field, kind: "set", value }) }));
      return pick(title, scale.length === 0 ? [] : [cleared, ...choices], estimatesOff(issue, options));
    }
    case "team":
      return pick(title, teamChoices(issue, reads.teams()));
  }
}

/** The most lines of the list of an open field under its row: its filter and a page of its choices. */
const listHeight = 10;

/**
 * The lines of the field rows of the Issue, one block for each field, `size` cells wide, in a pane `height` lines high. Each row shows the
 * marker of the selected field, the label, and the value, with the mark of a pending write of the field at its end. The title and the
 * body show one line cut to fit, and each other value wraps under the column of the values. While the selected field is `open`, its row
 * shows the end of the typed text with the cursor in place of the value, or its list shows under the row, and the reason of a refused
 * write shows under both, each at the column of the values. The block of an open list is shorter than the pane, so its selected choice shows.
 */
export function fieldLines(issue: StoredIssue, writes: Write[], selected: number, open: Form | undefined, size: number, height: number): Line[][] {
  const fields = fieldsOf(issue.tracker);
  const width = Math.max(...fields.map((field) => labelOf(issue.tracker, field).length));
  const column = 3 + width + 2;
  const room = size - column;
  const pad: Part = { text: " ".repeat(column) };
  const indented = (shown: Line) => line([pad, ...shown.parts], size, shown.band);
  const [glyph] = outcomeParts("pending");
  return fields.map((field, at) => {
    const chosen = at === selected;
    const marker: Part = chosen ? { text: "› ", color: "accent", bold: true } : { text: "  " };
    const head: Part[] = [{ text: " " }, marker, { text: labelOf(issue.tracker, field).padEnd(width), color: "muted", bold: chosen }, { text: "  " }];
    const step = chosen ? open?.step : undefined;
    const pending: Part[] = writes.some((write) => write.outcome === null && write.field === field) ? [{ ...glyph, text: `  ${glyph.text}`, whole: true }] : [];
    const cut = room - widthOf(pending);
    const value = step?.kind === "text" ? [{ text: tail(`${plain(step.text)}▏`, cut) }] : valueParts(issue, field);
    const [first = none] = value;
    const cutLine = [{ ...first, text: fit(first.text, Math.min(Bun.stringWidth(first.text), cut)) }, ...pending];
    const [top = [], ...more] = step?.kind === "text" || field === "title" || field === "body" ? [cutLine] : wrapParts([...value, ...pending], room);
    const rows = [line([...head, ...top], size, chosen), ...more.map((parts) => line([pad, ...parts], size, chosen))];
    const error = chosen && open !== undefined && open.error !== "" ? broken(open.error, room).map((text) => indented(line([{ text, color: "bad" }], room))) : [];
    // OpenTUI 0.9.17 scrolls no box as high as the pane into view, so the block of an open list leaves one line of the pane.
    const list = step?.kind === "list" && open !== undefined ? formLines({ ...open, error: "" }, room, Math.min(listHeight, height - 1 - rows.length - error.length)).map(indented) : [];
    return [...rows, ...list, ...error];
  });
}
