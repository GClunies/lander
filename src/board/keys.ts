import type { useKeyboard } from "@opentui/solid";
import type { Stage } from "../core/stage.ts";
import { type AgentContext, type Hint, hintParts, type Line, line, type Part, widthOf, wrapParts } from "./lines.ts";
import { type Act, type Form, formKeys, formLines, formTitle } from "./form/edit.ts";
import { type ActionItem, isItemId } from "./form/action.ts";
import type { Stop } from "./form/fields.ts";
import { type ColumnChoice, choiceLines } from "./config/columns.ts";
import { type Menu, menuKeys, menuLines, menuTitle } from "./config/menu.ts";
import type { Token } from "./theme/theme.ts";
import type { Item, Opened } from "./tree.ts";
import type { boardWrites } from "./writes.ts";

/** A key that the board reads, as OpenTUI gives it. */
export type Key = Parameters<Parameters<typeof useKeyboard>[0]>[0];

/** One key of the board, with its action in the list, in the detail pane, and in the help. `?` lists each binding. */
type Binding = { keys: string[]; label: string; does: string; list?: () => void; detail?: () => void; help?: () => void };

type Actions = {
  move: (delta: number) => void;
  scroll: (delta: number) => void;
  closeGroup: () => void;
  openGroup: () => void;
  enter: () => void;
  writes: ReturnType<typeof boardWrites>;
  clearFilter: () => void;
  closePane: () => void;
  filter: () => void;
  toggleClosed: () => void;
  columns: () => void;
  reload: () => void;
  menu: () => void;
  help: () => void;
  quit: () => void;
  startSelected: () => void;
  startShown: () => void;
  selectedTab: () => void;
  paneTab: () => void;
  skip: () => void;
  promote: () => void;
  endSelected: () => void;
  showTexts: () => void;
  upgrade: () => void;
};

/** The board handles keys and draws the help from the same bindings. */
export function boardBindings(actions: Actions): Binding[] {
  return [
    { keys: ["j", "down"], label: "j ↓", does: "move down, or scroll the detail pane or the help down", list: () => actions.move(1), detail: () => actions.scroll(1), help: () => actions.scroll(1) },
    { keys: ["k", "up"], label: "k ↑", does: "move up, or scroll the detail pane or the help up", list: () => actions.move(-1), detail: () => actions.scroll(-1), help: () => actions.scroll(-1) },
    { keys: ["h", "left"], label: "h ←", does: "close the group of the selected line", list: actions.closeGroup },
    { keys: ["l", "right"], label: "l →", does: "open the selected group", list: actions.openGroup },
    { keys: ["return"], label: "enter", does: "open or close an owner or Repo, open a Project or Issue, edit a field, show or hide Lifecycle steps, or start the selected action", list: actions.enter, detail: actions.writes.enter },
    { keys: ["a"], label: "a", does: "show all actions for a follow-up or a failed workflow run in Lifecycle", detail: actions.writes.openActions },
    { keys: ["tab"], label: "tab", does: "select the next field, Lifecycle heading, re-run, Close the Issue, or follow-up", detail: () => actions.writes.moveField(1) },
    { keys: ["shift+tab"], label: "⇧tab", does: "select the previous field, Lifecycle heading, re-run, Close the Issue, or follow-up", detail: () => actions.writes.moveField(-1) },
    { keys: ["escape"], label: "esc", does: "close the detail pane, or clear the filter", list: actions.clearFilter, detail: actions.closePane },
    { keys: ["/"], label: "/", does: "filter by ID, title, status, phase, and Project. enter keeps the filter, esc clears it", list: actions.filter },
    { keys: ["d"], label: "d", does: "show or hide the closed Issues", list: actions.toggleClosed },
    { keys: ["c"], label: "c", does: "choose the columns of the board and their order", list: actions.columns },
    { keys: ["R"], label: "R", does: "read the database again", list: actions.reload, detail: actions.reload },
    { keys: [","], label: ",", does: "open the config menu, to change config.toml or clear a merge answer", list: actions.menu, detail: actions.menu },
    { keys: ["?"], label: "?", does: "show all keys", list: actions.help, detail: actions.help },
    { keys: ["q"], label: "q", does: "quit", list: actions.quit, detail: actions.quit, help: actions.quit },
    { keys: ["shift+return"], label: "⇧enter", does: "start an agent for the selected Issue or Project, also in the detail pane, or the review of the PR of the review queue", list: actions.startSelected, detail: actions.startShown },
    { keys: ["t"], label: "t", does: "go to the Rex tab of the agent, and resume a lost agent first", list: actions.selectedTab, detail: actions.paneTab },
    { keys: ["s"], label: "s", does: "skip the PR of the review queue and load the next PR, or end a review by hand and close its tab", list: actions.skip },
    { keys: ["y"], label: "y", does: "say yes to the promotion to prod when its Repo asks for the yes", list: actions.promote },
    { keys: ["E"], label: "E", does: "end the agent of the selected Issue and close its tab, after a yes", list: actions.endSelected },
    { keys: ["w"], label: "w", does: "show the last texts that the agent of the selected line wrote", list: actions.showTexts },
    { keys: ["e"], label: "e", does: "open the selected Issue in the detail pane with its first field selected, edit the selected field there, or edit the summary or the body of the selected Project", list: actions.writes.edit, detail: actions.writes.edit },
    { keys: ["n"], label: "n", does: "create an Issue in the selected Repo or Project", list: actions.writes.create },
    { keys: ["x"], label: "x", does: "delete the selected Issue or Project in its Tracker, after a prompt", list: actions.writes.remove, detail: actions.writes.remove },
    { keys: ["r"], label: "r", does: "resend your text of a draft in the detail pane", detail: actions.writes.resend },
    { keys: ["v"], label: "v", does: "revert a draft of the detail pane to the text of its Tracker", detail: actions.writes.revert },
    { keys: ["u"], label: "u", does: "upgrade Lander to the release that the header names", list: actions.upgrade, detail: actions.upgrade },
    { keys: [], label: "wheel", does: "move the selection with the scroll of the list, or scroll the detail pane, the help, or the text of a popup" },
    { keys: [], label: "click", does: "select a line and do what enter does, or press a button or Lifecycle" },
  ];
}

