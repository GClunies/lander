import type { useKeyboard } from "@opentui/solid";
import { hintParts, type Part } from "./lines.ts";
import { type Menu, menuKeys } from "./menu.ts";
import { type Setup, setupKeys } from "./setup/flow.ts";
import type { Token } from "./theme.ts";
import type { Item } from "./tree.ts";

/** A key that the board reads, as OpenTUI gives it. */
export type Key = Parameters<Parameters<typeof useKeyboard>[0]>[0];

/** The detail pane shows an Issue, a Project, or the last texts of a mission. */
type Pane = { kind: "list" } | { kind: "filter" } | { kind: "detail"; target: { kind: "issue" | "project" | "texts"; id: number }; offset: number };
/** What the board shows and how it reads keys. The help, the config menu, the chat, and a question go back to the pane under them. `y` answers yes to the question. */
export type Mode =
  | Pane
  | { kind: "help"; under: Pane; offset: number }
  | { kind: "config"; under: Pane; menu: Menu }
  | { kind: "chat"; under: Pane }
  | { kind: "question"; under: Pane; text: string; yes: () => void };
/** A text in place of the keys, until the next key, for example the result of a mission start. */
export type Notice = { text: string; color?: Token };

/** The name of a key, with a capital letter for shift and a letter, for example "R", and "shift+return" for shift and enter. */
export function nameOf(key: Key): string {
  if (key.shift && key.name === "return") return "shift+return";
  return key.shift && /^[a-z]$/.test(key.name) ? key.name.toUpperCase() : key.name;
}

/** The text after a key of a text input: backspace removes the last character, and a key with one character adds it. */
export function edited(text: string, key: Key): string {
  if (key.name === "backspace") return text.slice(0, -1);
  if (!key.ctrl && !key.meta && [...key.sequence].length === 1 && key.sequence >= " ") return text + key.sequence;
  return text;
}

/** What the keys of the board depend on: the mode, the notice, the setup that runs, the filter, whether landed Issues show, and the kind of the selected line. */
type View = { mode: Mode; notice: Notice | undefined; setup: Setup | undefined; filter: string; landed: boolean; selected: Item["kind"] | undefined };

/** The keys of the mode for the bottom of the board, or the notice until the next key. The filter, the config menu, and a question keep their keys. */
export function keysOf({ mode, notice, setup, filter, landed, selected }: View): Part[] {
  if (notice !== undefined && mode.kind !== "filter" && mode.kind !== "config" && mode.kind !== "question") return [{ text: notice.text, color: notice.color ?? "text" }];
  switch (mode.kind) {
    case "filter":
      return [{ text: `/${filter}▏`, color: "accent" }, { text: "  " }, ...hintParts([["enter", "keep"], ["esc", "clear"]])];
    case "help":
      return hintParts([["j k", "scroll"], ["other key", "close"], ["q", "quit"]]);
    case "config":
      return hintParts(menuKeys(mode.menu));
    case "chat":
      return hintParts(setup === undefined ? [["enter", "ask"], ["tab", "back to the board"]] : setupKeys(setup));
    case "question":
      return [{ text: mode.text, color: "warn" }, { text: "  " }, ...hintParts([["y", "yes"], ["other key", "no"]])];
    case "detail":
      return hintParts([["j k", "scroll"], ["esc", "close"], ["?", "all keys"], ["q", "quit"]]);
    case "list":
      if (filter !== "") return [{ text: `/${filter}`, color: "accent" }, { text: "  " }, ...hintParts([["esc", "clear"], ["?", "all keys"], ["q", "quit"]])];
      if (selected === "review") return hintParts([["⇧enter", "review"], ["t", "tab"], ["y", "post"], ["s", "skip"], ["?", "all keys"], ["q", "quit"]]);
      if (selected === "hand") return hintParts([["t", "tab"], ["y", "post"], ["s", "end"], ["?", "all keys"], ["q", "quit"]]);
      return hintParts([["enter", "open"], ["/", "filter"], ["d", `${landed ? "hide" : "show"} landed`], ["?", "all keys"], ["q", "quit"]]);
  }
}
