import type { TrackerName } from "../../core/config/user-file.ts";
import type { Draft, DraftText } from "../../core/sync/draft.ts";
import type { Named, StoredIssue, TrackerOption } from "../../core/sync/values.ts";
import { type Change, type CreateTarget, editable, priorities } from "../../core/sync/write.ts";
import { type IssueTexts, openText } from "./draft.ts";
import { broken, type Hint, type Line, line, type Part, plain } from "../lines.ts";

type Field = keyof (typeof editable)["github"] | keyof (typeof editable)["linear"];

/**
 * What the board does at the end of a form: add the write of a change, save the draft of a title, edit a text of the target `name` in
 * `$EDITOR` from the text of the draft, discard a draft, ask `$EDITOR` for the body of a new Issue, or add the writes of a delete. An edit
 * carries the Issue as the form read it, and a draft the text that its session started from as its base, so the write keeps the value
 * that the user saw as its base, and a delete adds its writes with the links that the user saw.
 */
export type Act =
  | { kind: "edit"; issue: StoredIssue; change: Change }
  | { kind: "save"; draft: DraftText }
  | { kind: "editor"; draft: DraftText; name: string }
  | { kind: "discard"; draft: Draft }
  | { kind: "create"; target: CreateTarget; title: string; projects: Named[] }
  | { kind: "delete"; add: (now: number) => number[] };

/**
 * A line of a list of the form: its label, the value of a field, whether it is the current value, what enter on it does, and the word
 * of that for the keys of the form, for example "add" or "remove". A choice that gives `close` closes the form.
 */
export type Choice = { label: string; value?: Part; current: boolean; choose: () => Step | Act | { kind: "close" }; does?: string };

/** A paragraph of the text above the choices of a list, with an indent when it is one item of the paragraph before it. */
export type Paragraph = Part & { indent?: boolean };

/** The text above the choices of a list, and its first line that shows. */
type About = { paragraphs: Paragraph[]; top: number };

/**
 * One step of a form. A list with a filter is a list of values to pick, which the typed text filters, and the arrows move in it. A list
 * with no filter moves with `j` and `k`, or with the arrows when it has a text, which `j` and `k` scroll. `about` holds the text above the
 * choices, and `empty` says why a list has no values. A text step holds the text that the user types, `done` names what enter does,
 * `refuse` gives the reason that enter keeps the form open, or undefined, and `draft` the field and the base of the session of a draft,
 * whose text each change stores. `again` reads a list again from SQLite when `esc` goes back to it, because a later step can change what
 * it shows, and gives what enter on the choice that opened the list gives now.
 */
export type Step =
  | { kind: "list"; title: string; about?: About; choices: Choice[]; index: number; filter: string | undefined; empty?: string; again?: () => Step | Act }
  | { kind: "text"; title: string; text: string; done: string; ends: (text: string) => Act; refuse?: (text: string) => string | undefined; draft?: DraftText };

/** The popup of `e`, `n`, and `x`: the step that it shows, the form that `esc` goes back to, and the reason that the board refused the last write. */
export type Form = { step: Step; back: Form | undefined; error: string };

/** What a key does in a form: it gives the next form, closes the form, ends the form with an act, or scrolls the text of the list by `delta` lines. */
type Press = { kind: "form"; form: Form } | { kind: "close" } | { kind: "act"; act: Act } | { kind: "scroll"; delta: number };

/** A stored Issue that can block the Issue of the form: its ID in the Tracker, its key, and its title. */
export type Candidate = { id: string; key: string; title: string };

/** A GitHub repository or a Linear team of a Repo, with the Project of the new Issue: the selected Project, when the source offers it. */
export type Source = Omit<CreateTarget, "repo"> & { projects: Named[] };

const fieldWords: Record<Field, string> = {
  title: "title",
  body: "body",
  state: "state",
  status: "status",
  labels: "labels",
  projects: "Projects",
  blockers: "blocked by",
  assignees: "assignees",
  milestone: "milestone",
  priority: "priority",
  due_date: "due date",
};

const none: Part = { text: "none", color: "faint" };

