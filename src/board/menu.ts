import type { Setting } from "../core/config/settings.ts";
import { type Line, line, type Part, textLine, wrap } from "./lines.ts";

/** A change of the selected key: the list of its values with the selected one, or the text that the user types. */
type Change = { kind: "list"; option: number } | { kind: "text"; text: string };

/** The config menu: the keys of `config.toml`, the selected key, its change, and the error of the loader for the last change. */
export type Menu = { settings: Setting[]; index: number; change: Change | undefined; error: string };

/** What a key does in the menu: it gives the next menu, closes the menu, or saves a text for a key. */
type Press = { kind: "menu"; menu: Menu } | { kind: "close" } | { kind: "save"; setting: Setting; text: string };

const moves: Partial<Record<string, number>> = { j: 1, down: 1, k: -1, up: -1 };

function within(index: number, count: number): number {
  return Math.max(0, Math.min(count - 1, index));
}

/** What the key with the name does in the menu. `typed` gives the text after the key in the text input. */
export function pressMenu(menu: Menu, name: string, typed: (text: string) => string): Press {
  const { change } = menu;
  const setting = menu.settings[menu.index];
  const move = moves[name];
  const next = (changed: Partial<Menu>): Press => ({ kind: "menu", menu: { ...menu, ...changed } });
  if (name === "escape") return change === undefined ? { kind: "close" } : next({ change: undefined, error: "" });
  if (setting === undefined) return next({});
  if (change?.kind === "text") {
    return name === "return" ? { kind: "save", setting, text: change.text } : next({ change: { kind: "text", text: typed(change.text) } });
  }
  if (change?.kind === "list") {
    if (name === "return") return { kind: "save", setting, text: setting.options[change.option] ?? "" };
    return next(move === undefined ? {} : { change: { kind: "list", option: within(change.option + move, setting.options.length) } });
  }
  if (name !== "return") return next(move === undefined ? {} : { index: within(menu.index + move, menu.settings.length) });
  const option = Math.max(0, setting.options.indexOf(setting.text));
  return next({ change: setting.options.length > 0 ? { kind: "list", option } : { kind: "text", text: setting.text } });
}

/** The title of the menu, with the key that the user changes. */
export function menuTitle(menu: Menu): string {
  const setting = menu.settings[menu.index];
  return menu.change === undefined || setting === undefined ? " Config " : ` Config › ${setting.key} `;
}

/** The keys of the menu, for the footer of the board. */
export function menuFooter(menu: Menu): string {
  if (menu.change?.kind === "text") return "enter save · esc back";
  if (menu.change?.kind === "list") return "j k move · enter save · esc back";
  return "j k move · enter change · esc close";
}

/** The lines of the text, broken at spaces, and inside a word that is wider than the line. */
function broken(text: string, size: number): string[] {
  return wrap(text, size).flatMap((part) => part.match(new RegExp(`.{1,${Math.max(1, size)}}`, "gu")) ?? [""]);
}

function valueText(text: string): string {
  return text === "" ? "default" : text;
}

function valuePart(setting: Setting): Part {
  if (setting.text === "") return { text: "default", color: "dim" };
  return setting.isDefault ? { text: `${setting.text} · default`, color: "dim" } : { text: setting.text };
}

/** The lines of the list of keys, of the list of values, or of the text input, and the line that is selected. */
function rowsOf(menu: Menu, setting: Setting, size: number): { rows: Line[]; selected: number } {
  const marker = (selected: boolean) => (selected ? "▸ " : "  ");
  const { change } = menu;
  if (change?.kind === "text") return { rows: [textLine(`${change.text}▏`, size)], selected: 0 };
  if (change?.kind === "list") {
    const rows = setting.options.map((option, at) => {
      const text = `${marker(at === change.option)}${option === setting.text ? "● " : "  "}${valueText(option)}`;
      return line([{ text }], size, at === change.option);
    });
    return { rows, selected: change.option };
  }
  const width = Math.max(...menu.settings.map(({ key }) => key.length));
  const rows = menu.settings.map((s, at) => line([{ text: `${marker(at === menu.index)}${s.key.padEnd(width)}  ` }, valuePart(s)], size, at === menu.index));
  return { rows, selected: menu.index };
}

/** The lines of the menu, `size` cells wide and at most `height` lines high: the rows, the correct form of the selected key, and the error of the loader. */
export function menuLines(menu: Menu, size: number, height: number): Line[] {
  const setting = menu.settings[menu.index];
  const error = menu.error === "" ? [] : broken(menu.error, size).map((text) => textLine(text, size, "bad"));
  if (setting === undefined) return error;
  const notes = [textLine("", size), ...broken(setting.field.form, size).map((text) => textLine(text, size, "dim")), ...error];
  const { rows, selected } = rowsOf(menu, setting, size);
  const room = Math.max(1, height - notes.length);
  const top = Math.floor(selected / room) * room;
  return [...rows.slice(top, top + room), ...notes];
}
