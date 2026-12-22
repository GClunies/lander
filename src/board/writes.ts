import type { Database } from "bun:sqlite";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { useRenderer } from "@opentui/solid";
import { type Accessor, createEffect, createSignal, on } from "solid-js";
import type { Config } from "../core/config/load.ts";
import { type DeleteTarget, readDeleteSubject } from "../core/sync/delete.ts";
import { type Named, readIssueValues, readOptions, type StoredIssue } from "../core/sync/values.ts";
import { addCreate, addEdit, readWrites, type Write, writeText } from "../core/sync/write.ts";
import type { Work } from "../core/work.ts";
import type { TelemetryState } from "../telemetry/process/background.ts";
import { deletePrompt } from "./delete.ts";
import { type Act, type Candidate, createForm, editForm, type Source, pressForm, scrollForm } from "./edit.ts";
import { edited, type Key, type Mode, nameOf, type Notice, type Pane } from "./keys.ts";
import type { Item } from "./tree.ts";

/** What the keys `e`, `n`, and `x` need from the board: with the state of telemetry, and the room inside the popup for a scroll of its text. */
type Context = {
  db: Database;
  renderer: ReturnType<typeof useRenderer>;
  repos: () => Config["repos"];
  work: Accessor<Work>;
  selected: () => Item | undefined;
  mode: Accessor<Mode>;
  setMode: (mode: Mode) => void;
  notify: (notice: Notice) => void;
  reload: () => void;
  telemetry: Accessor<TelemetryState>;
  room: () => { width: number; height: number };
};

type Settled = Write & { outcome: "skipped" | "failed"; reason: string };

/**
 * Opens the text in the editor of the user, `$VISUAL`, else `$EDITOR`, else `vi`, in a temporary file, with the board suspended so that
 * the editor has the terminal, and gives the text that the editor saved. An editor that exits with an error throws, as `git commit` does.
 * The temporary file goes in each case.
 */
async function runEditor(renderer: Context["renderer"], text: string): Promise<string> {
  const file = join(tmpdir(), `lander-body-${crypto.randomUUID()}.md`);
  try {
    await Bun.write(file, text);
    const editor = process.env.VISUAL || process.env.EDITOR || "vi";
    await renderer.suspend();
    try {
      // The shell splits the command, as git does, so an editor with arguments, such as `code --wait`, works.
      const code = await Bun.spawn(["sh", "-c", `${editor} "$1"`, "sh", file], { stdio: ["inherit", "inherit", "inherit"] }).exited;
      if (code !== 0) throw new Error(`The editor ${editor} exited with code ${code}, so Lander wrote nothing.`);
    } finally {
      await renderer.resume();
    }
    return await Bun.file(file).text();
  } finally {
    await rm(file, { force: true });
  }
}

/**
 * Why the board adds no delete while telemetry of another build runs, also while it stops: that build may not know a delete, and it may
 * send the rows of a delete wrong. Undefined while no other build runs.
 */
function otherBuild(state: TelemetryState): string | undefined {
  const why = "Telemetry of another build runs, and it may send a delete wrong, so Lander added no write.";
  if (state.kind === "other-build") return `${why} To restart telemetry, run: lander telemetry stop`;
  return state.kind === "restarting" ? `${why} Press x again when the header shows telemetry live.` : undefined;
}

/** Adds the writes, and gives their IDs, or the reason that `src/core` refused them. */
function attempt(add: () => number[]): number[] | string {
  try {
    return add();
  } catch (error) {
    if (error instanceof Error) return error.message;
    throw error;
  }
}

/**
 * The keys `e`, `n`, and `x` of the board: the form of an edit of the selected Issue, the form of a new Issue in the Repo of the selected
 * line, the prompt of the delete of the Issue or Project of the line or of the detail pane, the keys and the scroll of the form, and the
 * notice of each write of this board that telemetry settles as skipped or failed.
 */