function listText(names: string[]): Part {
  return names.length === 0 ? none : { text: plain(names.join(", ")) };
}

/** The current value of a field, as the list of fields shows it. */
function valuePart({ values }: StoredIssue, field: Field): Part {
  switch (field) {
    case "title":
    case "body":
    case "state":
      return values[field] === "" ? none : { text: plain(values[field]) };
    case "status":
      return listText(values.status.map(({ project, option }) => `${project === null ? "" : `${project.name}: `}${option?.name ?? "none"}`));
    case "labels":
      return listText(values.labels);
    case "projects":
    case "assignees":
      return listText(values[field].map(({ name }) => name));
    case "blockers":
      return listText(values.blockers.map(({ key }) => key));
    case "milestone":
      return values.milestone === null ? none : { text: plain(values.milestone.name) };
    case "priority":
      return values.priority === null ? none : { text: priorities[values.priority] ?? String(values.priority) };
    case "due_date":
      return values.due_date === null ? none : { text: values.due_date };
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

/** What enter on a field does: the title or the body with its draft, the text field of the due date, or a list of the values to pick. */
function fieldStep(issue: StoredIssue, options: TrackerOption[], blockers: () => Candidate[], texts: () => IssueTexts, field: Field): Step | Act {
  const { key, values } = issue;
  const title = ` Edit ${plain(key)} › ${fieldWords[field]} `;
  const edit = (change: Change): Act => ({ kind: "edit", issue, change });
  switch (field) {
    case "title":
    case "body":
      return openText(title, () => texts()[field]);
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
      const stored = blockers();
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
  }
}

/**
 * The form of `e` on an Issue: each field that the Tracker of the Issue takes, with its current value. `blockers` gives the Issues that
 * can block it, and `texts` its title and its body with their drafts when the user opens one.
 */
export function editForm(issue: StoredIssue, options: TrackerOption[], blockers: () => Candidate[], texts: () => IssueTexts): Form {
  const fields = Object.keys(editable[issue.tracker]) as Field[];
  const width = Math.max(...fields.map((field) => fieldWords[field].length));
  const choices = fields.map((field): Choice => ({ label: fieldWords[field].padEnd(width), value: valuePart(issue, field), current: false, choose: () => fieldStep(issue, options, blockers, texts, field) }));
  return { step: { kind: "list", title: ` Edit ${plain(issue.key)} `, choices, index: 0, filter: undefined }, back: undefined, error: "" };
}

const sourceWords: Record<TrackerName, string> = { github: "GitHub", linear: "Linear" };

/** The form of `n`: the source of the new Issue when the Repo has more than one, and then its title. The title names the Project of the new Issue. */
export function createForm(repo: string, sources: readonly Source[]): Form {
  const title = ` New Issue in ${plain(repo)} `;
  const named = ({ tracker, source, projects }: Source): Step => {
    const [project] = projects;
    return {
      kind: "text",
      title: `${sources.length === 1 ? title : `${title}› ${source} `}${project === undefined ? "" : `› Project "${plain(project.name)}" `}`,
      text: "",
      done: "write the body",
      ends: (text) => ({ kind: "create", target: { repo, tracker, source }, title: text, projects }),
      refuse: (text) => (text.trim() === "" ? "The title of an Issue cannot be empty." : undefined),
    };
  };
  const [only] = sources;
  if (sources.length === 1 && only !== undefined) return { step: named(only), back: undefined, error: "" };
  const choices = sources.map((source): Choice => ({ label: `${sourceWords[source.tracker]} ${source.source}`, current: false, choose: () => named(source) }));
  return { step: { kind: "list", title, choices, index: 0, filter: undefined }, back: undefined, error: "" };
}

/** The choices of a list that its filter shows: each choice whose label holds the filter in any case. */
function shownChoices(step: Extract<Step, { kind: "list" }>): Choice[] {
  const filter = (step.filter ?? "").toLowerCase();
  return step.choices.filter(({ label }) => label.toLowerCase().includes(filter));
}

const listMoves: Partial<Record<string, number>> = { j: 1, down: 1, k: -1, up: -1 };
const arrowMoves: Partial<Record<string, number>> = { down: 1, up: -1 };
const scrolls: Partial<Record<string, number>> = { j: 1, k: -1 };

/** Whether `j` and `k` scroll the text of the list: a list with a text and no filter, so the arrows move. */
function scrolled(step: Extract<Step, { kind: "list" }>): boolean {
  return step.about !== undefined && step.filter === undefined;
}

/**
 * The form that `esc` goes back to, with the list of a step that has `again` built again on the same choice. When enter on its field no
 * longer gives a list, for example the draft step of a draft that the session dropped, `esc` goes back past it.
 */
function backTo(form: Form | undefined): Form | undefined {
  if (form === undefined || form.step.kind !== "list" || form.step.again === undefined) return form;
  const step = form.step.again();
  if (step.kind !== "list") return backTo(form.back);
  return { ...form, step: { ...step, index: Math.min(form.step.index, step.choices.length - 1) } };
}

/** What the key with the name does in the form. `typed` gives the text after the key in a text input or a filter. */
export function pressForm(form: Form, name: string, typed: (text: string) => string): Press {
  const { step } = form;
  const next = (changed: Step): Press => ({ kind: "form", form: { ...form, step: changed, error: "" } });
  if (name === "escape") {
    const back = backTo(form.back);
    return back === undefined ? { kind: "close" } : { kind: "form", form: { ...back, error: "" } };
  }
  if (step.kind === "text") {
    if (name !== "return") return next({ ...step, text: typed(step.text) });
    const reason = step.refuse?.(step.text);
    return reason === undefined ? { kind: "act", act: step.ends(step.text) } : { kind: "form", form: { ...form, error: reason } };
  }
  const choices = shownChoices(step);
  if (name === "return") {
    const chosen = choices[step.index]?.choose();
    if (chosen === undefined) return next(step);
    if (chosen.kind === "close") return chosen;
    if (chosen.kind === "list" || chosen.kind === "text") return { kind: "form", form: { step: chosen, back: form, error: "" } };
    return { kind: "act", act: chosen };
  }
  const scroll = scrolled(step) ? scrolls[name] : undefined;
  if (scroll !== undefined) return { kind: "scroll", delta: scroll };
  const move = (step.filter === undefined && step.about === undefined ? listMoves : arrowMoves)[name];
  if (move !== undefined) return next({ ...step, index: Math.max(0, Math.min(choices.length - 1, step.index + move)) });
  if (step.filter === undefined) return next(step);
  const filter = typed(step.filter);
  return next({ ...step, filter, index: filter === step.filter ? step.index : 0 });
}

/** The title of the popup: the Issue or the Repo, and the field or the source that the user changes. */
export function formTitle(form: Form): string {
  return form.step.title;
}

/** The keys of the form, for the bottom line of the board. */
export function formKeys(form: Form): Hint[] {
  const { step } = form;
  const back: Hint = ["esc", form.back === undefined ? "close" : "back"];
  if (step.kind === "text") return [["enter", step.done], back];
  if (scrolled(step)) return [["↑ ↓", "move"], ["j k", "scroll"], ["enter", "choose"], back];
  if (step.filter === undefined) return [["j k", "move"], ["enter", "choose"], back];
  return [["↑ ↓", "move"], ["type", "filter"], ["enter", shownChoices(step)[step.index]?.does ?? "pick"], back];
}

/** The end of the text that fits in the width, after `…` when the start does not fit, so the cursor at the end of a long text shows. */
function tail(text: string, size: number): string {
  if (Bun.stringWidth(text) <= size) return text;
  let kept = "";
  for (const char of [...text].reverse()) {
    if (Bun.stringWidth(char + kept) > size - 1) break;
    kept = char + kept;
  }
  return `…${kept}`;
}

/** The width of the indent of an indented paragraph. */
const indent = 2;

type ListStep = Extract<Step, { kind: "list" }>;

/** The lines of the error of the form, under a blank line, or none. */
function errorLines(form: Form, size: number): Line[] {
  return form.error === "" ? [] : [line([], size), ...broken(form.error, size).map((text) => line([{ text, color: "bad" }], size))];
}

/** The line of the filter of a list, or none. */
function headLines(step: ListStep, size: number): Line[] {
  return step.filter === undefined ? [] : [line([{ text: `/${plain(step.filter)}▏`, color: "accent" }], size)];
}

/**
 * The page of a list in `room` lines: the text and the choices, `size` cells wide. When both fit, all of both show. Else the choices keep
 * the lines that they need up to half of the room, or more when the text needs less, a page of them shows with the selected choice on it,
 * and the text shows from its line `top`, with `top` at most `last`, so that each line of the text can show.
 */
function pageOf(step: ListStep, size: number, room: number): { text: Line[]; choices: Line[]; top: number; last: number } {
  const text = (step.about?.paragraphs ?? []).flatMap(({ indent: indented, ...part }) => {
    const pad: Part[] = indented ? [{ text: " ".repeat(indent) }] : [];
    return broken(part.text, size - (indented ? indent : 0)).map((shown) => line([...pad, { ...part, text: shown }], size));
  });
  const marker = (selected: boolean): Part => (selected ? { text: "› ", color: "accent", bold: true } : { text: "  " });
  const choices = shownChoices(step);
  const empty = step.choices.length === 0 ? (step.empty ?? "No values to pick. Telemetry reads them on each poll.") : "No value matches the filter.";
  const rows =
    choices.length === 0
      ? [line([{ text: `  ${empty}`, color: "muted" }], size)]
      : choices.map((choice, at) => {
          const current: Part = choice.current ? { text: "● ", color: "accent" } : { text: "  " };
          const value = choice.value === undefined ? [] : [{ text: "  " }, choice.value];
          return line([marker(at === step.index), ...(step.filter === undefined ? [] : [current]), { text: choice.label, bold: at === step.index }, ...value], size, at === step.index);
        });
  if (text.length === 0) {
    const top = Math.floor(step.index / room) * room;
    return { text: [], choices: rows.slice(top, top + room), top: 0, last: 0 };
  }
  if (text.length + 1 + rows.length <= room) return { text, choices: rows, top: 0, last: 0 };
  const kept = Math.min(rows.length, Math.max(room - 1 - text.length, Math.ceil(room / 2)));
  const shown = Math.max(0, room - 1 - kept);
  const last = text.length - shown;
  const top = Math.max(0, Math.min(step.about?.top ?? 0, last));
  const first = Math.floor(step.index / kept) * kept;
  return { text: text.slice(top, top + shown), choices: rows.slice(first, first + kept), top, last };
}

/** The room of the page of a list in a popup `height` lines high: the lines that its filter and its error leave. */
function roomOf(form: Form, step: ListStep, size: number, height: number): number {
  return Math.max(1, height - headLines(step, size).length - errorLines(form, size).length);
}

/**
 * The lines of the form, `size` cells wide and at most `height` lines high: the filter, then a page of the text above the choices and of
 * the choices of the step, with the selected choice on it, and the reason of a refused write.
 */
export function formLines(form: Form, size: number, height: number): Line[] {
  const { step } = form;
  const error = errorLines(form, size);
  if (step.kind === "text") return [line([{ text: tail(`${plain(step.text)}▏`, size) }], size), ...error];
  const page = pageOf(step, size, roomOf(form, step, size, height));
  return [...headLines(step, size), ...page.text, ...(page.text.length === 0 ? [] : [line([], size)]), ...page.choices, ...error];
}

/** The form with the text of its list scrolled by `delta` lines, within the lines that the text has past the room of a popup of the size. */
export function scrollForm(form: Form, delta: number, size: number, height: number): Form {
  const { step } = form;
  if (step.kind !== "list" || step.about === undefined) return form;
  const { top, last } = pageOf(step, size, roomOf(form, step, size, height));
  return { ...form, step: { ...step, about: { ...step.about, top: Math.max(0, Math.min(last, top + delta)) } } };
}
