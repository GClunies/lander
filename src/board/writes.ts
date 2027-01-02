import type { Database } from "bun:sqlite";
import { type Accessor, createEffect, createMemo, createSignal, on } from "solid-js";
import type { Config } from "../core/config/load.ts";
import { readDeleteSubject } from "../core/sync/delete.ts";
import { discardDraft, saveDraft, storeDraft } from "../core/sync/draft.ts";
import { type Named, readIssueValues, readOptions, readProjectValues, readTeams, type StoredIssue, type Target } from "../core/sync/values.ts";
import { trackerWords } from "../core/sync/change.ts";
import { addCreate, addEdit, moveNote, readWrites, unsetFields, type Write, writeText } from "../core/sync/write.ts";
import type { Work } from "../core/work.ts";
import type { TelemetryState } from "../telemetry/process/background.ts";
import { deletePrompt } from "./form/delete.ts";
import { type ActionItem, actionsForm, type Button, confirmForm } from "./form/action.ts";
import { type Drafted, draftsOf, draftState, issueTexts, projectForm, projectTexts } from "./form/draft.ts";
import { type Act, type ActionResult, type Candidate, createForm, type Form, type Source, pressForm, scrollForm } from "./form/edit.ts";
import { fieldsOf, fieldStep, type Stop } from "./form/fields.ts";
import { type FollowUpLive, paneItems } from "./form/follow-up.ts";
import { type Answer, answerOf, type EditorAct, type IssuePane, type Key, type Mode, type Notice, type Pane, paneOf } from "./keys.ts";
import { capital } from "./lines.ts";
import type { Item } from "./tree.ts";

/** A start pauses at a question, resumes on yes, and can fail even after the tab opens. */
export type StartHooks = { onFail: (error: Error) => void; onStart: () => void; onEnd: () => void };

/** What the keys `e`, `enter` and `tab` on a field, `n`, `x`, `r`, and `v` need from the board: with the state of telemetry, and the room inside the popup for a scroll of its text. */
type Context = {
  db: Database;
  config: Accessor<Config>;
  work: Accessor<Work>;
  selected: () => Item | undefined;
  mode: Accessor<Mode>;
  setMode: (mode: Mode) => void;
  notify: (notice: Notice) => void;
  reload: () => void;
  telemetry: Accessor<TelemetryState>;
  room: () => { width: number; height: number };
  startIssue: (issueId: number, hooks: StartHooks) => void;
};

type Settled = Write & { outcome: "skipped" | "failed"; reason: string };

/**
 * Why the board adds no delete while telemetry of another build runs, also while it stops: that build may not know a delete, and it may
 * send the rows of a delete wrong. Undefined while no other build runs.
 */
function otherBuild(state: TelemetryState): string | undefined {
  const why = "Telemetry of another build runs, and it may send a delete wrong, so Lander added no write.";
  if (state.kind === "other-build") return `${why} To restart telemetry, run: lander telemetry stop`;
  return state.kind === "restarting" ? `${why} Press x again when the header shows telemetry live.` : undefined;
}

/** Gives the write IDs or action result, or the reason that `src/core` refused the writes. */
function attempt<T extends ActionResult>(add: () => T): T | string {
  try {
    return add();
  } catch (error) {
    if (error instanceof Error) return error.message;
    throw error;
  }
}

/** The editor pane of the board. */
type EditorPane = Extract<Mode, { kind: "editor" }>;
/** A form over the pane: a popup, or the open field of an Issue in its detail pane. */
type FormPane = Extract<Mode, { kind: "form" | "field" }>;

/**
 * The keys `e`, `n`, `x`, `r`, and `v` of the board, `tab` and `enter` on the fields and the items of an Issue, and `a` on an item: the
 * selected field or item of the detail pane of an Issue, its edit or its actions, also with a click, the form of an edit of a Project, the form of a new Issue in the Repo of the selected line, the editor of a
 * text and of the body of a new Issue, the prompt of the delete of the Issue or Project of the line or of the detail pane, the keys and
 * the scroll of the form, the resend and the revert of a draft of the detail pane, and the notice of each write of this board that
 * telemetry settles as skipped or failed.
 */
