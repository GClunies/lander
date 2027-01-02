import type { Database } from "bun:sqlite";
import type { Config } from "../../core/config/load.ts";
import type { TrackerName } from "../../core/config/user-file.ts";
import type { DraftText } from "../../core/sync/draft.ts";
import type { Named, StoredIssue } from "../../core/sync/values.ts";
import type { Change } from "../../core/sync/change.ts";
import type { CreateTarget } from "../../core/sync/write.ts";
import { broken, capital, fit, type Hint, type Line, line, type Part, plain, popupMarker } from "../lines.ts";
import { buttonParts } from "./action.ts";

/** The rows that an action added, grouped by the table that telemetry reads, and the follow-up to start an agent on after a create. */
export type ActionResult = { kind: "writes"; ids: number[]; start?: { writeId: number; followUpId: number } } | { kind: "reruns"; ids: number[] };

/**
 * What the board does at the end of a form: add the write of a change, save the draft of a title, open the editor on a text of the target
 * `name` in its Tracker from the text of its draft, open the editor for the body of a new Issue, or add the writes of a delete. An edit carries the Issue
 * as the form read it, and a draft its base, so the write keeps the value that the user saw as its base, and a delete adds its writes with
 * the links that the user saw. An action of an item gives the IDs of the writes or re-runs that it added, or none.
 */
export type Act =
  | { kind: "edit"; issue: StoredIssue; change: Change }
  | { kind: "save"; draft: DraftText }
  | { kind: "editor"; draft: DraftText; name: string; tracker: TrackerName }
  | { kind: "create"; target: CreateTarget; title: string; projects: Named[] }
  | { kind: "delete"; add: (now: number) => number[] }
  | { kind: "action"; run: (db: Database, repos: Config["repos"], now: number) => ActionResult };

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
 * whose text each change stores. A text step with `confirms` asks the user before an action: it shows the label of the text, what Lander
 * does after a yes, and a button for the yes and one for the no. A confirm step asks the same question without a text input.
 */
export type Step =
  | { kind: "confirm"; title: string; says: string; done: string; ends: () => Act }
  | { kind: "list"; title: string; about?: About; choices: Choice[]; index: number; filter: string | undefined; empty?: string }
  | { kind: "text"; title: string; text: string; done: string; ends: (text: string) => Act; refuse?: (text: string) => string | undefined; draft?: DraftText; confirms?: Confirms };

/** The label of the text of a confirm, and the sentence that says what Lander does. */
type Confirms = { label: string; says: string };

/**
 * The open field of an Issue, or the popup of `e` on a Project, of `n`, of `x`, and of an action of an item: the step that it shows, the form that `esc` goes back
 * to, and the reason that the board refused the last write.
 */
export type Form = { step: Step; back: Form | undefined; error: string };

/** What a key does in a form: it gives the next form, closes the form, ends the form with an act, or scrolls the text of the list by `delta` lines. */
type Press = { kind: "form"; form: Form } | { kind: "close" } | { kind: "act"; act: Act } | { kind: "scroll"; delta: number };

/** A stored Issue that can block the Issue of the form: its ID in the Tracker, its key, and its title. */
export type Candidate = { id: string; key: string; title: string };

/** A GitHub repository or a Linear team of a Repo, with the Project of the new Issue: the selected Project, when the source offers it. */
export type Source = Omit<CreateTarget, "repo"> & { projects: Named[] };

const sourceWords: Record<TrackerName, string> = { github: "GitHub", linear: "Linear" };

/** The title of the popup of a new Issue in the Repo. */
export function newIssueTitle(repo: string): string {
  return ` New Issue in ${plain(repo)} `;
}

/** The reason that the text cannot be the title of an Issue, or undefined. */
export function emptyTitle(text: string): string | undefined {
  return text.trim() === "" ? "The title of an Issue cannot be empty." : undefined;
}