/** The detail pane of an Issue, with its selected field or item, or the heading of its Lifecycle. */
export type IssuePane = { kind: "detail"; target: { kind: "issue"; id: number; field: Stop } };
/** The detail pane shows an Issue, a Project, or the last texts of an agent. */
export type Pane = { kind: "list" } | { kind: "filter" } | { kind: "detail"; target: IssuePane["target"] | Extract<Opened, { kind: "project" }> | { kind: "texts"; id: number } };

/** The detail pane of the Issue, with its title selected, the first field of each Tracker, or of the Project. */
export function paneOf(opened: Opened): Extract<Pane, { kind: "detail" }> {
  return { kind: "detail", target: opened.kind === "issue" ? { ...opened, field: "title" } : opened };
}
/** The act of a form that opens the editor: a text of an Issue or a Project with its draft, or the body of a new Issue. */
export type EditorAct = Extract<Act, { kind: "editor" | "create" }>;
/**
 * What the board shows and how it reads keys. The help, the config menu, the choice of the columns, the form of an edit of a Project, of a new Issue, or of a delete,
 * the open field of an Issue, the editor, and a question go back to the pane under them. The key of an answer of the question does what the answer does, and each other key closes
 * the question with the label `other`, for example "no". The editor takes the place of the pane, and its question shows over it, so
 * the text and the cursor stay, and only the key of an answer acts.
 */
export type Mode =
  | Pane
  | { kind: "help"; under: Pane; offset: number }
  | { kind: "config"; under: Pane; menu: Menu }
  | { kind: "columns"; under: Pane; choice: ColumnChoice }
  | { kind: "form"; under: Pane; form: Form }
  | { kind: "field"; under: IssuePane; form: Form }
  | { kind: "editor"; under: Pane; act: EditorAct; question: Question | undefined }
  | ({ kind: "question"; under: Pane; other: string } & Question);
/** A question of the board, with its answers. */
type Question = { text: string; answers: readonly Answer[] };
/** An answer to a question of the board: its key as `nameOf` names it, its label, and what it does. */
export type Answer = { key: string; label: string; does: () => void };
/** A text at the left of the last line in place of the keys, until the next key, for example the result of an agent start. */
export type Notice = { text: string; color?: Token };

/**
 * The lines of a popup with its title. `lines` gives the lines at most `width` cells wide and `height` lines high. A popup with a `width`
 * of its own is that many cells wide inside its border and its padding and stands at the left, so the end of each line of the list shows.
 */
export type PopupContent = { title: string; width?: number; lines: (width: number, height: number) => Line[] };

/** The most cells inside the border and the padding of a popup, in a terminal `columns` wide with `height` lines between the header and the rule. */
export function popupRoom(columns: number, height: number): { width: number; height: number } {
  return { width: Math.min(columns - 4, 100) - 4, height: height - 2 };
}

/**
 * What the room between the header and the rule shows in the mode: the help or the editor, which take the place of the pane under them,
 * or else the pane, which a popup or a question shows over. Each kind of mode names its place, so a new kind cannot leave it out.
 */
