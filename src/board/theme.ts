/** Each color of the board. `bg` paints the screen, `raised` the selected line, the preview, and the popup, and `line` and `lineFocus` the borders and rules. */
export const theme = {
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
} as const;

/** The name of a color of the board. */
export type Token = keyof typeof theme;