/** The form of `n`: the source of the new Issue when the Repo has more than one, and then its title. The title names the Project of the new Issue. */
export function createForm(repo: string, sources: readonly Source[]): Form {
  const title = newIssueTitle(repo);
  const named = ({ tracker, source, projects }: Source): Step => {
    const [project] = projects;
    return {
      kind: "text",
      title: `${sources.length === 1 ? title : `${title}› ${source} `}${project === undefined ? "" : `› Project "${plain(project.name)}" `}`,
      text: "",
      done: "write the body",
      ends: (text) => ({ kind: "create", target: { repo, tracker, source }, title: text, projects }),
      refuse: emptyTitle,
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

/** What the key with the name does in the form. `typed` gives the text after the key in a text input or a filter. */
export function pressForm(form: Form, name: string, typed: (text: string) => string): Press {
  const { step } = form;
  const next = (changed: Step): Press => ({ kind: "form", form: { ...form, step: changed, error: "" } });
  if (name === "escape") {
    return form.back === undefined ? { kind: "close" } : { kind: "form", form: { ...form.back, error: "" } };
  }
  if (step.kind === "confirm") return name === "return" ? { kind: "act", act: step.ends() } : next(step);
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
    if (chosen.kind === "list" || chosen.kind === "text" || chosen.kind === "confirm") return { kind: "form", form: { step: chosen, back: form, error: "" } };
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

/** What `esc` does in the form. */
function backWord({ step, back }: Form): string {
  if (back !== undefined) return "back";
  return step.kind === "confirm" || (step.kind === "text" && step.confirms !== undefined) ? "cancel" : "close";
}

/** The keys of the form, for the bottom line of the board. */
export function formKeys(form: Form): Hint[] {
  const { step } = form;
  const back: Hint = ["esc", backWord(form)];
  if (step.kind !== "list") return [["enter", step.done], back];
  if (scrolled(step)) return [["↑ ↓", "move"], ["j k", "scroll"], ["enter", "choose"], back];
  if (step.filter === undefined) return [["j k", "move"], ["enter", "choose"], back];
  return [["↑ ↓", "move"], ["type", "filter"], ["enter", shownChoices(step)[step.index]?.does ?? "pick"], back];
}

/** The end of the text that fits in the width, after `…` when the start does not fit, so the cursor at the end of a long text shows. */
export function tail(text: string, size: number): string {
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
 * and the text shows from its line `top`, with `top` at most `last`, so that each line of the text can show. A list with no text whose
 * choices do not fit ends its page with a line that counts them, for example `6-10 of 16`. The reason that a list has no choice wraps.
 */
function pageOf(step: ListStep, size: number, room: number): { text: Line[]; choices: Line[]; top: number; last: number } {
  const text = (step.about?.paragraphs ?? []).flatMap(({ indent: indented, ...part }) => {
    const pad: Part[] = indented ? [{ text: " ".repeat(indent) }] : [];
    return broken(part.text, size - (indented ? indent : 0)).map((shown) => line([...pad, { ...part, text: shown }], size));
  });
  const choices = shownChoices(step);
  const width = (parts: Part[]) => parts.reduce((sum, { text }) => sum + Bun.stringWidth(text), 0);
  const empty = step.choices.length === 0 ? (step.empty ?? "No values to pick. Telemetry reads them on each poll.") : "No value matches the filter.";
  const rows =
    choices.length === 0
      ? broken(empty, size - 2).map((text) => line([{ text: `  ${text}`, color: "muted" }], size))
      : choices.map((choice, at) => {
          const current: Part = choice.current ? { text: "● ", color: "accent" } : { text: "  " };
          const lead = [popupMarker(at === step.index), ...(step.filter === undefined ? [] : [current])];
          const value = choice.value === undefined ? [] : [{ text: "  " }, choice.value];
          // A long label gives way to the value, for example the mark `leaves the board` of a team, down to half of the line.
          const labelRoom = Math.max(size - width(lead) - width(value), Math.floor(size / 2) - width(lead));
          const label = Bun.stringWidth(choice.label) > labelRoom ? fit(choice.label, labelRoom) : choice.label;
          return line([...lead, { text: label, bold: at === step.index }, ...value], size, at === step.index);
        });
  if (text.length === 0) {
    if (rows.length <= room) return { text: [], choices: rows, top: 0, last: 0 };
    // The last line of a page counts the choices, when the room has a line for it beside one choice.
    const page = room > 1 && choices.length > 0 ? room - 1 : room;
    const first = Math.floor(step.index / page) * page;
    const shown = rows.slice(first, first + page);
    const count = page === room ? [] : [line([{ text: `  ${first + 1}-${first + shown.length} of ${rows.length}`, color: "faint" }], size)];
    return { text: [], choices: [...shown, ...count], top: 0, last: 0 };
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

function confirmButtons(form: Form, done: string, size: number): Line {
  return line([...buttonParts("enter", capital(done), { key: "return" }), { text: "  " }, ...buttonParts("esc", capital(backWord(form)), { key: "escape" })], size);
}

/** The lines of a text step: the end of the text with the cursor, and in a confirm the label over it, and what Lander does and the buttons under it. */
function textLines(form: Form, { text, confirms, done }: Extract<Step, { kind: "text" }>, size: number): Line[] {
  const input = line([{ text: tail(`${plain(text)}▏`, size) }], size);
  if (confirms === undefined) return [input];
  return [line([{ text: confirms.label, color: "muted" }], size), input, ...broken(confirms.says, size).map((says) => line([{ text: says }], size)), confirmButtons(form, done, size)];
}

/**
 * The lines of the form, `size` cells wide and at most `height` lines high: the filter, then a page of the text above the choices and of
 * the choices of the step, with the selected choice on it, and the reason of a refused write.
 */
export function formLines(form: Form, size: number, height: number): Line[] {
  const { step } = form;
  const error = errorLines(form, size);
  if (step.kind === "confirm") return [...broken(step.says, size).map((text) => line([{ text }], size)), line([], size), confirmButtons(form, step.done, size), ...error];
  if (step.kind === "text") return [...textLines(form, step, size), ...error];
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
