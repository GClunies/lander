import { useRenderer } from "@opentui/solid";
import { type Accessor, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import type { Config } from "../../core/config/load.ts";
import { landerTheme, systemTheme, type TerminalColors, type Theme } from "./theme.ts";

/** How often the board asks the terminal for its colors. A terminal tells of a switch between light and dark, but not of a switch between two dark themes. */
const askEvery = 2_000;

const sameTheme = (first: Theme, second: Theme) => Object.entries(first).every(([token, color]) => second[token as keyof Theme] === color);

/**
 * The colors of the board for the theme of `config.toml`. With "system", the board asks the terminal for its colors at once and then
 * every 2 seconds, and takes the colors that OpenTUI asks for itself after the terminal tells of a switch between light and dark, so
 * the colors follow each change of the terminal theme with no restart. Colors that the terminal does not report give the built-in theme.
 * `measurePalette` wraps each request for colors and returns its result or rejection.
 */
export function followTheme(name: Accessor<Config["theme"]>, measurePalette: <T>(ask: () => Promise<T>) => Promise<T> = (ask) => ask()): Accessor<Theme> {
  const renderer = useRenderer();
  const [reported, setReported] = createSignal<TerminalColors>();
  createEffect(() => {
    if (name() !== "system") return;
    const ask = () =>
      measurePalette(() => renderer.getPalette({ size: 16 })).then(setReported, () => {
        // A suspended renderer asks no terminal, and the next tick asks again.
      });
    renderer.on("palette", setReported);
    ask();
    const tick = setInterval(() => {
      renderer.clearPaletteCache();
      ask();
    }, askEvery);
    onCleanup(() => {
      clearInterval(tick);
      renderer.off("palette", setReported);
    });
  });
  return createMemo(
    () => {
      const colors = name() === "system" ? reported() : undefined;
      return (colors && systemTheme(colors)) ?? landerTheme;
    },
    landerTheme,
    { equals: sameTheme },
  );
}
