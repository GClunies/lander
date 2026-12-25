import type { Database } from "bun:sqlite";
import { ConfigError } from "../core/config/field.ts";
import type { Config } from "../core/config/load.ts";
import { changeSetting, readSettings, type Setting } from "../core/config/settings.ts";
import { clearRepoYes, readRepoYeses, type RepoYes } from "../core/merge.ts";
import type { Mode } from "./keys.ts";
import { broken, type Hint, type Line, line, type Part } from "./lines.ts";

/** A change of the selected row: the list of its values with the selected one, or the text that the user types. */
type Change = { kind: "list"; option: number } | { kind: "text"; text: string };

/**
 * The config menu: the keys of `config.toml`, then each stored yes for every PR of a Repo, the selected row, its change, and the error of
 * the loader for the last change.
 */
export type Menu = { settings: Setting[]; yeses: RepoYes[]; index: number; change: Change | undefined; error: string };

/** What a key does in the menu: it gives the next menu, closes the menu, saves a text for a key, or clears the yes for every PR of a Repo. */
type Press = { kind: "menu"; menu: Menu } | { kind: "close" } | { kind: "save"; setting: Setting; text: string } | { kind: "clear"; repo: string };

/** A row of the menu: a key of `config.toml`, or a stored yes for every PR of a Repo, which the menu can only clear. */
type Row = { kind: "setting"; setting: Setting } | { kind: "yes"; yes: RepoYes };

/** What the menu shows of a row: its key, its value, the values of its list, its current value, and the note under it. */
type View = { key: string; value: Part; options: string[]; current: string; note: string };

const moves: Partial<Record<string, number>> = { j: 1, down: 1, k: -1, up: -1 };

/** The option of a yes row that deletes the yes. */
const clear = "clear";

function within(index: number, count: number): number {
  return Math.max(0, Math.min(count - 1, index));
}

function rowsOf(menu: Menu): Row[] {
  return [...menu.settings.map((setting): Row => ({ kind: "setting", setting })), ...menu.yeses.map((yes): Row => ({ kind: "yes", yes }))];
}

function valuePart(setting: Setting): Part {
  if (setting.text === "") return { text: "default", color: "muted" };
  return setting.isDefault ? { text: `${setting.text} · default`, color: "muted" } : { text: setting.text };
}

function viewOf(row: Row): View {
  if (row.kind === "setting") {
    const { setting } = row;
    return { key: setting.key, value: valuePart(setting), options: setting.options, current: setting.text, note: setting.field.form };
  }
  const { repo, ignoredBy } = row.yes;
  const said = `a yes for every PR of the Repo ${repo}, from an agent tab.`;
  if (ignoredBy === undefined) {
    const current = "auto · every PR of this Repo";
    return { key: `merge answer of ${repo}`, value: { text: current }, options: [current, clear], current, note: `${said} ${clear} removes it, so the agents of the Repo ask again` };
  }
  const { source, mode } = ignoredBy;
  const current = `ignored: ${source} sets ${mode}`;
  return {
    key: `merge answer of ${repo}`,
    value: { text: current, color: "muted" },
    options: [current, clear],
    current,
    note: `${said} ${source} sets the merge gate of the Repo to ${mode}, and that decides in place of the yes. ${clear} only removes the kept yes`,
  };
}

/** What `enter` on the value does: it saves the text for a key, clears a yes, or goes back to the rows for the current value of a yes. */
function chosen(menu: Menu, row: Row, text: string): Press {
  if (row.kind === "setting") return { kind: "save", setting: row.setting, text };
  return text === clear ? { kind: "clear", repo: row.yes.repo } : { kind: "menu", menu: { ...menu, change: undefined } };
}

/** What the key with the name does in the menu. `typed` gives the text after the key in the text input. */
function pressMenu(menu: Menu, name: string, typed: (text: string) => string): Press {
  const { change } = menu;
  const rows = rowsOf(menu);
  const row = rows[menu.index];
  const move = moves[name];
  const next = (changed: Partial<Menu>): Press => ({ kind: "menu", menu: { ...menu, ...changed } });
  if (name === "escape") return change === undefined ? { kind: "close" } : next({ change: undefined, error: "" });
  if (row === undefined) return next({});
  const { options, current } = viewOf(row);
  if (change?.kind === "text") {
    return name === "return" ? chosen(menu, row, change.text) : next({ change: { kind: "text", text: typed(change.text) } });
  }
  if (change?.kind === "list") {
    if (name === "return") return chosen(menu, row, options[change.option] ?? "");
    return next(move === undefined ? {} : { change: { kind: "list", option: within(change.option + move, options.length) } });
  }
  if (name !== "return") return next(move === undefined ? {} : { index: within(menu.index + move, rows.length) });
  const option = Math.max(0, options.indexOf(current));
  return next({ change: options.length > 0 ? { kind: "list", option } : { kind: "text", text: current } });
}

/** The menu with the rows that the board read again and the error of their read, with no change, and with the selection on a row that is still there. */
function menuWith(menu: Menu, rows: Pick<Menu, "settings" | "yeses" | "error">): Menu {
  const updated = { ...menu, ...rows, change: undefined };
  return { ...updated, index: within(menu.index, rowsOf(updated).length) };
}

