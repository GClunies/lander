import { expect, test } from "bun:test";
import * as fc from "fast-check";
import { landerTheme, systemTheme, type TerminalColors, type Theme } from "../../src/board/theme/theme.ts";

/** The WCAG contrast ratio, written apart from the board so that it checks the board. */
function contrast(first: string, second: string): number {
  const luminance = (hex: string) =>
    [1, 3, 5]
      .map((at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255)
      .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
      .reduce((sum, c, at) => sum + c * [0.2126, 0.7152, 0.0722][at]!, 0);
  const [x, y] = [luminance(first), luminance(second)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

const textTokens = ["text", "muted", "faint", "accent", "good", "warn", "bad", "orange", "purple"] as const;
const surfaces = ["bg", "raised", "line"] as const;

/** Each text color with each surface where its contrast is under 4.5:1. */
const unreadable = (theme: Theme) =>
  textTokens.flatMap((token) => surfaces.filter((on) => contrast(theme[token], theme[on]) < 4.5).map((on) => `${token} ${theme[token]} on ${on} ${theme[on]}`));

const hex = fc.integer({ min: 0, max: 0xffffff }).map((n) => `#${n.toString(16).padStart(6, "0")}`);
const colors: fc.Arbitrary<TerminalColors> = fc.record({
  defaultBackground: hex,
  defaultForeground: hex,
  palette: fc.array(fc.option(hex, { nil: null }), { minLength: 16, maxLength: 16 }),
});

const roseMoon: TerminalColors = {
  defaultBackground: "#232136",
  defaultForeground: "#e0def4",
  palette: ["#393552", "#eb6f92", "#3e8fb0", "#f6c177", "#9ccfd8", "#c4a7e7", "#ea9a97", "#e0def4", "#6e6a86", "#eb6f92", "#3e8fb0", "#f6c177", "#9ccfd8", "#c4a7e7", "#ea9a97", "#e0def4"],
};
const rexLight: TerminalColors = {
  defaultBackground: "#ffffff",
  defaultForeground: "#1f2328",
  palette: ["#24292f", "#cf222e", "#116329", "#4d2d00", "#0969da", "#8250df", "#1b7c83", "#6e7781", "#57606a", "#a40e26", "#1a7f37", "#633c01", "#218bff", "#a475f9", "#3192aa", "#8c959f"],
};

test("the system theme keeps the background of the terminal, keeps its text color when it is readable, and makes each text color readable on each surface", () => {
  fc.assert(
    fc.property(colors, (reported) => {
      const theme = systemTheme(reported);
      expect(theme?.bg).toBe(reported.defaultBackground ?? "");
      if (theme === undefined) return;
      expect(unreadable(theme)).toEqual([]);
      const fg = reported.defaultForeground ?? "";
      if (surfaces.every((on) => contrast(fg, theme[on]) >= 4.5)) expect(theme.text).toBe(fg);
    }),
    { numRuns: 2000 },
  );
});

test("with no background or no text color from the terminal, the system theme gives way to the built-in theme", () => {
  fc.assert(
    fc.property(colors, fc.constantFrom("defaultBackground", "defaultForeground"), (reported, missing) => {
      expect(systemTheme({ ...reported, [missing]: null })).toBeUndefined();
    }),
  );
});

/** The system theme of the colors, which the test expects to exist. */
function derived(reported: TerminalColors): Theme {
  const theme = systemTheme(reported);
  if (theme === undefined) throw new Error("The system theme gave way to the built-in theme.");
  return theme;
}

test("Rose Pine Moon gives its background, its text, and each ANSI color that is readable, and each text color is readable", () => {
  const theme = derived(roseMoon);
  expect(theme).toMatchObject({ bg: "#232136", text: "#e0def4", accent: "#9ccfd8", warn: "#f6c177", orange: "#f29a88", purple: "#c4a7e7" });
  expect(unreadable(theme)).toEqual([]);
});

const readablePalette: (string | null)[] = ["#3a3a3a", "#ff7a7a", "#7aff8a", "#ffe07a", "#7ab8ff", "#e07aff", "#7affee", "#dddddd", "#b0b0b0", "#ff9a9a", "#9aff9a", "#fff09a", "#9ad0ff", "#f09aff", "#9afff0", "#ffffff"];
const readableColors: TerminalColors = { defaultBackground: "#101418", defaultForeground: "#f0f0f0", palette: readablePalette };

test("each readable ANSI color gives its own text color: 4 the accent, 2 good, 3 warn, 1 bad, 5 purple, and 8 faint, and orange is half way from 1 to 3", () => {
  const [, bad, good, warn, accent, purple, , , faint] = readablePalette;
  // The library coloraide gives this orange for the mix of #ff7a7a and #ffe07a in OKLab, with its chroma reduced to fit sRGB.
  expect(derived(readableColors)).toMatchObject({ accent, good, warn, bad, purple, faint, orange: "#ffb080" });
});

test("with no ANSI color 5 from the terminal, purple gives way to the built-in #c678dd", () => {
  expect(derived({ ...readableColors, palette: readablePalette.with(5, null) }).purple).toBe("#c678dd");
});

test("orange and purple of the built-in theme have the contrast of text on the background, and of a symbol on the raised surface and on the line", () => {
  for (const token of ["orange", "purple"] as const) {
    expect(contrast(landerTheme[token], landerTheme.bg)).toBeGreaterThanOrEqual(4.5);
    for (const on of ["raised", "line"] as const) expect(contrast(landerTheme[token], landerTheme[on])).toBeGreaterThanOrEqual(3);
  }
});

test("a light terminal theme gives a light board with each text color readable", () => {
  const theme = derived(rexLight);
  expect(theme).toMatchObject({ bg: "#ffffff", text: "#1f2328", good: "#116329", warn: "#4d2d00", orange: "#8c3017" });
  // Purple is ANSI 5, #8250df, made darker: blue is still its strongest channel and green its weakest, which ANSI 4, a blue, does not have.
  const [red = 0, green = 0, blue = 0] = [1, 3, 5].map((at) => Number.parseInt(theme.purple.slice(at, at + 2), 16));
  expect([blue > red, red > green]).toEqual([true, true]);
  expect(unreadable(theme)).toEqual([]);
});