export function boardWrites(context: Context) {
  const { db } = context;
  /**
   * The write as a notice names it, for example `add label "bug" on #14`, `new Issue "Refunds" in acme/data`, `delete #12`, or
   * `delete the Project "Billing"`.
   */
  const described = (write: Write) => {
    // The row of the Issue, because a closed Issue, such as one that `x` deletes from its detail pane, has no line on the board.
    if (write.issue_id === null) return writeText(write);
    const { key } = readIssueValues(db, write.issue_id);
    return write.kind === "delete" ? `${writeText(write)} ${key}` : `${writeText(write)} on ${key}`;
  };
  // The writes of this board that telemetry has not settled.
  const [mine, setMine] = createSignal<ReadonlySet<number>>(new Set());
  /** Tracks the writes that the board added. More than one write is a delete, last, after the writes that re-wire its links. */
  const made = (ids: number[]) => {
    setMine(new Set([...mine(), ...ids]));
    const write = readWrites(db, { ids }).at(-1);
    const rewire = ids.length - 1;
    const after = rewire === 0 ? "" : `, after ${rewire} ${rewire === 1 ? "write that re-wires" : "writes that re-wire"} its links`;
    if (write !== undefined) context.notify({ text: `Pending: ${described(write)}${after}. Telemetry sends ${rewire === 0 ? "it" : "them"}.` });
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

  const edit = () => {
    const item = context.selected();
    const under = context.mode();
    if (item?.kind !== "issue" || "under" in under) return;
    const issue = readIssueValues(db, item.issue.id);
    context.setMode({ kind: "form", under, form: editForm(issue, readOptions(db, issue.tracker, issue.source), () => candidates(issue)) });
  };

  /** The Project of a selected Project line, as Lander last read it, when the source offers it for a new Issue. */
  const projectOf = (item: Item | undefined, { tracker, source }: Omit<Source, "projects">): Named[] => {
    const member = item?.kind === "project" ? context.work().issues.find((issue) => issue.project_id === item.projectId && issue.project_id !== null) : undefined;
    const project = member === undefined ? undefined : readIssueValues(db, member.id).values.projects[0];
    const offered = project !== undefined && readOptions(db, tracker, source).some((option) => option.kind === "project" && option.id === project.id);
    return offered ? [project] : [];
  };

  const create = () => {
    const item = context.selected();
    const under = context.mode();
    const repo = context.repos().find(({ name }) => name === item?.repo);
    if (item === undefined || !["repo", "create", "project", "issue", "request"].includes(item.kind) || repo === undefined || "under" in under) return;
    const sources = [...repo.github.map((source) => ({ tracker: "github" as const, source })), ...repo.linear.map((source) => ({ tracker: "linear" as const, source }))];
    if (sources.length === 0) return context.notify({ text: `The Repo ${repo.name} has no GitHub repository and no Linear team in config.toml.`, color: "bad" });
    context.setMode({ kind: "form", under, form: createForm(repo.name, sources.map((source) => ({ ...source, projects: projectOf(item, source) }))) });
  };

  /**
   * What `x` deletes over the pane: the Issue or the Project of the detail pane, and nothing over the texts of an agent, or in the list
   * the selected Issue, or the Project of the selected Project line when the line has one.
   */
  const deleteTarget = (pane: Pane): DeleteTarget | undefined => {
    if (pane.kind === "detail") return pane.target.kind === "texts" ? undefined : { kind: pane.target.kind, id: pane.target.id };
    const item = context.selected();
    if (item?.kind === "issue") return { kind: "issue", id: item.issue.id };
    return item?.kind === "project" && item.projectId !== null ? { kind: "project", id: item.projectId } : undefined;
  };

  /** Adds the writes of a delete, and gives their IDs, or the reason that the board or `src/core` refused them. */
  const addDeletes = (add: (now: number) => number[]): number[] | string => otherBuild(context.telemetry()) ?? attempt(() => add(Date.now()));

  /** Opens the prompt of the delete of the target of `x`: a question with no link, or else the form of the links. */
  const remove = () => {
    const under = context.mode();
    if ("under" in under) return;
    const target = deleteTarget(under);
    if (target === undefined) return;
    const refused = otherBuild(context.telemetry());
    if (refused !== undefined) return context.notify({ text: refused, color: "bad" });
    const prompt = deletePrompt(db, readDeleteSubject(db, target, context.repos()));
    if (prompt.kind === "form") return context.setMode({ kind: "form", under, form: prompt.form });
    const yes = () => {
      const ids = addDeletes(prompt.add);
      if (typeof ids === "string") context.notify({ text: ids, color: "bad" });
      else made(ids);
    };
    context.setMode({ kind: "question", under, text: prompt.text, answers: [{ key: "y", label: "yes", does: yes }], other: "no" });
  };

  /** Adds the writes of the form, or opens the editor for a body first. A refused edit or delete stays in the form with its reason. */
  const act = async (pane: Extract<Mode, { kind: "form" }>, done: Act) => {
    if (done.kind === "edit" || done.kind === "delete") {
      const ids = done.kind === "edit" ? attempt(() => [addEdit(db, done.issue, done.change, Date.now())]) : addDeletes(done.add);
      if (typeof ids === "string") return context.setMode({ ...pane, form: { ...pane.form, error: ids } });
      context.setMode(pane.under);
      return made(ids);
    }
    context.setMode(pane.under);
    const before = done.kind === "body" ? done.issue.values.body : "";
    const text = await runEditor(context.renderer, before);
    // An editor ends the file with a newline, so only the one newline that it added does not count.
    const body = text.endsWith("\n") && !before.endsWith("\n") ? text.slice(0, -1) : text;
    if (done.kind === "body" && body === before) return context.notify({ text: `The body of ${done.issue.key} did not change, so Lander wrote nothing.`, color: "muted" });
    const ids = attempt(() => [
      done.kind === "body"
        ? addEdit(db, done.issue, { field: "body", kind: "set", value: body }, Date.now())
        : addCreate(db, context.repos(), done.target, { title: done.title, body, labels: [], assignees: [], milestone: null, projects: done.projects, status: null, priority: null, due_date: null }, Date.now()),
    ]);
    if (typeof ids === "string") context.notify({ text: ids, color: "bad" });
    else made(ids);
  };

  /** Scrolls the text of the form by `delta` lines, for `j` and `k` and for the wheel. */
  const scroll = (pane: Extract<Mode, { kind: "form" }>, delta: number) => {
    const { width, height } = context.room();
    context.setMode({ ...pane, form: scrollForm(pane.form, delta, width, height) });
  };

  const press = (pane: Extract<Mode, { kind: "form" }>, key: Key) => {
    const pressed = pressForm(pane.form, nameOf(key), (text) => edited(text, key));
    if (pressed.kind === "close") context.setMode(pane.under);
    if (pressed.kind === "form") context.setMode({ ...pane, form: pressed.form });
    if (pressed.kind === "scroll") scroll(pane, pressed.delta);
    if (pressed.kind === "act") act(pane, pressed.act).catch((error: Error) => context.notify({ text: error.message, color: "bad" }));
  };

  return { edit, create, remove, press, scroll };
}
