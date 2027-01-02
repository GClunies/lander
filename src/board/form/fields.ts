import type { TrackerName } from "../../core/config/user-file.ts";
import type { Named, StoredIssue, Team, TrackerOption } from "../../core/sync/values.ts";
import { type Change, editable, priorities } from "../../core/sync/change.ts";
import { estimatesOff, type Write, writeText } from "../../core/sync/write.ts";
import { type IssueTexts, openText, textLabels } from "./draft.ts";
import type { ItemId } from "./action.ts";
import { type Act, type Candidate, type Choice, type Form, formLines, type Step, tail } from "./edit.ts";
import { broken, type Line, line, outcomeParts, type Part, plain, widthOf, wrapParts } from "../lines.ts";
import { phaseParts } from "../theme/phase.ts";

/** A field of an Issue that the board edits. The state is not one, because a pick of the status opens or closes the Issue. */
export type Field = Exclude<keyof (typeof editable)["github"] | keyof (typeof editable)["linear"], "state">;

/** What `tab` selects in the detail pane of an Issue: a field, the heading of its Lifecycle, or an item that offers actions. */
export type Stop = Field | "lifecycle" | ItemId;

/** A field of an Issue that the detail pane shows: one that the board edits, or the phase, which follows the status and takes no edit. */
type Shown = Field | "phase";
/** A field in the two columns between the title and the body. */
type Cell = Exclude<Shown, "title" | "body">;

/** The rows of the two columns of an Issue of each Tracker. */
const columns: Record<TrackerName, readonly (readonly [left: Cell | undefined, right: Cell | undefined])[]> = {
  github: [
    ["status", "phase"],
    ["projects", "labels"],
    ["blockers", "assignees"],
    [undefined, "milestone"],
  ],
  linear: [
    ["status", "phase"],
    ["projects", "labels"],
    ["priority", "assignees"],
    ["estimate", "milestone"],
    ["blockers", "due_date"],
    ["team", undefined],
  ],
};

/** The fields of the row that the board edits. */
const editedIn = (row: readonly (Cell | undefined)[]) => row.filter((field): field is Exclude<Cell, "phase"> => field !== undefined && field !== "phase");

/** The fields of an Issue of the Tracker that the board edits, in reading order: the title, each row of the two columns, and the body. */
export function fieldsOf(tracker: TrackerName): Field[] {
  return ["title", ...columns[tracker].flatMap(editedIn), "body"];
}

const labels: Record<Exclude<Shown, "projects">, string> = {
  ...textLabels,
  status: "Status",
  phase: "Phase",
  labels: "Labels",
  blockers: "Blockers",
  assignees: "Assignees",
  milestone: "Milestone",
  priority: "Priority",
  estimate: "Estimate",
  due_date: "Due date",
  team: "Team",
};

