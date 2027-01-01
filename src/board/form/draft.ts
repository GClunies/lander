import type { Database } from "bun:sqlite";
import type { TrackerName } from "../../core/config/user-file.ts";
import { type Draft, type DraftText, type DraftWrite, readDrafts } from "../../core/sync/draft.ts";
import { readIssueValues, readProjectValues, type StoredProject } from "../../core/sync/values.ts";
import { trackerWords } from "../../core/sync/change.ts";
import type { Act, Choice, Form, Step } from "./edit.ts";
import { outcomeMarks, type Part, plain } from "../lines.ts";
import type { Token } from "../theme/theme.ts";

/**
 * A text field of an Issue or a Project as Lander last read it: `label` names it in the detail pane, and `stored` holds the stored text as
 * its base and as its text, with the draft of the field, the Tracker of the target, and the name of the target, for example `#14` or
 * `the Project "Billing"`.
 */
export type TextField = { label: string; stored: DraftText; draft: Draft | undefined; tracker: TrackerName; name: string };

/** A text field with a draft. */
export type Drafted = TextField & { draft: Draft };

export type IssueTexts = { title: TextField; body: TextField };
export type ProjectTexts = { summary: TextField; body: TextField };

/** The label of each text of an Issue in its detail pane. */
export const textLabels = { title: "Title", body: "Description" } as const;

/** The title and the body of the Issue as Lander last read them, each with its draft. */
export function issueTexts(db: Database, id: number): IssueTexts {
  const target = { kind: "issue", id } as const;
  const { tracker, key, values } = readIssueValues(db, id);
  const drafts = readDrafts(db, target);
  const text = (field: "title" | "body"): TextField => ({ label: textLabels[field], stored: { target, field, base: values[field], text: values[field] }, draft: drafts.find((draft) => draft.field === field), tracker, name: key });
  return { title: text("title"), body: text("body") };
}

/** The summary and the body of the Project as Lander last read them, each with its draft. */
export function projectTexts(db: Database, id: number): ProjectTexts {
  const target = { kind: "project", id } as const;
  const { tracker, title, values } = readProjectValues(db, id);
  const drafts = readDrafts(db, target);
  const text = (field: "summary" | "body"): TextField => ({ label: field, stored: { target, field, base: values[field], text: values[field] }, draft: drafts.find((draft) => draft.field === field), tracker, name: `the Project "${title}"` });
  return { summary: text("summary"), body: text("body") };
}

/** The fields of the texts that have a draft, in the order of the fields. */
export function draftsOf(texts: IssueTexts | ProjectTexts): Drafted[] {
  return Object.values(texts).filter((text): text is Drafted => text.draft !== undefined);
}

/** The word of the state of a draft: `not saved` with no write, `saving` while its write is pending, or `kept` after its write was skipped or failed. */
function draftWord(write: DraftWrite["write"]): "not saved" | "saving" | "kept" {
  if (write === null) return "not saved";
  // The settle of a write as done deletes its draft, so a write with no outcome is pending.
  return write.outcome === null ? "saving" : "kept";
}

/**
 * The state of a draft: its word, in the color of the mark of its write, the reason of its skipped or failed write, and whether the text
 * of the field changed in the Tracker since the user started, which is when the stored text is not the base.
 */
export function draftState({ draft, stored }: Drafted): { word: string; color: Token; reason: string | null; changed: boolean } {
  const changed = stored.text !== draft.base;
  const { write } = draft;
  if (write === null) return { word: draftWord(write), color: "warn", reason: null, changed };
  return { word: draftWord(write), color: outcomeMarks[write.outcome ?? "pending"].color, reason: write.reason, changed };
}

/**
 * The color of the `draft` tag of each Issue and Project with a draft that waits for the user, by `issue:ID` or `project:ID`: `bad` when
 * a draft is kept, else `warn` when a draft is not saved. A target whose drafts all save has no tag.
 */
export function draftTags(drafts: DraftWrite[]): ReadonlyMap<string, Token> {
  const tags = new Map<string, Token>();
  for (const { target, write } of drafts) {
    const word = draftWord(write);
    const key = `${target.kind}:${target.id}`;
    if (word === "kept") tags.set(key, "bad");
    else if (word === "not saved" && !tags.has(key)) tags.set(key, "warn");
  }
  return tags;
}

/** The sentence that the text of the field changed in its Tracker since the user started. */
export function changedText({ stored, tracker }: TextField): string {
  return `The ${stored.field} changed in ${trackerWords[tracker]} since you started.`;
}

/**
 * What enter on a text field does: a title opens the text field, and each other text the editor. A field with a draft starts from the
 * draft, with the base of the draft, and else from the stored text, which is then its base.
 */
export function openText(title: string, { stored, draft, name, tracker }: TextField): Step | Extract<Act, { kind: "editor" }> {
  const session: DraftText = draft ?? stored;
  if (session.field !== "title") return { kind: "editor", draft: session, name, tracker };
  return { kind: "text", title, text: session.text, done: "save", draft: session, ends: (typed) => ({ kind: "save", draft: { ...session, text: typed } }) };
}

/** A text as the list of fields shows it, or `none`. */
function shown(text: string): Part {
  return text === "" ? { text: "none", color: "faint" } : { text: plain(text) };
}

/** The form of `e` on a Project: its summary and its body, with their values. `texts` reads them with their drafts when the user opens one. */
export function projectForm(project: StoredProject, texts: () => ProjectTexts): Form {
  const title = ` Edit the Project "${plain(project.title)}" `;
  const choices = (["summary", "body"] as const).map((field): Choice => ({ label: field.padEnd(7), value: shown(project.values[field]), current: false, choose: () => openText(`${title}› ${field} `, texts()[field]) }));
  return { step: { kind: "list", title, choices, index: 0, filter: undefined }, back: undefined, error: "" };
}
