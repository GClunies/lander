import { expect, test } from "bun:test";
import type { SimpleHighlight } from "@opentui/core";
import { savedText, spansOf } from "../../src/board/editor/text.ts";

test("a save writes the typed text, with CRLF again when each line break of the start text is CRLF, with LF when the start mixes them or has none, and the start text when nothing changed", () => {
  expect(savedText("One\r\nTwo\r\n", "One\nTwo\nThree\n")).toBe("One\r\nTwo\r\nThree\r\n");
  expect(savedText("One\r\nTwo\n", "One\nTwo\nx")).toBe("One\nTwo\nx");
  expect(savedText("One\rTwo", "One\nTwo!")).toBe("One\nTwo!");
  expect(savedText("One", "One\nTwo")).toBe("One\nTwo");
  expect(savedText("", "  tab\tand é\n")).toBe("  tab\tand é\n");
  expect(savedText("One\r\nTwo\nThree\rFour", "One\nTwo\nThree\nFour")).toBe("One\r\nTwo\nThree\rFour");
});

test("a highlight of the whole text becomes one span on each line that it covers, in the cells of that line, and an injected highlight wins over its block", () => {
  const text = "# Title\nsome `code` 日本 **bold**\nend";
  const highlights: SimpleHighlight[] = [
    [0, 7, "markup.heading.1"],
    [13, 19, "markup.raw", { isInjection: true }],
    [5, 31, "markup.strong"],
  ];
  // A wide character takes two cells, as the editor draws it.
  const spans = spansOf(text, highlights, (slice) => Bun.stringWidth(slice));
  expect(spans).toEqual([
    { row: 0, start: 0, end: 7, group: "markup.heading.1", priority: 1 },
    { row: 1, start: 5, end: 11, group: "markup.raw", priority: 2 },
    { row: 0, start: 5, end: 7, group: "markup.strong", priority: 1 },
    { row: 1, start: 0, end: 25, group: "markup.strong", priority: 1 },
  ]);
  // The newline at the end of a line gives no empty span on the next line.
  expect(spansOf("a\nb", [[0, 2, "markup.list"]], (slice) => slice.length)).toEqual([{ row: 0, start: 0, end: 1, group: "markup.list", priority: 1 }]);
});

test("the spans of many highlights on one long line measure each character of the line once, so a long pasted line does not block the typing", () => {
  const text = "`a` *b* ".repeat(5000);
  const highlights: SimpleHighlight[] = Array.from({ length: 10_000 }, (_, at) => [at * 4, at * 4 + 3, at % 2 === 0 ? "markup.raw" : "markup.italic"]);
  let measured = 0;
  const spans = spansOf(text, highlights, (slice) => {
    measured += slice.length;
    return slice.length;
  });
  expect(spans.at(-1)).toEqual({ row: 0, start: 39_996, end: 39_999, group: "markup.italic", priority: 1 });
  expect(measured).toBeLessThanOrEqual(text.length);
});