/** The label of the field. A GitHub Issue has many Projects, and a Linear Issue one. */
function labelOf(tracker: TrackerName, field: Shown): string {
  if (field === "projects") return tracker === "github" ? "Projects" : "Project";
  return labels[field];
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

/** The current value of a field. The body has none here, because the pane shows it whole as Markdown. */
function valueParts({ source, values }: StoredIssue, field: Cell | "title"): Part[] {
  switch (field) {
    case "title":
      return [{ text: plain(values.title), color: "accent", bold: true }];
    case "status":
      return oneParts(values.status[0].option?.name ?? "");
    case "phase":
      return values.phase === null ? [none] : phaseParts(values.phase);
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
  const { values } = issue;
  const { options } = reads;
  const title = labelOf(issue.tracker, field);
  const edit = (change: Change): Act => ({ kind: "edit", issue, change });
  switch (field) {
    case "title":
    case "body":
      return openText(title, reads.texts()[field]);
    case "due_date":
      return { kind: "text", title, text: values.due_date ?? "", done: "save", ends: (text) => edit({ field, kind: "set", value: text.trim() === "" ? null : text.trim() }) };
    case "status": {
      const current = values.status[0].option;
      return pick(title, offered(options, "status").map(({ id, name }) => ({ label: name, current: current?.id === id, choose: () => edit({ field, kind: "set", value: { project: null, name } }) })));
    }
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

/** The field of the pane that the write changes, or undefined for a write that changes none, such as a delete. */
function fieldOf(write: Write): Field | undefined {
  switch (write.field) {
    case "state":
      return "status";
    case "issue":
    case "parent":
    case "project":
    case "summary":
      return undefined;
    default:
      return write.field;
  }
}

/** What the write changes, as a key: one element of a list, the status in one place, which the state follows, or the whole field. */
function targetOf(write: Write): string {
  if (write.kind === "add" || write.kind === "remove") return `${write.field}:${write.value.id}`;
  if (write.field === "state") return "status:";
  if (write.field !== "status") return write.field;
  const { project } = write.value;
  return `status:${project === "each" ? project : (project?.id ?? "")}`;
}

type Unsaved = Write & { outcome: "skipped" | "failed"; reason: string };

/** The writes that were skipped or failed, with the oldest first, as `writes` is, each until a newer write changes the same target. */
function unsaved(writes: Write[]): Unsaved[] {
  return writes.filter((write, at): write is Unsaved => (write.outcome === "skipped" || write.outcome === "failed") && !writes.slice(at + 1).some((newer) => targetOf(newer) === targetOf(write)));
}

/** Whether the write is pending and marks the field. The status shows no Status of a GitHub Project, so a write of one gives it no mark. */
function pendsOn(field: Shown, write: Write): boolean {
  return write.outcome === null && fieldOf(write) === field && (write.field !== "status" || write.value.project === null);
}

/** The most lines of the list of an open field under its row: its filter and a page of its choices. */
const listHeight = 10;
/** The width of the marker of the selected field. */
const markerWidth = 2;
/** The cells from the left edge of a column to its values: the marker, and the labels with two spaces. */
const valueColumn = markerWidth + 11;

/** Lines of the detail pane that show together, with the fields or the item that the user selects in them, and the outcomes of the lost writes of these fields under them. */
export type Block = { fields: Stop[]; lines: Line[]; outcomes: Line[] };

/**
 * The blocks of the fields of the Issue, `size` cells wide, in a pane `height` lines high: the title as the heading of the pane, each row of
 * the two columns, and the heading of the body. The selected field has a marker and the band. Each value wraps in its column and ends with
 * the mark of a pending write of its field. While the selected field is `open`, the end of the typed text with the cursor takes the place
 * of its value, or its list shows under its row, and the reason of a refused write shows under both, from the column of its value to the
 * right edge. The writes of a field that were skipped or failed, each with its reason, are apart from the lines, so the lines of an open
 * list are fewer than the pane holds, and its selected choice shows. The title has each such write that changes no field of the pane.
 */
export function fieldBlocks(issue: StoredIssue, writes: Write[], selected: Stop, open: Form | undefined, size: number, height: number): { title: Block; rows: Block[]; body: Block } {
  const lost = unsaved(writes);
  const [glyph] = outcomeParts("pending");
  const marker = (field: Shown): Part => (field === selected ? { text: "› ", color: "accent", bold: true } : { text: " ".repeat(markerWidth) });
  const pending = (field: Shown): Part[] => (writes.some((write) => pendsOn(field, write)) ? [{ ...glyph, text: `  ${glyph.text}`, whole: true }] : []);
  const value = (field: Cell | "title", room: number): Part[][] => {
    const mark = pending(field);
    const step = field === selected ? open?.step : undefined;
    return step?.kind === "text" ? [[{ text: tail(`${plain(step.text)}▏`, room - widthOf(mark)) }, ...mark]] : wrapParts([...valueParts(issue, field), ...mark], room);
  };
  const outcomes = (field: Shown, room: number): Part[][] =>
    lost
      .filter((write) => (fieldOf(write) ?? "title") === field)
      .flatMap((write) => [...wrapParts([...outcomeParts(write.outcome), { text: `  ${plain(writeText(write))}` }], room), ...broken(write.reason, room).map((text): Part[] => [{ text, color: "muted" }])]);
  /** The lines of the open field under the `above` lines of its block: its list, and the reason of a refused write. */
  const opened = (column: number, above: number): Line[] => {
    if (open === undefined) return [];
    const room = size - column;
    const indented = ({ parts, band }: Line) => line([{ text: " ".repeat(column) }, ...parts.map((part) => ({ ...part, band }))], size);
    const error = open.error === "" ? [] : broken(open.error, room).map((text) => line([{ text, color: "bad" }], room));
    // OpenTUI 0.9.17 scrolls no box as high as the pane into view, so the block of an open list leaves one line of the pane.
    const list = open.step.kind === "list" ? formLines({ ...open, error: "" }, room, Math.min(listHeight, height - 1 - above - error.length)) : [];
    return [...list, ...error].map(indented);
  };
  const full = (field: Field, lines: Part[][]) => lines.map((parts, at) => line([at === 0 ? marker(field) : { text: " ".repeat(markerWidth) }, ...parts], size, field === selected));
  const fullOutcomes = (field: Field) => outcomes(field, size - markerWidth - 1).map((parts) => line([{ text: " ".repeat(markerWidth) }, ...parts], size));

  /** The lines of a field in its column, `width` cells wide. */
  const cell = (field: Cell | undefined, width: number): Part[][] => {
    if (field === undefined) return [];
    const room = width - valueColumn - 1;
    const label: Part = { text: labelOf(issue.tracker, field).padEnd(valueColumn - markerWidth), color: "muted", bold: field === selected };
    const pad: Part = { text: " ".repeat(valueColumn) };
    const lines = value(field, room).map((parts, at) => line([...(at === 0 ? [marker(field), label] : [pad]), ...parts], width).parts);
    return lines.map((parts) => parts.map((part) => ({ ...part, band: field === selected })));
  };
  const cellOutcomes = (field: Cell | undefined, width: number): Part[][] => (field === undefined ? [] : outcomes(field, width - valueColumn - 1).map((parts) => line([{ text: " ".repeat(valueColumn) }, ...parts], width).parts));
  const left = Math.floor(size / 2);
  /** The lines of the left cell beside the lines of the right cell. */
  const beside = (one: Part[][], other: Part[][]) => Array.from({ length: Math.max(one.length, other.length) }, (_, at) => line([...(one[at] ?? [{ text: " ".repeat(left) }]), ...(other[at] ?? [])], size));
  const rows = columns[issue.tracker].map((row): Block => {
    const lines = beside(cell(row[0], left), cell(row[1], size - left));
    const fields: Stop[] = editedIn(row);
    const under = fields.includes(selected) ? opened(row[0] === selected ? valueColumn : left + valueColumn, lines.length) : [];
    return { fields, lines: [...lines, ...under], outcomes: beside(cellOutcomes(row[0], left), cellOutcomes(row[1], size - left)) };
  });

  const rule = line([{ text: " ".repeat(markerWidth) }, { text: "━".repeat(Math.max(0, size - markerWidth - 1)), color: "accent" }], size);
  const title = [...full("title", value("title", size - markerWidth - 1)), rule];
  return {
    title: { fields: ["title"], lines: selected === "title" ? [...title, ...opened(markerWidth, title.length)] : title, outcomes: fullOutcomes("title") },
    rows,
    body: { fields: ["body"], lines: full("body", [[{ text: textLabels.body, color: "accent", bold: true }, ...pending("body")]]), outcomes: fullOutcomes("body") },
  };
}