export function placeOf(mode: Mode): Pane | Extract<Mode, { kind: "help" | "editor" }> {
  switch (mode.kind) {
    case "list":
    case "filter":
    case "detail":
    case "help":
    case "editor":
      return mode;
    case "config":
    case "columns":
    case "form":
    case "field":
    case "question":
      return mode.under;
  }
}

/** The detail pane of the mode, also under a popup or a question and under the help or the editor that take its place. */
export function detailOf(mode: Mode): Extract<Pane, { kind: "detail" }> | undefined {
  const shown = "under" in mode ? mode.under : mode;
  return shown.kind === "detail" ? shown : undefined;
}

/** The popup of the mode: the config menu, the choice of the columns, or the form of an edit of a Project, of a new Issue, of a delete, or of an action. The open field of an Issue shows in its pane. */
export function popupOf(mode: Mode): PopupContent | undefined {
  if (mode.kind === "config") return { title: menuTitle(mode.menu), lines: (width, height) => menuLines(mode.menu, width, height) };
  // The width holds the keys on the last line of the popup.
  if (mode.kind === "columns") return { title: " Columns ", width: 30, lines: (width, height) => choiceLines(mode.choice, width, height) };
  return mode.kind === "form" ? { title: formTitle(mode.form), lines: (width, height) => formLines(mode.form, width, height) } : undefined;
}

/** The name of a key, with a capital letter for shift and a letter, for example "R", "shift+return" for shift and enter, and "shift+tab" for shift and tab. */
export function nameOf(key: Key): string {
  if (key.shift && (key.name === "return" || key.name === "tab")) return `shift+${key.name}`;
  return key.shift && /^[a-z]$/.test(key.name) ? key.name.toUpperCase() : key.name;
}

/** The answer whose key is the key. A key with ctrl, meta, or super is another key, so a chord such as ctrl+n or cmd+x answers nothing. */
export function answerOf(answers: readonly Answer[], key: Key): Answer | undefined {
  return key.ctrl || key.meta || key.super ? undefined : answers.find((answer) => answer.key === nameOf(key));
}

/** The text after a key of a text input: backspace removes the last character, also an emoji, and a key with one character adds it. */
export function edited(text: string, key: Key): string {
  if (key.name === "backspace") return [...text].slice(0, -1).join("");
  if (!key.ctrl && !key.meta && [...key.sequence].length === 1 && key.sequence >= " ") return text + key.sequence;
  return text;
}

/** The Issue in the pane can differ from the selected line after a refresh of the list. */
type View = { mode: Mode; notice: Notice | undefined; filter: string; closed: boolean; selected: Item | undefined; issue?: { stage: Stage["kind"] | null; agent: Pick<AgentContext, "state" | "session"> | undefined }; item: ActionItem | undefined; unfolded: ReadonlySet<number> };

/** A notice at the left of the rule, or keys at the right with shorter forms in order of preference. */
type Bottom = { readonly notice: Part[] } | { readonly keys: Part[]; readonly fallbacks: readonly Part[][] };

const common: Hint[] = [["?", "all keys"], ["q", "quit"]];
const short = hintParts(common);

function issueAction(issue: View["issue"]): Hint[] {
  if (issue === undefined || issue.stage === null) return [];
  if (issue.agent === undefined) return issue.stage === "ready" ? [["⇧enter", "start"]] : [];
  const { state, session } = issue.agent;
  if (state?.kind !== "needs_you" || state.reason === "stuck") return [["t", "agent tab"]];
  switch (state.reason) {
    case "question":
    case "permission":
      return [["t", "answer"]];
    case "auth":
      return [["t", "sign in"]];
    case "lost":
      return [["t", session ? "resume" : "remove agent"]];
  }
}

/**
 * The last line of the mode: the notice until the next key, and else the keys. The filter, a popup, an open field, and a question keep
 * their keys. On an owner line or a Repo line `enter` names the close or the open of the line, the keys of the detail pane and of the help
 * name the wheel, and the keys of the detail pane of an Issue name the fields, the actions of the selected item, or on the heading of the Lifecycle what `enter` does with its steps.
 */
