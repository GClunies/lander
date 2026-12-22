import type { Database } from "bun:sqlite";
import { addDelete, deleteEffect, type DeleteSubject, hasLinks, type IssueChoice, linkLines, moveChoices, type ProjectChoice, type ProjectSubject, rewireLines } from "../../core/sync/delete.ts";
import type { Named } from "../../core/sync/values.ts";
import type { Choice, Form, Paragraph, Step } from "./edit.ts";
import { plain } from "../lines.ts";

/** Adds the writes of a delete, and gives their IDs, the delete last. */
type Add = (now: number) => number[];

/** The prompt of `x`: a question that `y` answers for a target with no link, or else the form of the three answers. */
type DeletePrompt = { kind: "question"; text: string; add: Add } | { kind: "form"; form: Form };

const rewire = "Re-wire, then delete";
const cancel: Choice = { label: "Cancel", current: false, choose: () => ({ kind: "close" }) };

/** A list with a text that `j` and `k` scroll, so each line of a long text can show above the answers. */
function textStep(title: string, paragraphs: Paragraph[], choices: Choice[]): Step {
  return { kind: "list", title, about: { paragraphs, top: 0 }, choices, index: 0, filter: undefined };
}

/** The paragraphs that say what the re-wire does: one indented line for each write, or a note when it has none. */
function rewireParagraphs(lines: string[]): Paragraph[] {
  return [{ text: `${rewire}:` }, ...(lines.length === 0 ? ["No other Issue needs a new link."] : lines).map((text): Paragraph => ({ text, color: "muted", indent: true }))];
}

/**
 * The last step of the re-wire of a Project, after the pick of the Project to move to: each write of that move, so the user sees each one
 * before the board adds it, then the re-wire or the cancel.
 */
function confirmStep(subject: ProjectSubject, title: string, moveTo: Named | null, add: (choice: ProjectChoice) => Add): Step {
  const place = moveTo === null ? "move out" : `move to ${plain(moveTo.name)}`;
  return textStep(`${title}› ${place} `, rewireParagraphs(rewireLines(subject, { moveTo })), [{ label: rewire, current: false, choose: () => ({ kind: "delete", add: add({ moveTo }) }) }, cancel]);
}

/** The pick of the Project that the members of the Project move to, or `none`, which moves them out of the Project. */
function moveStep(db: Database, subject: ProjectSubject, title: string, add: (choice: ProjectChoice) => Add): Step {
  const choice = (moveTo: Named | null): Choice => ({ label: moveTo?.name ?? "none", current: false, choose: () => confirmStep(subject, title, moveTo, add) });
  return {
    kind: "list",
    title: `${title}› move to `,
    about: { paragraphs: [{ text: "Each Issue of the Project moves to the Project that you pick, or out of the Project with none. The next step shows each write." }], top: 0 },
    choices: [{ ...choice(null), value: { text: "out of the Project", color: "muted" } }, ...moveChoices(db, subject).map(choice)],
    index: 0,
    filter: "",
  };
}

/**
 * The text of the form of a delete with links after the effect and the links: what the re-wire does. Then the first answer and the
 * second, which deletes and keeps each link for the user to clean up.
 */
function answers(db: Database, subject: DeleteSubject, title: string): { paragraphs: Paragraph[]; choices: [Choice, Choice] } {
  const keep = "Delete only (I clean up)";
  if (subject.kind === "issue") {
    const add = (choice: IssueChoice): Add => (now) => addDelete(db, subject, choice, now);
    return {
      paragraphs: rewireParagraphs(rewireLines(subject, "rewire")),
      choices: [
        { label: rewire, current: false, choose: () => ({ kind: "delete", add: add("rewire") }) },
        { label: keep, current: false, choose: () => ({ kind: "delete", add: add("keep") }) },
      ],
    };
  }
  const add = (choice: ProjectChoice): Add => (now) => addDelete(db, subject, choice, now);
  return {
    paragraphs: rewireParagraphs(["Each of its Issues moves to a Project that you pick, or out of the Project."]),
    choices: [
      { label: rewire, current: false, choose: () => moveStep(db, subject, title, add) },
      { label: keep, current: false, choose: () => ({ kind: "delete", add: add("keep") }) },
    ],
  };
}

/** The target of the prompt, for example `#12 Export` or `the Project "Billing"`. */
function targetOf(subject: DeleteSubject): string {
  return plain(subject.kind === "issue" ? `${subject.issue.key} ${subject.issue.values.title}` : `the Project "${subject.project.title}"`);
}

/**
 * The prompt of the delete of the subject, from SQLite only. With no link, it is a question with the effect of the delete in the Tracker
 * and each agent that runs. With a link, it is a form whose text names the effect, each link, and what the re-wire does, and that offers
 * to re-wire the links and then delete, to delete only, or to cancel. The re-wire of a Project first picks the Project that its members
 * move to, or none, and then shows each write of that move.
 */
export function deletePrompt(db: Database, subject: DeleteSubject): DeletePrompt {
  const target = targetOf(subject);
  const effect = deleteEffect(subject);
  const links = linkLines(subject);
  if (!hasLinks(subject)) {
    const add: Add = (now) => (subject.kind === "issue" ? addDelete(db, subject, "keep", now) : addDelete(db, subject, "keep", now));
    return { kind: "question", text: [`Delete ${target}?`, effect, ...links.map((text) => `${text}.`)].join(" "), add };
  }
  // The border of the popup drops a title that does not fit, so the title names an Issue by its key, and the text gives its title.
  const title = subject.kind === "issue" ? ` Delete ${subject.issue.key}? ` : ` Delete ${target}? `;
  const { paragraphs, choices } = answers(db, subject, title);
  const named: Paragraph[] = subject.kind === "issue" ? [{ text: target }, { text: "" }] : [];
  const about: Paragraph[] = [...named, { text: effect, color: "warn" }, { text: "" }, ...links.map((text) => ({ text })), { text: "" }, ...paragraphs];
  return { kind: "form", form: { step: textStep(title, about, [...choices, cancel]), back: undefined, error: "" } };
}
