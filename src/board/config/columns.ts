import type { Config } from "../../core/config/load.ts";
import { changeSetting } from "../../core/config/settings.ts";
import { type ColumnName, columnNames, userFile } from "../../core/config/user-file.ts";
import type { Mode } from "../keys.ts";
import { hintParts, type Line, line, pageOf, type Part, popupMarker } from "../lines.ts";
import { headings } from "../list.ts";

/**
 * The choice of the columns of the board: each column in its order, the columns that show, and the place of the selected one in the order.
 * A hidden column keeps its place, so a column that the user hides and shows again is back where it was.
 */
export type ColumnChoice = { order: readonly ColumnName[]; shown: ReadonlySet<ColumnName>; index: number };

const moves: Partial<Record<string, number>> = { j: 1, down: 1, J: 1, k: -1, up: -1, K: -1 };

/** The choice after the key with the name: `enter` shows or hides the selected column, `J` and `K` move it, and `j` and `k` select another one. */
function pressed(choice: ColumnChoice, name: string): ColumnChoice {
  const { order, shown, index } = choice;
  const selected = order.slice(index, index + 1);
  if (name === "return") return { ...choice, shown: shown.symmetricDifference(new Set(selected)) };
  const to = Math.max(0, Math.min(order.length - 1, index + (moves[name] ?? 0)));
  return { ...choice, order: name === "J" || name === "K" ? order.toSpliced(index, 1).toSpliced(to, 0, ...selected) : order, index: to };
}

/** The value of `board.columns` for the choice. */
function shownOf({ order, shown }: ColumnChoice): ColumnName[] {
  return order.filter((name) => shown.has(name));
}

/** The lines of the popup, `size` cells wide and at most `height` lines high: the page of the columns with the selected one, and the keys that change it. */
export function choiceLines({ order, shown, index }: ColumnChoice, size: number, height: number): Line[] {
  const rows = order.map((name, at) => {
    const [mark, color]: [Part, Part["color"]] = shown.has(name) ? [{ text: "✓ ", color: "good" }, "text"] : [{ text: "· ", color: "faint" }, "muted"];
    return line([popupMarker(at === index), mark, { text: headings[name].name, color, bold: at === index }], size, at === index);
  });
  return [...pageOf(rows, index, height - 1), line(hintParts([["enter", "show or hide"], ["J K", "move"]]), size)];
}

/** What the popup needs from the board: `config.toml`, the config after a new read of its files, the mode of the board, and the notice of an error. */
type Context = { configFile: string; config: () => Promise<Config>; mode: () => Mode; setMode: (mode: Mode) => void; fail: (error: Error) => void };

/**
 * The keys of the popup of the columns on the board: `open` shows the columns of `config.toml`, the hidden ones last, and `press` does what
 * the key with the name does. Each change of the shown columns goes to `board.columns` at once, and the board then reads the config again.
 * A save that fails closes the popup and shows its error, and the board keeps its columns.
 */
export function boardColumns({ configFile, config, mode, setMode, fail }: Context) {
  // A save reads the file, changes it, and writes it, and keys can come faster, so each save and each open waits for the save before it.
  let saved: Promise<unknown> = Promise.resolve();
  const save = (columns: readonly ColumnName[]) => {
    const setting = { path: ["board", "columns"], field: userFile.fields.board.fields.columns };
    saved = saved
      .then(() => changeSetting(configFile, setting, JSON.stringify(columns)))
      .then(config)
      .catch((error: Error) => {
        const pane = mode();
        if (pane.kind === "columns") setMode(pane.under);
        fail(error);
      });
  };
  return {
    open() {
      const under = mode();
      if ("under" in under) return;
      saved.then(config).then(({ board: { columns } }) => {
        const hidden = columnNames.filter((name) => !columns.includes(name));
        setMode({ kind: "columns", under, choice: { order: [...columns, ...hidden], shown: new Set(columns), index: 0 } });
      });
    },
    press(pane: Extract<Mode, { kind: "columns" }>, name: string) {
      if (name === "escape") return setMode(pane.under);
      const choice = pressed(pane.choice, name);
      setMode({ ...pane, choice });
      const columns = shownOf(choice);
      if (!Bun.deepEquals(columns, shownOf(pane.choice))) save(columns);
    },
  };
}
