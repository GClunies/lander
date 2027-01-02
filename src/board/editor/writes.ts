import type { Database } from "bun:sqlite";
import { type Accessor, createMemo } from "solid-js";
import type { Config } from "../../core/config/load.ts";
import { trackerWords } from "../../core/sync/change.ts";
import { discardDraft, saveDraft, storeDraft } from "../../core/sync/draft.ts";
import { addCreate, unsetFields } from "../../core/sync/write.ts";
import { type Drafted, draftsOf, draftState, issueTexts, projectTexts } from "../form/draft.ts";
import { type Answer, answerOf, type EditorAct, type Key, type Mode, type Notice, type Pane } from "../keys.ts";
import { capital } from "../lines.ts";

/** The editor pane of the board. */
type EditorPane = Extract<Mode, { kind: "editor" }>;

type EditorContext = {
  db: Database;
  config: Accessor<Config>;
  mode: Accessor<Mode>;
  setMode: (mode: Mode) => void;
  notify: (notice: Notice) => void;
  reload: () => void;
  made: (ids: number[]) => void;
  attempt: <T>(add: () => T) => T | string;
};

/** What the editor of the act edits, for example `Body of #14`, `Summary of the Project "Billing"`, or `Body of the new Issue "Refunds"`, and its text. */
function editing(done: EditorAct) {
  return done.kind === "editor" ? { title: `${capital(done.draft.field)} of ${done.name}`, start: done.draft.text } : { title: `Body of the new Issue "${done.title}"`, start: "" };
}

/**
 * The editor pane and the draft keys `r` and `v` of the detail pane: stores each change as a draft, saves or asks on `ctrl+s` and `esc`,
 * and resends or discards a kept draft.
 */
