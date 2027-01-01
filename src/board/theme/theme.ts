import type { StyleDefinitionInput } from "@opentui/core";
import { contrast, mix, shade } from "./color.ts";

/** The built-in colors of the board, of the theme "lander". `bg` paints the screen, `raised` the selected line, the preview, and the popup, and `line` and `lineFocus` the borders and rules. */
export const landerTheme = {
  bg: "#282c34",
  raised: "#2f343e",
  line: "#3e4451",
  lineFocus: "#7a8396",
  text: "#d7dae0",
  muted: "#8b929e",
  faint: "#5c6370",
  accent: "#61afef",
  good: "#98c379",
  warn: "#e5c07b",
  bad: "#e06c75",
  orange: "#d19a66",
  purple: "#c678dd",
} as const;

/** The name of a color of the board. */
export type Token = keyof typeof landerTheme;

/** Each color of the board as `#rrggbb`. */
export type Theme = Record<Token, string>;

/** The Markdown colors of the theme, by the group of a highlight, for the editor and the detail pane. */
export function markdownStyles(theme: Theme): Record<string, StyleDefinitionInput> {
  return {
    "markup.heading": { fg: theme.accent, bold: true },
    "markup.strong": { bold: true },
    "markup.italic": { italic: true },
    "markup.strikethrough": { strikethrough: true },
    "markup.raw": { fg: theme.good },
    "markup.link": { fg: theme.accent, underline: true },
    "markup.link.url": { fg: theme.muted, underline: true },
    "markup.list": { fg: theme.warn },
    "markup.quote": { fg: theme.muted, italic: true },
    "punctuation.special": { fg: theme.faint },
    label: { fg: theme.muted },
    keyword: { fg: theme.bad },
    string: { fg: theme.good },
    number: { fg: theme.warn },
    constant: { fg: theme.warn },
    type: { fg: theme.warn },
    function: { fg: theme.accent },
    comment: { fg: theme.faint, italic: true },
  };
}

/** The colors that a terminal reports, each as `#rrggbb` or null: its ANSI colors from 0 to 15, and its default text and background. */
export type TerminalColors = { palette: readonly (string | null)[]; defaultForeground: string | null; defaultBackground: string | null };

/** The least contrast of text on a surface, the WCAG level AA for normal text. */
const readableContrast = 4.5;

/** The share of the way from `bg` to the pole of each surface, in OKLab lightness, close to the steps of the built-in theme. */
const steps = { raised: 0.05, line: 0.14, lineFocus: 0.45 };

/** The ANSI color that each text color comes from. */
const sources = { accent: 4, good: 2, warn: 3, bad: 1, purple: 5, faint: 8 } as const;

/** The share from `passing` toward `failing`, 20 halvings close to where `passes` turns false, on the side where it holds. */
function edge(passes: (share: number) => boolean, passing: number, failing: number): number {
  let [good, bad] = [passing, failing];
  for (let halving = 0; halving < 20; halving++) {
    const middle = (good + bad) / 2;
    if (passes(middle)) good = middle;
    else bad = middle;
  }
  return good;
}

/** The surface `step` of the way from `bg` toward `pole`, or less where the pole would not be readable on it. The pole is readable on `bg` itself. */
function surface(bg: string, pole: string, step: number): string {
  const poleReadable = (share: number) => contrast(shade(bg, pole, share), pole) >= readableContrast;
  return shade(bg, pole, poleReadable(step) ? step : edge(poleReadable, 0, step));
}

/** The color itself when it is readable on each surface, and else the color with the least shift of its lightness toward the pole that makes it readable. The pole itself is readable. */
function readable(color: string, surfaces: string[], pole: string): string {
  const passes = (candidate: string) => surfaces.every((on) => contrast(candidate, on) >= readableContrast);
  if (passes(color)) return color;
  return shade(color, pole, edge((share) => passes(shade(color, pole, share)), 1, 0));
}

/**
 * The colors of the board for the theme "system", from the colors that the terminal reports: `bg` and `text` are its background and
 * its text color, and the other colors come from its ANSI colors. Each text color has a contrast of at least 4.5:1 on `bg`, `raised`,
 * and `line`, the surfaces that text is drawn on, so a text color moves toward white or black, whichever is further from `bg`, until it
 * is readable. An ANSI color that the terminal does not report gives way to the built-in color. Undefined when the terminal reports no
 * background or no text color.
 */
export function systemTheme(colors: TerminalColors): Theme | undefined {
  const { defaultBackground: bg, defaultForeground: fg } = colors;
  if (bg === null || fg === null) return undefined;
  const pole = contrast(bg, "#ffffff") >= contrast(bg, "#000000") ? "#ffffff" : "#000000";
  const raised = surface(bg, pole, steps.raised);
  const line = surface(bg, pole, steps.line);
  const surfaces = [bg, raised, line];
  const ansi = (token: keyof typeof sources) => colors.palette[sources[token]] ?? landerTheme[token];
  const fromAnsi = (token: keyof typeof sources) => readable(ansi(token), surfaces, pole);
  const text = readable(fg, surfaces, pole);
  const faint = fromAnsi("faint");
  return {
    bg,
    raised,
    line,
    lineFocus: shade(bg, pole, steps.lineFocus),
    text,
    muted: readable(mix(faint, text, 0.5), surfaces, pole),
    faint,
    accent: fromAnsi("accent"),
    good: fromAnsi("good"),
    warn: fromAnsi("warn"),
    bad: fromAnsi("bad"),
    // ANSI has no orange.
    orange: readable(mix(ansi("bad"), ansi("warn"), 0.5), surfaces, pole),
    purple: fromAnsi("purple"),
  };
}
