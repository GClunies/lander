import type { SimpleHighlight } from "@opentui/core";

/**
 * The text that a save of the editor writes, from the text that the editor shows, which has a newline for each line break, as the
 * editor turns each CRLF and each lone CR into one. A text that shows as the start text shows is the start text, so a session with no
 * change keeps each line break of its start. Else a start text with at least one line break, each of them CRLF, gets its CRLF back, and
 * each other text keeps its newlines.
 */
export function savedText(start: string, shown: string): string {
  if (shown === start.replaceAll(/\r\n?/g, "\n")) return start;
  const breaks = start.match(/\r\n|\r|\n/g) ?? [];
  return breaks.length > 0 && breaks.every((lineBreak) => lineBreak === "\r\n") ? shown.replaceAll("\n", "\r\n") : shown;
}

/**
 * A highlight on one line of the editor: its line, its first cell and the cell after its end in that line, its group, for example
 * `markup.heading.1`, and its priority. An injected highlight, such as inline Markdown or the language of a fenced block, wins over the
 * highlight of the block around it.
 */
export type Span = { row: number; start: number; end: number; group: string; priority: number };

/**
 * The spans of the highlights of `text`, which come as UTF-16 indexes of the whole text, one span for each line that a highlight covers.
 * `measure` gives the cells of a text on one line as the editor draws it, so a wide character or a tab counts as the editor counts it.
 * Each part of a line between two ends of highlights is measured once, and the cells of an end are the sum of the parts before it, so
 * the cost grows with the length of the text and not with the count of highlights on a long line.
 */
export function spansOf(text: string, highlights: SimpleHighlight[], measure: (text: string) => number): Span[] {
  const starts = [0];
  for (let at = text.indexOf("\n"); at !== -1; at = text.indexOf("\n", at + 1)) starts.push(at + 1);
  const rowOf = (index: number) => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if ((starts[middle] ?? 0) <= index) low = middle;
      else high = middle - 1;
    }
    return low;
  };
  const lineStart = (row: number) => starts[row] ?? text.length;
  const lineEnd = (row: number) => (row + 1 < starts.length ? lineStart(row + 1) - 1 : text.length);
  // The part of each highlight on each line that it covers, as indexes of the whole text within that line.
  const pieces = highlights.flatMap(([from, to, group, meta]) => {
    const first = rowOf(from);
    const last = rowOf(Math.max(from, to - 1));
    const priority = meta?.isInjection === true ? 2 : 1;
    return Array.from({ length: last - first + 1 }, (_, step) => {
      const row = first + step;
      return { row, from: row === first ? from : lineStart(row), to: Math.min(row === last ? to : lineEnd(row), lineEnd(row)), group, priority };
    });
  });
  // An index within a line belongs to that line only, so one map holds the cell of each end of each line.
  const cells = new Map<number, number>();
  let line = -1;
  let cell = 0;
  let measured = 0;
  for (const index of [...new Set(pieces.flatMap(({ from, to }) => [from, to]))].toSorted((a, b) => a - b)) {
    const at = rowOf(index);
    if (at !== line) [line, cell, measured] = [at, 0, lineStart(at)];
    cell += measure(text.slice(measured, index));
    measured = index;
    cells.set(index, cell);
  }
  return pieces.flatMap(({ row, from, to, group, priority }): Span[] => {
    const start = cells.get(from) ?? 0;
    const end = cells.get(to) ?? 0;
    return end > start ? [{ row, start, end, group, priority }] : [];
  });
}
