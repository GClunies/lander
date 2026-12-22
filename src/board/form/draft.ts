import type { Database } from "bun:sqlite";
import type { TrackerName } from "../../core/config/user-file.ts";
import { type Draft, type DraftText, readDrafts } from "../../core/sync/draft.ts";
import { readIssueValues, readProjectValues, type StoredProject } from "../../core/sync/values.ts";
import { trackerWords } from "../../core/sync/write.ts";
import type { Act, Choice, Form, Paragraph, Step } from "./edit.ts";
import { outcomeMarks, type Part, plain } from "../lines.ts";
import type { Token } from "../theme/theme.ts";

/**
 * A text field of an Issue or a Project as Lander last read it: `stored` holds the stored text as its base and as its text, with the draft
 * of the field, the Tracker of the target, and the name of the target, for example `#14` or `the Project "Billing"`.
 */
export type TextField = { stored: DraftText; draft: Draft | undefined; tracker: TrackerName; name: string };

/** A text field with a draft. */
export type Drafted = TextField & { draft: Draft };

export type IssueTexts = { title: TextField; body: TextField };
export type ProjectTexts = { summary: TextField; body: TextField };

/** The title and the body of the Issue as Lander last read them, each with its draft. */
export function issueTexts(db: Database, id: number): IssueTexts {
  const target = { kind: "issue", id } as const;
  const { tracker, key, values } = readIssueValues(db, id);
  const drafts = readDrafts(db, target);
  const text = (field: "title" | "body"): TextField => ({ stored: { target, field, base: values[field], text: values[field] }, draft: drafts.find((draft) => draft.field === field), tracker, name: key });
  return { title: text("title"), body: text("body") };
}

/** The summary and the body of the Project as Lander last read them, each with its draft. */
export function projectTexts(db: Database, id: number): ProjectTexts {
  const target = { kind: "project", id } as const;
  const { tracker, title, values } = readProjectValues(db, id);
  const drafts = readDrafts(db, target);
  const text = (field: "summary" | "body"): TextField => ({ stored: { target, field, base: values[field], text: values[field] }, draft: drafts.find((draft) => draft.field === field), tracker, name: `the Project "${title}"` });
  return { summary: text("summary"), body: text("body") };
}

/** The fields of the texts that have a draft, in the order of the fields. */
export function draftsOf(texts: IssueTexts | ProjectTexts): Drafted[] {
  return Object.values(texts).filter((text): text is Drafted => text.draft !== undefined);
}

/**
 * The state of a draft: `not saved` with no write, `saving` while its write is pending, or `kept` with the reason of its skipped or failed
 * write, each in the color of the mark of its write, and whether the text of the field changed in the Tracker since the user started, which is when the
 * stored text is not the base.
 */
export function draftState({ draft, stored }: Drafted): { word: string; color: Token; reason: string | null; changed: boolean } {
  const changed = stored.text !== draft.base;
  if (draft.write === null) return { word: "not saved", color: "warn", reason: null, changed };
  // The settle of a write as done deletes its draft, so a write with no outcome is pending.
  if (draft.write.outcome === null) return { word: "saving", color: outcomeMarks.pending.color, reason: null, changed };
  return { word: "kept", color: outcomeMarks[draft.write.outcome].color, reason: draft.write.reason, changed };
}

/** The sentence that the text of the field changed in its Tracker since the user started. */
export function changedText({ stored, tracker }: TextField): string {
  return `The ${stored.field} changed in ${trackerWords[tracker]} since you started.`;
}

/**
 * What enter on a text field does, with the field as `read` gives it now. With no draft, the session starts from the stored text. With a
 * draft, the draft step says first whether the text changed in the Tracker, then its state, and offers to edit the text of the user, to
 * edit the text of the Tracker, or to discard the draft, which it does not offer while the save of the draft is pending, because telemetry
 * sends that write. Each session has the stored text as its base, so a save of the text of the user overwrites a change in the Tracker
 * knowingly. esc from a session reads the field again, so the step shows the draft that the session stored. A title changes in the text
 * field, and each other text in the editor.
 */
export function openText(title: string, read: () => TextField): Step | Act {
  const text = read();
  const { stored, draft, tracker, name } = text;
  const start = (from: string): Step | Act => {
    const session = { ...stored, text: from };
    if (session.field !== "title") return { kind: "editor", draft: session, name };
    return { kind: "text", title, text: from, done: "save", draft: session, ends: (typed) => ({ kind: "save", draft: { ...session, text: typed } }) };
  };
  if (draft === undefined) return start(stored.text);
  const where = trackerWords[tracker];
  const { word, color, reason, changed } = draftState({ ...text, draft });
  // The change comes first, so a short popup that cuts the text shows it next to `Edit my text`.
  const paragraphs: Paragraph[] = [
    ...(changed ? [{ text: `${changedText(text)} Edit my text saves over that change.`, color: "warn" as const }, { text: "" }] : []),
    { text: plain(`The ${stored.field} of ${name} has text that Lander did not save in ${where} yet.`) },
    { text: `State: ${word}.${reason === null ? "" : ` ${plain(reason)}`}`, color },
  ];
  const choices: Choice[] = [
    { label: "Edit my text", current: false, choose: () => start(draft.text) },
    { label: `Edit the text of ${where}`, current: false, choose: () => start(stored.text) },
    ...(word === "saving" ? [] : [{ label: "Discard my text", current: false, choose: () => ({ kind: "discard", draft }) as const }]),
  ];
  return { kind: "list", title, about: { paragraphs, top: 0 }, choices, index: 0, filter: undefined, again: () => openText(title, read) };
}

/** A text as the list of fields shows it, or `none`. */
function shown(text: string): Part {
  return text === "" ? { text: "none", color: "faint" } : { text: plain(text) };
}

/** The form of `e` on a Project: its summary and its body, with their values. `texts` reads them with their drafts when the user opens one. */
export function projectForm(project: StoredProject, texts: () => ProjectTexts): Form {
  const title = ` Edit the Project "${plain(project.title)}" `;
  const choices = (["summary", "body"] as const).map((field): Choice => ({ label: field.padEnd(7), value: shown(project.values[field]), current: false, choose: () => openText(`${title}› ${field} `, () => texts()[field]) }));
  return { step: { kind: "list", title, choices, index: 0, filter: undefined }, back: undefined, error: "" };
}