export function boardWrites(context: Context) {
  const { db } = context;
  /**
   * The write as a notice names it, for example `add label "bug" on #14`, `new Issue "Refunds" in acme/data`, `delete #12`, or
   * `delete the Project "Billing"`.
   */
  const described = (write: Write) => {
    if ("project" in write) return write.kind === "delete" ? writeText(write) : `${writeText(write)} on the Project "${write.project.title}"`;
    // The row of the Issue, because a closed Issue, such as one that `x` deletes from its detail pane, has no line on the board.
    if (write.issue_id === null) return writeText(write);
    const { key } = readIssueValues(db, write.issue_id);
    return write.kind === "delete" ? `${writeText(write)} ${key}` : `${writeText(write)} on ${key}`;
  };
  // The writes of this board that telemetry has not settled.
  const [mine, setMine] = createSignal<ReadonlySet<number>>(new Set());
  // Only the board that added the create can start its agent.
  const [pendingStarts, setPendingStarts] = createSignal<ReadonlyMap<number, number>>(new Map());
  const [startingFollowUps, setStartingFollowUps] = createSignal<ReadonlySet<number>>(new Set());
  const [followUpFailures, setFollowUpFailures] = createSignal<ReadonlyMap<number, string>>(new Map());
  const followUpLive = createMemo<FollowUpLive>(() => ({ waiting: new Set(pendingStarts().values()), starting: startingFollowUps(), failures: followUpFailures() }));
  const start = (followUpId: number, issueId: number) => {
    const onStart = () => setStartingFollowUps(new Set([...startingFollowUps(), followUpId]));
    onStart();
    context.startIssue(issueId, {
      onStart,
      onEnd: () => setStartingFollowUps(new Set([...startingFollowUps()].filter((id) => id !== followUpId))),
      onFail: (error) => {
        setFollowUpFailures(new Map(followUpFailures()).set(followUpId, error.message));
        context.notify({ text: error.message, color: "bad" });
        context.reload();
      },
    });
  };
  /**
   * The notice of the writes that the board added: the last one, after `rewire` writes that re-wire its links. A move to a team that no
   * Repo names says that the Issue leaves the board.
   */
  const pendingText = (write: Write, rewire: number) => {
    const after = rewire === 0 ? "" : `, after ${rewire} ${rewire === 1 ? "write that re-wires" : "writes that re-wire"} its links`;
    const note = moveNote(db, context.config().repos, write);
    return [`Pending: ${described(write)}${after}.`, ...(note === undefined ? [] : [note]), `Telemetry sends ${rewire === 0 ? "it" : "them"}.`].join(" ");
  };
  /** Tracks the writes that the board added. More than one write is a delete, last, after the writes that re-wire its links. */
  const made = (ids: number[]) => {
    setMine(new Set([...mine(), ...ids]));
    const write = readWrites(db, { ids }).at(-1);
    if (write !== undefined) context.notify({ text: pendingText(write, ids.length - 1) });
    // The watch of the database sees only the commits of other connections.
    context.reload();
  };
  createEffect(
    on(
      context.work,
      () => {
        const ids = [...mine()];
        const settled = ids.length === 0 ? [] : readWrites(db, { ids }).filter((write) => write.outcome !== null);
        if (settled.length === 0) return;
        setMine(new Set(ids.filter((id) => !settled.some((write) => write.id === id))));
        const waiting = new Map(pendingStarts());
        for (const write of settled) {
          const followUpId = waiting.get(write.id);
          if (followUpId === undefined) continue;
          waiting.delete(write.id);
          if (write.outcome === "done" && write.issue_id !== null) start(followUpId, write.issue_id);
        }
        if (waiting.size !== pendingStarts().size) setPendingStarts(waiting);
        const shown = settled.findLast((write): write is Settled => write.outcome === "skipped" || write.outcome === "failed");
        if (shown !== undefined) context.notify({ text: `${shown.outcome === "skipped" ? "Skipped" : "Failed"}: ${described(shown)}. ${shown.reason}`, color: shown.outcome === "skipped" ? "warn" : "bad" });
      },
      { defer: true },
    ),
  );

  /** The stored Issues that can block the Issue: each Issue of the board of the same source, by key. A source belongs to one Repo. */
  const candidates = (issue: StoredIssue): Candidate[] =>
    context
      .work()
      .issues.filter(({ id, repo_id }) => id !== issue.id && repo_id === issue.repo_id)
      .map(({ id }) => readIssueValues(db, id))
      .filter((other) => other.tracker === issue.tracker && other.source.toLowerCase() === issue.source.toLowerCase())
      .map((other) => ({ id: other.source_id, key: other.key, title: other.values.title }))
      .toSorted((a, b) => a.key.localeCompare(b.key, "en", { numeric: true }));

  /**
   * What `e` and `x` act on over the pane: the Issue or the Project of the detail pane, and nothing over the texts of an agent, or in the
   * list the selected Issue, or the Project of the selected Project line when the line has one.
   */
  const targetOf = (pane: Pane): Target | undefined => {
    if (pane.kind === "detail") return pane.target.kind === "texts" ? undefined : { kind: pane.target.kind, id: pane.target.id };
    const item = context.selected();
    if (item?.kind === "issue") return { kind: "issue", id: item.issue.id };
    return item?.kind === "project" && item.projectId !== null ? { kind: "project", id: item.projectId } : undefined;
  };

  /** The detail pane of an Issue that the mode shows with no form, question, or help over it. */
  const issuePane = (): IssuePane | undefined => {
    const pane = context.mode();
    if (pane.kind !== "detail" || pane.target.kind !== "issue") return undefined;
    const { target } = pane;
    return { ...pane, target };
  };

  /** `tab` and `shift+tab` in the detail pane of an Issue: selects the field, the heading of the Lifecycle, or the item `delta` places down, from the last to the first and back. The heading and the items are above the body, the last field. */
  const moveField = (delta: number) => {
    const pane = issuePane();
    if (pane === undefined) return;
    const { id } = pane.target;
    const fields = fieldsOf(readIssueValues(db, id).tracker);
    const stops: Stop[] = [...fields.slice(0, -1), "lifecycle", ...paneItems(db, context.config(), id).map((item) => item.id), ...fields.slice(-1)];
    const field = stops.at((stops.indexOf(pane.target.field) + delta) % stops.length);
    if (field !== undefined) context.setMode({ ...pane, target: { ...pane.target, field } });
  };

  /** The selected item of the detail pane of an Issue, while it offers actions. */
  const item = (): ActionItem | undefined => {
    const pane = issuePane();
    return pane === undefined ? undefined : paneItems(db, context.config(), pane.target.id).find(({ id }) => id === pane.target.field)?.actions;
  };

  /** Opens a form of the selected item over the detail pane. Gives false when no item that offers actions is selected. */
  const openItem = (formOf: (item: ActionItem) => Form): boolean => {
    const under = issuePane();
    const chosen = item();
    if (under === undefined || chosen === undefined) return false;
    context.setMode({ kind: "form", under, form: formOf(chosen) });
    return true;
  };

  // The IDs of the Issues whose Lifecycle is open, for this run.
  const [unfolded, setUnfolded] = createSignal<ReadonlySet<number>>(new Set());

  /** `enter` in the detail pane of an Issue: opens or closes the Lifecycle on its heading, or opens the confirm of the proposed action of the selected item, or the selected field. */
  const enter = () => {
    const target = issuePane()?.target;
    if (target?.field === "lifecycle") return void setUnfolded(unfolded().symmetricDifference(new Set([target.id])));
    if (!openItem(confirmForm)) openField();
  };

  /** `a` in the detail pane of an Issue: opens the list of each action of the selected item. */
  const openActions = () => void openItem(actionsForm);

  /** Opens the text field or the list of the selected field in its row, or the editor on the body. An item and the heading of the Lifecycle are no fields, so they open nothing. */
  const openField = () => {
    const pane = issuePane();
    if (pane === undefined) return;
    const issue = readIssueValues(db, pane.target.id);
    const field = fieldsOf(issue.tracker).find((other) => other === pane.target.field);
    if (field === undefined) return;
    const step = fieldStep(issue, field, {
      options: readOptions(db, issue.tracker, issue.source),
      teams: () => readTeams(db, context.config().repos),
      blockers: () => candidates(issue),
      texts: () => issueTexts(db, issue.id),
    });
    if (step.kind === "editor") return context.setMode({ kind: "editor", under: pane, act: step, question: undefined });
    context.setMode({ kind: "field", under: pane, form: { step, back: undefined, error: "" } });
  };

  /**
   * `e`: opens the selected field of the Issue of the detail pane, the detail pane of the selected Issue with its first field selected, or
   * the form of the summary and the body of the Project.
   */
  const edit = () => {
    const under = context.mode();
    if ("under" in under) return;
    if (issuePane() !== undefined) return openField();
    const target = targetOf(under);
    if (target?.kind === "project") return context.setMode({ kind: "form", under, form: projectForm(readProjectValues(db, target.id), () => projectTexts(db, target.id)) });
    if (target?.kind === "issue") context.setMode(paneOf({ kind: "issue", id: target.id }));
  };

  /** The Project of a selected Project line, as Lander last read it, when the source offers it for a new Issue. */
  const projectOf = (item: Item | undefined, { tracker, source }: Omit<Source, "projects">): Named[] => {
    const member = item?.kind === "project" ? [...context.work().issues, ...context.work().closed].find((issue) => issue.project_id === item.projectId && issue.project_id !== null) : undefined;
    const project = member === undefined ? undefined : readIssueValues(db, member.id).values.projects[0];
    const offered = project !== undefined && readOptions(db, tracker, source).some((option) => option.kind === "project" && option.id === project.id);
    return offered ? [project] : [];
  };

  const create = () => {
    const item = context.selected();
    const under = context.mode();
    const repo = item === undefined || item.kind === "owner" ? undefined : context.config().repos.find(({ name }) => name === item.repo);
    if (item === undefined || !["repo", "create", "project", "issue", "request"].includes(item.kind) || repo === undefined || "under" in under) return;
    const sources = [...repo.github.map((source) => ({ tracker: "github" as const, source })), ...repo.linear.map((source) => ({ tracker: "linear" as const, source }))];
    if (sources.length === 0) return context.notify({ text: `The Repo ${repo.name} has no GitHub repository and no Linear team in config.toml.`, color: "bad" });
    context.setMode({ kind: "form", under, form: createForm(repo.name, sources.map((source) => ({ ...source, projects: projectOf(item, source) }))) });
  };

  /** Adds the writes of a delete, and gives their IDs, or the reason that the board or `src/core` refused them. */
  const addDeletes = (add: (now: number) => number[]): number[] | string => otherBuild(context.telemetry()) ?? attempt(() => add(Date.now()));

  /** Opens the prompt of the delete of the target of `x`: a question with no link, or else the form of the links. */
  const remove = () => {
    const under = context.mode();
    if ("under" in under) return;
    const target = targetOf(under);
    if (target === undefined) return;
    const refused = otherBuild(context.telemetry());
    if (refused !== undefined) return context.notify({ text: refused, color: "bad" });
    const prompt = deletePrompt(db, readDeleteSubject(db, target, context.config().repos));
    if (prompt.kind === "form") return context.setMode({ kind: "form", under, form: prompt.form });
    const yes = () => {
      const ids = addDeletes(prompt.add);
      if (typeof ids === "string") context.notify({ text: ids, color: "bad" });
      else made(ids);
    };
    context.setMode({ kind: "question", under, text: prompt.text, answers: [{ key: "y", label: "yes", does: yes }], other: "no" });
  };

  /** Adds the writes of an edit, of the save of a draft, of a delete, or of an action of an item, and gives their IDs, or the reason that the board or `src/core` refused them. */
  const added = (done: Extract<Act, { kind: "edit" | "save" | "delete" | "action" }>): number[] | string => {
    if (done.kind === "edit") return attempt(() => [addEdit(db, done.issue, done.change, Date.now())]);
    if (done.kind === "save") return attempt(() => [saveDraft(db, done.draft, Date.now())]);
    if (done.kind === "delete") return addDeletes(done.add);
    const result = attempt(() => done.run(db, context.config().repos, Date.now()));
    if (typeof result === "string" || Array.isArray(result)) return result;
    setPendingStarts(new Map(pendingStarts()).set(result.writeId, result.followUpId));
    return [result.writeId];
  };

  /**
   * Adds the writes of the form, or opens the editor in place of the pane under the form. A refused write stays in the form with its
   * reason, and an added write closes the form, so the open field of an Issue closes and its field stays selected.
   */
  const act = (pane: FormPane, done: Act) => {
    if (done.kind === "editor" || done.kind === "create") return context.setMode({ kind: "editor", under: pane.under, act: done, question: undefined });
    const ids = added(done);
    if (typeof ids === "string") return context.setMode({ ...pane, form: { ...pane.form, error: ids } });
    context.setMode(pane.under);
    made(ids);
  };

  /** What the editor of the act edits, for example `Body of #14`, `Summary of the Project "Billing"`, or `Body of the new Issue "Refunds"`, and its text. */
  const editing = (done: EditorAct) =>
    done.kind === "editor" ? { title: `${capital(done.draft.field)} of ${done.name}`, start: done.draft.text } : { title: `Body of the new Issue "${done.title}"`, start: "" };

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

  /** Scrolls the text of the form by `delta` lines, for `j` and `k` and for the wheel. */
  const scroll = (pane: FormPane, delta: number) => {
    const { width, height } = context.room();
    context.setMode({ ...pane, form: scrollForm(pane.form, delta, width, height) });
  };

  /**
   * Stores the text of a draft that the key changed in its text field, so a board that closes loses no change. It reads no work again,
   * which takes long on a large board: the detail pane reads its drafts at each change of the mode, which follows each key, and the list
   * reads them again when the form closes.
   */
  const storeChange = (before: Form["step"], after: Form["step"]) => {
    if (after.kind !== "text" || after.draft === undefined || before.kind !== "text" || before.text === after.text) return;
    storeDraft(db, { ...after.draft, text: after.text }, Date.now());
  };

  /** A key in the form, by its name. `typed` gives the text after the key in a text input. */
  const press = (pane: FormPane, name: string, typed: (text: string) => string) => {
    const pressed = pressForm(pane.form, name, typed);
    if (pressed.kind === "close") {
      context.setMode(pane.under);
      // A change of the title field can leave a draft that the list tags.
      context.reload();
    }
    if (pressed.kind === "form") {
      storeChange(pane.form.step, pressed.form.step);
      context.setMode({ ...pane, form: pressed.form });
    }
    if (pressed.kind === "scroll") scroll(pane, pressed.delta);
    if (pressed.kind === "act") act(pane, pressed.act);
  };

  /** A click on a button does what its key does: in the popup that shows, or on the item or the heading of the detail pane, which it selects first. */
  const pressButton = (button: Button | undefined) => {
    const pane = context.mode();
    if (button === undefined) return;
    if (!("item" in button)) {
      if (pane.kind === "form") press(pane, button.key, (text) => text);
      return;
    }
    const under = issuePane();
    if (under === undefined) return;
    context.setMode({ ...under, target: { ...under.target, field: button.item } });
    if (button.key === "a") openActions();
    else enter();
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

  return { edit, moveField, item, unfolded, followUpLive, enter, openActions, create, remove, press, pressButton, scroll, shown, editor, pressEditor, resend, revert };
}