/** The title of the menu, with the row that the user changes. */
export function menuTitle(menu: Menu): string {
  const row = rowsOf(menu)[menu.index];
  return menu.change === undefined || row === undefined ? " Config " : ` Config › ${viewOf(row).key} `;
}

/** The keys of the menu, for the bottom line of the board. `enter` in the list of a yes row clears the yes or goes back, so it saves nothing. */
export function menuKeys(menu: Menu): Hint[] {
  if (menu.change?.kind === "text") return [["enter", "save"], ["esc", "back"]];
  if (menu.change?.kind === "list") return [["j k", "move"], ["enter", rowsOf(menu)[menu.index]?.kind === "yes" ? "choose" : "save"], ["esc", "back"]];
  return [["j k", "move"], ["enter", "change"], ["esc", "close"]];
}

function valueText(text: string): string {
  return text === "" ? "default" : text;
}

/** The lines of the list of rows, of the list of values, or of the text input, and the line that is selected. */
function linesOf(menu: Menu, view: View, size: number): { rows: Line[]; selected: number } {
  const marker = (selected: boolean): Part => (selected ? { text: "› ", color: "accent", bold: true } : { text: "  " });
  const { change } = menu;
  if (change?.kind === "text") return { rows: [line([{ text: `${change.text}▏` }], size)], selected: 0 };
  if (change?.kind === "list") {
    const rows = view.options.map((option, at) => {
      const current: Part = option === view.current ? { text: "● ", color: "accent" } : { text: "  " };
      return line([marker(at === change.option), current, { text: valueText(option), bold: at === change.option }], size, at === change.option);
    });
    return { rows, selected: change.option };
  }
  // The column of the keys is as wide as the longest key of config.toml, so the long key of a yes row does not cut the values of the keys.
  const width = Math.max(0, ...menu.settings.map(({ key }) => key.length));
  const rows = rowsOf(menu)
    .map(viewOf)
    .map(({ key, value }, at) => line([marker(at === menu.index), { text: `${key.padEnd(width)}  `, bold: at === menu.index }, value], size, at === menu.index));
  return { rows, selected: menu.index };
}

/** The lines of the menu, `size` cells wide and at most `height` lines high: the rows, the note of the selected row, and the error of the loader. */
export function menuLines(menu: Menu, size: number, height: number): Line[] {
  const row = rowsOf(menu)[menu.index];
  const error = menu.error === "" ? [] : broken(menu.error, size).map((text) => line([{ text, color: "bad" }], size));
  if (row === undefined) return error;
  const view = viewOf(row);
  const notes = [line([], size), ...broken(view.note, size).map((text) => line([{ text, color: "muted" }], size)), ...error];
  const { rows, selected } = linesOf(menu, view, size);
  const room = Math.max(1, height - notes.length);
  const top = Math.floor(selected / room) * room;
  return [...rows.slice(top, top + room), ...notes];
}

/**
 * What the config menu needs from the board: the database, `config.toml`, the config after a new read of its files, because a file that
 * sets the merge gate wins over a stored yes, the read of the rows of the board after a write of the menu to the database, and the mode
 * of the board.
 */
type Context = { db: Database; configFile: string; config: () => Promise<Config>; reload: () => void; mode: () => Mode; setMode: (mode: Mode) => void };

/**
 * The keys of the config menu on the board: `open` reads `config.toml` and the stored yeses, and `press` does what a key does in the
 * menu, with the name of the key and the text after it in the text input. A save writes `config.toml`, and a clear deletes a yes and
 * reads the rows of the board again, because a yes decides the state of the agent of a mergeable PR. A `config.toml` that fails its
 * check gives no keys and its error, and the yeses still show with the last config that loaded, so the user can clear one.
 */
export function boardMenu({ db, configFile, config, reload, mode, setMode }: Context) {
  const show = (menu: Menu) => {
    const pane = mode();
    if (pane.kind === "config") setMode({ ...pane, menu });
  };
  const yeses = async () => readRepoYeses(db, await config());
  const refused = (error: unknown) => {
    if (!(error instanceof ConfigError)) throw error;
    return error.message;
  };
  const rows = async (): Promise<Pick<Menu, "settings" | "yeses" | "error">> => {
    const [settings, read] = await Promise.all([
      readSettings(configFile).then(
        (settings) => ({ settings, error: "" }),
        (error: unknown) => ({ settings: [], error: refused(error) }),
      ),
      yeses(),
    ]);
    return { ...settings, yeses: read };
  };
  return {
    open() {
      const under = mode();
      if ("under" in under) return;
      rows().then((read) => setMode({ kind: "config", under, menu: { index: 0, change: undefined, ...read } }));
    },
    press(pane: Extract<Mode, { kind: "config" }>, name: string, typed: (text: string) => string) {
      const press = pressMenu(pane.menu, name, typed);
      if (press.kind === "close") setMode(pane.under);
      if (press.kind === "menu") show(press.menu);
      if (press.kind === "save") {
        changeSetting(configFile, press.setting, press.text).then(
          async (settings) => show(menuWith(pane.menu, { settings, yeses: await yeses(), error: "" })),
          (error: unknown) => show({ ...pane.menu, error: refused(error) }),
        );
      }
      if (press.kind === "clear") {
        clearRepoYes(db, press.repo);
        reload();
        rows().then((read) => show(menuWith(pane.menu, read)));
      }
    },
  };
}
