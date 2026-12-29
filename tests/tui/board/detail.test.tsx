import { expect, test } from "bun:test";
import { RGBA, TextAttributes } from "@opentui/core";
import { testRender } from "@opentui/solid";
import { createSignal, Show } from "solid-js";
import { DetailPane } from "../../../src/board/pane/detail.tsx";
import { textLine } from "../../../src/board/lines.ts";
import type { Section } from "../../../src/board/pane/panes.ts";
import { Colors } from "../../../src/board/rows.tsx";
import { landerTheme, type Theme } from "../../../src/board/theme/theme.ts";
import { board, github, select } from "./scene.tsx";

const light: Theme = { ...landerTheme, bg: "#ffffff", text: "#202020", accent: "#0050a0", bad: "#a00020" };

test("the Markdown of the detail pane follows a switch of the theme, also in its fenced code, and the pane closes after the switch", async () => {
  const [theme, setTheme] = createSignal<Theme>(landerTheme);
  const [open, setOpen] = createSignal(true);
  const sections: Section[] = [
    { kind: "lines", lines: [textLine("Body", 40, "muted", true)] },
    { kind: "markdown", text: "## Plan\n\n```ts\nconst sent = true;\n```" },
  ];
  await using setup = await testRender(
    () => (
      <Colors.Provider value={theme}>
        <Show when={open()}>
          <DetailPane sections={sections} field={undefined} visible ref={() => undefined} />
        </Show>
      </Colors.Provider>
    ),
    { width: 40, height: 10 },
  );
  /** The text color of the first span of line `y` that holds `text`. */
  const colorOf = (y: number, text: string) => setup.captureSpans().lines[y]?.spans.find((span) => span.text.includes(text))?.fg;
  /** Draws frames until the keyword of the fenced code has the color `bad` of the theme, which the tree-sitter client gives a moment later. */
  const highlighted = async (shown: Theme) => {
    for (const deadline = Date.now() + 5000; colorOf(3, "const")?.equals(RGBA.fromHex(shown.bad)) !== true; await Bun.sleep(20)) {
      if (Date.now() > deadline) throw new Error(`The fenced code has no highlight:\n${setup.captureCharFrame()}`);
      await setup.renderOnce();
    }
  };
  await highlighted(landerTheme);
  expect(setup.captureCharFrame().split("\n").slice(0, 4).map((line) => line.trimEnd())).toEqual([" Body", "  Plan", "", "  const sent = true;"]);
  expect(colorOf(1, "Plan")?.equals(RGBA.fromHex(landerTheme.accent))).toBe(true);

  setTheme(light);
  await highlighted(light);
  expect(colorOf(1, "Plan")?.equals(RGBA.fromHex(light.accent))).toBe(true);

  setOpen(false);
  await setup.renderOnce();
  expect(setup.captureCharFrame().trim()).toBe("");
});

test("the Markdown of the detail pane draws a table cell and fenced code with no language in the text color of a light theme, and a header cell in the bold accent of a heading", async () => {
  const sections: Section[] = [{ kind: "markdown", text: "| *First* |\n| --- |\n| cell |\n\n```\nplain code\n```" }];
  await using setup = await testRender(
    () => (
      <Colors.Provider value={() => light}>
        <DetailPane sections={sections} field={undefined} visible ref={() => undefined} />
      </Colors.Provider>
    ),
    { width: 40, height: 12 },
  );
  await setup.renderOnce();
  /** The first span that holds `text`. */
  const spanOf = (text: string) => setup.captureSpans().lines.flatMap((line) => line.spans).find((span) => span.text.includes(text));
  expect(spanOf("cell")?.fg.equals(RGBA.fromHex(light.text))).toBe(true);
  expect(spanOf("plain code")?.fg.equals(RGBA.fromHex(light.text))).toBe(true);
  expect(spanOf("First")?.fg.equals(RGBA.fromHex(light.accent))).toBe(true);
  expect((spanOf("First")?.attributes ?? 0) & TextAttributes.BOLD).toBe(TextAttributes.BOLD);
});

test("the detail pane keeps its scroll under the help and under the editor, which each take its whole place, and a wheel turn over the header scrolls it", async () => {
  using shown = await board({ height: 17 });
  const { setup, waitFor } = shown;
  select(shown, github);
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines[3] === " › Projects    Billing");
  // The body is the field that enter opens in the editor.
  for (let step = 0; step < 3; step += 1) setup.mockInput.pressTab();
  await waitFor((lines) => lines[6] === " › body        Write one agent row.");
  setup.mockInput.pressKey("j");
  await setup.mockMouse.scroll(10, 0, "down");
  const scrolled = await waitFor((lines) => lines[3] === "   status      Billing: Todo");
  setup.mockInput.pressKey("?");
  await waitFor((lines) => lines[3] === " Keys");
  setup.mockInput.pressKey("x");
  expect(await waitFor((lines) => lines[3] !== " Keys")).toEqual(scrolled);

  setup.mockInput.pressEnter();
  const editor = await waitFor((lines) => lines.includes(" Body of #14"));
  expect(editor.slice(3, -1).filter((line) => line !== "")).toEqual([" Body of #14", "  Write one agent row."]);
  setup.mockInput.pressEscape();
  expect(await waitFor((lines) => !lines.includes(" Body of #14"))).toEqual(scrolled);
}, 20_000);