export function bottomOf({ mode, notice, filter, closed, selected, issue, item, unfolded }: View): Bottom {
  const keys = (parts: Part[], ...fallbacks: Part[][]): Bottom => ({ keys: parts, fallbacks });
  const asks = mode.kind === "question" || (mode.kind === "editor" && mode.question !== undefined);
  if (notice !== undefined && mode.kind !== "filter" && mode.kind !== "config" && mode.kind !== "columns" && mode.kind !== "form" && mode.kind !== "field" && !asks) return { notice: [{ text: notice.text, color: notice.color ?? "text" }] };
  const asked = ({ text, answers }: Question, more: Hint[] = []) => keys([{ text, color: "warn" }, { text: "  " }, ...hintParts([...answers.map(({ key, label }): Hint => [key === "escape" ? "esc" : key, label]), ...more])]);
  switch (mode.kind) {
    case "filter":
      return keys([{ text: `/${filter}▏`, color: "accent" }, { text: "  " }, ...hintParts([["enter", "keep"], ["esc", "clear"]])]);
    case "help":
      return keys(hintParts([["j k wheel", "scroll"], ["other key", "close"], ["q", "quit"]]));
    case "config":
      return keys(hintParts(menuKeys(mode.menu)));
    case "columns":
      return keys(hintParts([["j k", "select"], ["esc", "close"]]));
    case "form":
    case "field":
      return keys(hintParts(formKeys(mode.form)));
    case "question":
      return asked(mode, [["other key", mode.other]]);
    case "editor":
      return mode.question === undefined ? keys(hintParts([["ctrl+s", mode.act.kind === "create" ? "create" : "save"], ["esc", "leave"]])) : asked(mode.question);
    case "detail": {
      if (item !== undefined) {
        const others: Hint[] = item.others.length > 0 ? [["a", "other actions"]] : [];
        return keys(hintParts([["enter", item.proposed.label], ...others, ["tab", "next"], ["esc", "close"]]), short);
      }
      const tail: Hint[] = [["esc", "close"], ...common];
      const scroll: Hint = ["j k wheel", "scroll"];
      if (mode.target.kind !== "issue") return keys(hintParts([scroll, ...tail]), short);
      const { field, id } = mode.target;
      const action = issueAction(issue);
      const fields: Hint[] = [...action, ["tab", "field"]];
      if (!isItemId(field)) fields.push(["enter", field === "lifecycle" ? `${unfolded.has(id) ? "hide" : "show"} steps` : "edit"]);
      return keys(hintParts([...fields, scroll, ...tail]), hintParts([...fields, ...tail]), hintParts([...action, ...tail]), short);
    }
    case "list":
      // A kept filter does not shrink, so the list never shows filtered with no sign of the filter.
      if (filter !== "") return keys([{ text: `/${filter}`, color: "accent" }, { text: "  " }, ...hintParts([["esc", "clear"], ...common])]);
      if (selected?.kind === "review") return keys(hintParts([["⇧enter", "review"], ["t", "tab"], ["s", "skip"], ...common]), short);
      if (selected?.kind === "hand") return keys(hintParts([["t", "tab"], ["s", "end"], ...common]), short);
      const group = selected?.kind === "owner" || selected?.kind === "repo" ? selected : undefined;
      const enter = group === undefined ? "open" : `${group.open ? "close" : "open"} ${group.kind === "owner" ? "owner" : "Repo"}`;
      // With the long `enter` of an owner line, one more key does not fit in 80 cells, so the line of a group does not name `c`.
      const columns: Hint[] = group === undefined ? [["c", "columns"]] : [];
      return keys(hintParts([["enter", enter], ["/", "filter"], ["d", `${closed ? "hide" : "show"} closed`], ...columns, ...common]), short);
  }
}

/**
 * The last lines of the board, `size` wide: a faint rule with the notice at the left or the longest keys that fit at the right.
 * Text with no shorter form wraps above a bare rule, each key on one line with its action.
 */
export function bottomLines(bottom: Bottom, size: number): Line[] {
  const edge = (text: string): Part => ({ text, color: "line" });
  const padded = (parts: Part[]): Part[] => (parts.length === 0 ? [] : [{ text: " " }, ...parts, { text: " " }]);
  const rule = (left: Part[], right: Part[]): Line => {
    const head = [{ text: " " }, edge("──"), ...padded(left)];
    const end = [...padded(right), edge("──"), { text: " " }];
    return line([...head, edge("─".repeat(Math.max(0, size - widthOf(head) - widthOf(end)))), ...end], size);
  };
  const text = "notice" in bottom ? bottom.notice : bottom.keys;
  // The rule keeps "──" and one cell of margin at each end.
  const fits = (parts: Part[]) => widthOf(padded(parts)) + 6 <= size;
  if (fits(text)) return ["notice" in bottom ? rule(text, []) : rule([], text)];
  if ("keys" in bottom && bottom.fallbacks.length > 0) return [rule([], bottom.fallbacks.find(fits) ?? short)];
  return [...wrapParts(text, size - 2).map((parts) => line([{ text: " " }, ...parts], size)), rule([], [])];
}