export function boardEditor(context: EditorContext) {
  const { db, attempt, made } = context;

  /**
   * Stores each change of the text of a draft, so a board that closes, also with ctrl+c or a close of its tab, loses no text. A change
   * back to the base drops the draft. It reads no work again, which takes long on a large board.
   */
  const changed = (done: EditorAct, text: string) => {
    if (done.kind === "editor") storeDraft(db, { ...done.draft, text }, Date.now());
  };

  /** Leaves the editor for the pane under it, which reads its drafts again. */
  const leave = (pane: EditorPane) => {
    context.setMode(pane.under);
    context.reload();
  };

  /**
   * ctrl+s: saves the draft with its base, or adds the create of the new Issue with the body, which can stay empty, and leaves the editor.
   * A text that is its base adds no write. A write that `src/core` refuses keeps the editor with the reason in the notice.
   */
  const save = (pane: EditorPane, text: string) => {
    const done = pane.act;
    if (done.kind === "editor" && text === done.draft.base) {
      leave(pane);
      return context.notify({ text: `The ${done.draft.field} of ${done.name} did not change, so Lander wrote nothing.`, color: "muted" });
    }
    const add = () =>
      done.kind === "editor"
        ? saveDraft(db, { ...done.draft, text }, Date.now())
        : addCreate(db, context.config().repos, done.target, { ...unsetFields, title: done.title, body: text, projects: done.projects }, Date.now());
    const ids = attempt(() => [add()]);
    if (typeof ids === "string") return context.notify({ text: ids, color: "bad" });
    context.setMode(pane.under);
    made(ids);
  };

  /**
   * esc: leaves at once when the text is the text that the editor opened with, or its base, which has no draft, and else asks, over the
   * editor: save as ctrl+s does, keep the draft, discard the draft, or go on. The body of a new Issue keeps no draft, so it always asks, to
   * create the Issue, to discard it, or to go on. Each answer reads the text that the editor shows when it acts, and keep stores that
   * text itself, because the change of a key in the same read of the terminal comes after the answer, when the editor has closed.
   */
  const escape = (pane: EditorPane, text: () => string) => {
    const done = pane.act;
    const shown = text();
    if (done.kind === "editor" && (shown === done.draft.text || shown === done.draft.base)) return leave(pane);
    const editor = { ...pane, question: undefined };
    const back: Answer = { key: "escape", label: "keep editing", does: () => context.setMode(editor) };
    const saveNow = () => {
      context.setMode(editor);
      save(editor, text());
    };
    const saved: Answer = { key: "s", label: done.kind === "editor" ? `save to ${trackerWords[done.tracker]}` : "create the Issue", does: saveNow };
    if (done.kind === "create") return context.setMode({ ...pane, question: { text: "The new Issue is not created.", answers: [saved, { key: "x", label: "discard", does: () => leave(pane) }, back] } });
    const keep = () => {
      changed(done, text());
      leave(pane);
    };
    const discard = () => {
      discardDraft(db, done.draft.target, done.draft.field);
      leave(pane);
    };
    const answers = [saved, { key: "d", label: "keep as a draft", does: keep }, { key: "x", label: "discard", does: discard }, back];
    context.setMode({ ...pane, question: { text: "Your changes are not saved.", answers } });
  };

  /** The editor of the editor pane: its title, its text, and what it does with each change, ctrl+s, and esc. */
  const editor = (pane: EditorPane) => ({ ...editing(pane.act), changed: (text: string) => changed(pane.act, text), save: (text: string) => save(pane, text), leave: (text: () => string) => escape(pane, text) });

  /**
   * The editor pane of the mode, or undefined. The question of the editor changes the mode and keeps its act, so this gives the same pane
   * until the act changes, and the editor stays with its text and its cursor.
   */
  const shown = createMemo<EditorPane | undefined>((last) => {
    const pane = context.mode();
    if (pane.kind !== "editor") return undefined;
    return last?.act === pane.act ? last : pane;
  });

  /** A key in the editor pane. The editor reads each key itself, and while it asks, only the key of an answer acts. */
  const pressEditor = (pane: EditorPane, key: Key) => {
    if (pane.question === undefined) return;
    key.preventDefault();
    answerOf(pane.question.answers, key)?.does();
  };

  /**
   * Gives the draft of the Issue or the Project of the detail pane to `then`, after a question of which text when it has more than one.
   * While the save of the draft is pending, telemetry sends it, so `then` does not run and a notice says so.
   */
  const withDraft = (verb: string, then: (text: Drafted, under: Pane) => void) => {
    const under = context.mode();
    if (under.kind !== "detail" || under.target.kind === "texts") return;
    const drafts = draftsOf(under.target.kind === "issue" ? issueTexts(db, under.target.id) : projectTexts(db, under.target.id));
    const chosen = (text: Drafted) => {
      if (draftState(text).word !== "saving") return then(text, under);
      context.notify({ text: `The save of the ${text.stored.field} of ${text.name} is pending. Telemetry sends it.`, color: "muted" });
    };
    const [only] = drafts;
    if (only === undefined) return context.notify({ text: "The detail pane has no draft.", color: "muted" });
    if (drafts.length === 1) return chosen(only);
    const answers = drafts.map((text): Answer => ({ key: text.stored.field.charAt(0), label: text.stored.field, does: () => chosen(text) }));
    context.setMode({ kind: "question", under, text: `${verb} which text?`, answers, other: "cancel" });
  };

  /**
   * `r` in the detail pane: saves the draft again, with no editor. When the text of the field changed in its Tracker since the base of the
   * draft, it asks first, and a yes moves the base to the text of the Tracker, so the save overwrites that change knowingly.
   */
  const resend = () =>
    withDraft("Resend", ({ draft, stored, tracker }, under) => {
      const send = (base: string) => {
        const ids = attempt(() => [saveDraft(db, { ...draft, base }, Date.now())]);
        if (typeof ids === "string") context.notify({ text: ids, color: "bad" });
        else made(ids);
      };
      if (stored.text === draft.base) return send(draft.base);
      const text = `${trackerWords[tracker]} changed the ${draft.field} since you started. Overwrite it with your text?`;
      context.setMode({ kind: "question", under, text, answers: [{ key: "y", label: "yes", does: () => send(stored.text) }], other: "no" });
    });

  /** `v` in the detail pane: discards the draft after a yes, so the field keeps the text of its Tracker. */
  const revert = () =>
    withDraft("Revert", ({ draft, name }, under) => {
      const discard = () => {
        discardDraft(db, draft.target, draft.field);
        context.notify({ text: `Lander discarded your text of the ${draft.field} of ${name}.`, color: "muted" });
        context.reload();
      };
      context.setMode({ kind: "question", under, text: "Discard your text?", answers: [{ key: "y", label: "yes", does: discard }], other: "no" });
    });

  return { shown, editor, pressEditor, resend, revert };
}
