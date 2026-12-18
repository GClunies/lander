import type { Database } from "bun:sqlite";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { useRenderer } from "@opentui/solid";
import { type Accessor, createEffect, createSignal, on } from "solid-js";
import type { Config } from "../core/config/load.ts";
import { type Named, readIssueValues, readOptions, type StoredIssue } from "../core/sync/values.ts";
import { addCreate, addEdit, readWrites, type Write, writeText } from "../core/sync/write.ts";
import type { Work } from "../core/work.ts";
import { type Act, type Candidate, createForm, editForm, type Source, pressForm } from "./edit.ts";
import { edited, type Key, type Mode, nameOf, type Notice } from "./keys.ts";
import type { Item } from "./tree.ts";

/** What the keys `e` and `n` need from the board. */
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

/** Adds a write, and gives its ID, or the reason that `src/core` refused it. */
function attempt(add: () => number): number | string {
  try {
    return add();
  } catch (error) {
    if (error instanceof Error) return error.message;
    throw error;
  }
}

/**
 * The keys `e` and `n` of the board: the form of an edit of the selected Issue, the form of a new Issue in the Repo of the selected line,
 * the keys of the form, and the notice of each write of this board that telemetry settles as skipped or failed.
 */
export function boardWrites(context: Context) {
  const { db } = context;
  /** The write as a notice names it, for example `add label "bug" on #14`, or `new Issue "Refunds" in acme/data`. */
  const described = (write: Write) => {
    const issue = context.work().issues.find(({ id }) => id === write.issue_id);
    return issue === undefined ? writeText(write) : `${writeText(write)} on ${issue.key}`;
  };
  // The writes of this board that telemetry has not settled.
  const [mine, setMine] = createSignal<ReadonlySet<number>>(new Set());
  const made = (id: number) => {
    setMine(new Set([...mine(), id]));
    const [write] = readWrites(db, { ids: [id] });
    if (write !== undefined) context.notify({ text: `Pending: ${described(write)}. Telemetry sends it.` });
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
    context.setMode({ kind: "edit", under, form: editForm(issue, readOptions(db, issue.tracker, issue.source), () => candidates(issue)) });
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
    if (item === undefined || item.kind === "review" || item.kind === "hand" || repo === undefined || "under" in under) return;
    const sources = [...repo.github.map((source) => ({ tracker: "github" as const, source })), ...repo.linear.map((source) => ({ tracker: "linear" as const, source }))];
    if (sources.length === 0) return context.notify({ text: `The Repo ${repo.name} has no GitHub repository and no Linear team in config.toml.`, color: "bad" });
    context.setMode({ kind: "edit", under, form: createForm(repo.name, sources.map((source) => ({ ...source, projects: projectOf(item, source) }))) });
  };

  /** Adds the write of the form, or opens the editor for a body first. A refused edit stays in the form with its reason. */
  const act = async (pane: Extract<Mode, { kind: "edit" }>, done: Act) => {
    if (done.kind === "edit") {
      const id = attempt(() => addEdit(db, done.issue, done.change, Date.now()));
      if (typeof id === "string") return context.setMode({ ...pane, form: { ...pane.form, error: id } });
      context.setMode(pane.under);
      return made(id);
    }
    context.setMode(pane.under);
    const before = done.kind === "body" ? done.issue.values.body : "";
    const text = await runEditor(context.renderer, before);
    // An editor ends the file with a newline, so only the one newline that it added does not count.
    const body = text.endsWith("\n") && !before.endsWith("\n") ? text.slice(0, -1) : text;
    if (done.kind === "body" && body === before) return context.notify({ text: `The body of ${done.issue.key} did not change, so Lander wrote nothing.`, color: "muted" });
    const id = attempt(() =>
      done.kind === "body"
        ? addEdit(db, done.issue, { field: "body", kind: "set", value: body }, Date.now())
        : addCreate(db, context.repos(), done.target, { title: done.title, body, labels: [], assignees: [], milestone: null, projects: done.projects, status: null, priority: null, due_date: null }, Date.now()),
    );
    if (typeof id === "string") context.notify({ text: id, color: "bad" });
    else made(id);
  };

  const press = (pane: Extract<Mode, { kind: "edit" }>, key: Key) => {
    const pressed = pressForm(pane.form, nameOf(key), (text) => edited(text, key));
    if (pressed.kind === "close") context.setMode(pane.under);
    if (pressed.kind === "form") context.setMode({ ...pane, form: pressed.form });
    if (pressed.kind === "act") act(pane, pressed.act).catch((error: Error) => context.notify({ text: error.message, color: "bad" }));
  };

  return { edit, create, press };
}
