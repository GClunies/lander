import type { Database } from "bun:sqlite";
import { render, useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/solid";
import { createMemo, createSignal, Index, onCleanup } from "solid-js";
import { watchDatabase } from "../core/database.ts";
import { readIssueDetail, readWork } from "../core/work.ts";
import { type Color, columnsOf, headerLine, issueLines, itemLine, type Line, projectLines, textLine } from "./lines.ts";
import { groupOf, itemsOf } from "./tree.ts";

type Key = Parameters<Parameters<typeof useKeyboard>[0]>[0];
type Pane = { kind: "list" } | { kind: "filter" } | { kind: "detail"; target: { kind: "issue" | "project"; id: number }; offset: number };
/** What the board shows and how it reads keys. The help goes back to the pane under it. */
type Mode = Pane | { kind: "help"; under: Pane };
/** One key of the board, with its action in the list and in the detail pane. `?` lists each binding. */
type Binding = { keys: string[]; label: string; does: string; list?: () => void; detail?: () => void };

const colors: Record<Color | "plain", string> = { plain: "#ffffff", dim: "#8a8a8a", good: "#87c38a", bad: "#e5787a" };
const band = "#1d4a4f";

/** The name of a key, with a capital letter for shift and a letter, for example "R". */
function nameOf(key: Key): string {
  return key.shift && /^[a-z]$/.test(key.name) ? key.name.toUpperCase() : key.name;
}

function Row(props: { line: Line }) {
  return (
    <box flexDirection="row" height={1} backgroundColor={props.line.band ? band : "transparent"}>
      <Index each={props.line.parts}>{(part) => <text wrapMode="none" fg={colors[part().color ?? "plain"]}>{part().text}</text>}</Index>
    </box>
  );
}

function Board(props: { db: Database }) {
  const renderer = useRenderer();
  const size = useTerminalDimensions();
  const read = () => ({ work: readWork(props.db), now: Date.now() });
  const [data, setData] = createSignal(read());
  const reload = () => setData(read());
  onCleanup(watchDatabase(props.db, reload));

  const [mode, setMode] = createSignal<Mode>({ kind: "list" });
  const [closed, setClosed] = createSignal<ReadonlySet<string>>(new Set());
  const [filter, setFilter] = createSignal("");
  const [landed, setLanded] = createSignal(false);
  const [selectedId, setSelectedId] = createSignal("");

  const items = createMemo(() => itemsOf(data().work, { closed: closed(), filter: filter(), landed: landed() }));
  // A selected line that leaves the list gives the selection to the line at its place.
  const index = createMemo<number>((last) => {
    const found = items().findIndex((item) => item.id === selectedId());
    return found >= 0 ? found : Math.max(0, Math.min(last, items().length - 1));
  }, 0);
  const height = () => Math.max(1, size().height - 2);
  const top = createMemo<number>((last) => {
    const shown = Math.min(Math.max(last, index() - height() + 1), index());
    return Math.max(0, Math.min(shown, items().length - height()));
  }, 0);
  const detail = createMemo((): Line[] => {
    const pane = mode();
    const shown = pane.kind === "help" ? pane.under : pane;
    if (shown.kind !== "detail") return [];
    const { work, now } = data();
    if (shown.target.kind === "project") return projectLines(shown.target.id, work, size().width);
    const issue = work.issues.find((i) => i.id === shown.target.id);
    return issue === undefined ? [] : issueLines(issue, work, readIssueDetail(props.db, issue.id), now, size().width);
  });

  const selected = () => items()[index()];
  const quit = () => renderer.destroy();
  const move = (delta: number) => {
    const next = items()[Math.max(0, Math.min(items().length - 1, index() + delta))];
    if (next !== undefined) setSelectedId(next.id);
  };
  const closeGroup = () => {
    const item = selected();
    if (item === undefined) return;
    const id = item.kind === "issue" ? groupOf(item.issue) : item.id;
    setClosed(new Set([...closed(), id]));
    setSelectedId(id);
  };
  const openGroup = () => {
    const item = selected();
    if (item !== undefined && item.kind !== "issue") setClosed(new Set([...closed()].filter((id) => id !== item.id)));
  };
  const openDetail = () => {
    const item = selected();
    if (item?.kind === "issue") setMode({ kind: "detail", target: { kind: "issue", id: item.issue.id }, offset: 0 });
    if (item?.kind === "project" && item.projectId !== null) setMode({ kind: "detail", target: { kind: "project", id: item.projectId }, offset: 0 });
  };
  const scroll = (delta: number) => {
    const pane = mode();
    if (pane.kind !== "detail") return;
    setMode({ ...pane, offset: Math.max(0, Math.min(detail().length - height(), pane.offset + delta)) });
  };
  const help = () => {
    const pane = mode();
    if (pane.kind !== "help") setMode({ kind: "help", under: pane });
  };

  const bindings: Binding[] = [
    { keys: ["j", "down"], label: "j ↓", does: "move down, or scroll the detail pane down", list: () => move(1), detail: () => scroll(1) },
    { keys: ["k", "up"], label: "k ↑", does: "move up, or scroll the detail pane up", list: () => move(-1), detail: () => scroll(-1) },
    { keys: ["h", "left"], label: "h ←", does: "close the group of the selected line", list: closeGroup },
    { keys: ["l", "right"], label: "l →", does: "open the selected group", list: openGroup },
    { keys: ["return"], label: "enter", does: "open the selected Project or Issue in the detail pane", list: openDetail },
    { keys: ["escape"], label: "esc", does: "close the detail pane, or clear the filter", list: () => setFilter(""), detail: () => setMode({ kind: "list" }) },
    { keys: ["/"], label: "/", does: "filter the Issues by ID and title. enter keeps the filter, esc clears it", list: () => setMode({ kind: "filter" }) },
    { keys: ["d"], label: "d", does: "show or hide the landed Issues", list: () => setLanded(!landed()) },
    { keys: ["R"], label: "R", does: "read the database again", list: reload, detail: reload },
    { keys: ["?"], label: "?", does: "show all keys", list: help, detail: help },
    { keys: ["q"], label: "q", does: "quit", list: quit, detail: quit },
  ];

  const typeFilter = (key: Key) => {
    if (key.name === "return" || key.name === "escape") {
      if (key.name === "escape") setFilter("");
      setMode({ kind: "list" });
    } else if (key.name === "backspace") {
      setFilter(filter().slice(0, -1));
    } else if (!key.ctrl && !key.meta && [...key.sequence].length === 1 && key.sequence >= " ") {
      setFilter(filter() + key.sequence);
    }
  };

  useKeyboard((key) => {
    const pane = mode();
    if (pane.kind === "filter") typeFilter(key);
    else if (pane.kind !== "help") bindings.find((binding) => binding.keys.includes(nameOf(key)))?.[pane.kind]?.();
    else if (nameOf(key) === "q") quit();
    else setMode(pane.under);
  });

  const body = (): Line[] => {
    const width = size().width;
    const pane = mode();
    if (pane.kind === "help") return [textLine("Keys", width, "dim"), ...bindings.map((b) => textLine(`  ${b.label.padEnd(7)}${b.does}`, width))];
    if (pane.kind === "detail") return detail().slice(pane.offset, pane.offset + height());
    if (items().length === 0) return [textLine(filter() === "" ? "  No Repos yet." : "  No Issue matches the filter.", width, "dim")];
    const columns = columnsOf(items(), width);
    return items()
      .slice(top(), top() + height())
      .map((item, at) => itemLine(item, columns, data().now, width, top() + at === index()));
  };

  const footer = (): string => {
    const pane = mode();
    switch (pane.kind) {
      case "filter":
        return `/${filter()}▏  enter keep · esc clear`;
      case "help":
        return "Press a key to close the help.";
      case "detail":
        return "j k scroll · esc close · ? all keys · q quit";
      case "list":
        if (filter() !== "") return `/${filter()}  esc clear · ? all keys · q quit`;
        return `enter open · / filter · d ${landed() ? "hide" : "show"} landed · ? all keys · q quit`;
    }
  };

  return (
    <box flexDirection="column" width="100%" height="100%">
      <Row line={headerLine(data().work, size().width)} />
      <box flexDirection="column" flexGrow={1}>
        <Index each={body()}>{(line) => <Row line={line()} />}</Index>
      </box>
      <Row line={textLine(footer(), size().width, "dim")} />
    </box>
  );
}

/** Draws the board from the rows of the database, and draws it again after each change of the rows. */
export function openBoard(db: Database): Promise<void> {
  return render(() => <Board db={db} />);
}
