import { expect, test } from "bun:test";
import { RGBA, TextAttributes } from "@opentui/core";
import { testRender } from "@opentui/solid";
import { createSignal, Show } from "solid-js";
import { DetailPane } from "../../../src/board/pane/detail.tsx";
import { textLine } from "../../../src/board/lines.ts";
import type { Section } from "../../../src/board/pane/panes.ts";
import { Colors } from "../../../src/board/rows.tsx";
import { landerTheme, type Theme } from "../../../src/board/theme/theme.ts";
import { board, github, height, row, select, selectedCell, width } from "./scene.tsx";

const light = { ...landerTheme, bg: "#ffffff", text: "#202020", accent: "#0050a0", bad: "#a00020" } satisfies Theme;

test("the Markdown of the detail pane follows a switch of the theme, also in its fenced code, and the pane closes after the switch", async () => {
  const [theme, setTheme] = createSignal<Theme>(landerTheme);
  const [open, setOpen] = createSignal(true);
  const sections: Section[] = [
    { kind: "lines", lines: [textLine("Body", 40, "muted", true)] },
    { kind: "markdown", text: "## Plan\n\n```ts\nconst sent = true;\n```", heading: "accent" },
  ];
  await using setup = await testRender(
    () => (
      <Colors.Provider value={theme}>
        <Show when={open()}>
          <DetailPane sections={sections} field={undefined} visible onPress={() => undefined} ref={() => undefined} />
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

test.each(["text", "accent"] as const)("the Markdown of the detail pane draws a table cell and fenced code with no language in the text color of a light theme, and a heading and a header cell in the bold color %s of its headings", async (heading) => {
  const sections: Section[] = [{ kind: "markdown", text: "### Goal\n\n| *First* |\n| --- |\n| cell |\n\n```\nplain code\n```", heading }];
  await using setup = await testRender(
    () => (
      <Colors.Provider value={() => light}>
        <DetailPane sections={sections} field={undefined} visible onPress={() => undefined} ref={() => undefined} />
      </Colors.Provider>
    ),
    { width: 40, height: 12 },
  );
  await setup.renderOnce();
  /** The first span that holds `text`. */
  const spanOf = (text: string) => setup.captureSpans().lines.flatMap((line) => line.spans).find((span) => span.text.includes(text));
  expect(spanOf("cell")?.fg.equals(RGBA.fromHex(light.text))).toBe(true);
  expect(spanOf("plain code")?.fg.equals(RGBA.fromHex(light.text))).toBe(true);
  for (const text of ["Goal", "First"]) {
    expect(spanOf(text)?.fg.equals(RGBA.fromHex(light[heading]))).toBe(true);
    expect((spanOf(text)?.attributes ?? 0) & TextAttributes.BOLD).toBe(TextAttributes.BOLD);
  }
});

test("in the detail pane of an Issue, the key and its PR are hyperlinks to their pages, a heading of the description has the text color, and the selected field of the right column has the band only in its own cell", async () => {
  using shown = await board();
  const { setup, db, waitFor } = shown;
  db.exec(`
    UPDATE issue SET body = '## Goal' WHERE id = 1;
    INSERT INTO agent (id, repo_id, harness) VALUES (1, 1, 'fake');
    INSERT INTO work (id, agent_id, issue_id) VALUES (1, 1, 1);
    INSERT INTO pull_request (github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state) VALUES ('acme/data', 12, 'change', 1, 1, 'h1', 1, 'open');
  `);
  setup.mockInput.pressKey("R");
  select(shown, github);
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines[3] === "  #14 · data · GitHub · PR 12 open");
  // The text of each run of cells of the line with one hyperlink, and its URL.
  const hyperlinks: { text: string; url: string }[] = [];
  const cells = setup.captureCharFrame().split("\n")[3] ?? "";
  for (let x = 0; x < width; x += 1) {
    const url = setup.renderer.getLinkAt(x, 3);
    if (url === null) continue;
    const last = hyperlinks.at(-1);
    if (last?.url === url) last.text += cells[x];
    else hyperlinks.push({ text: cells[x] ?? "", url });
  }
  expect(hyperlinks).toEqual([
    { text: "#14", url: "https://github.com/acme/data/issues/14" },
    { text: "PR 12", url: "https://github.com/acme/data/pull/12" },
  ]);
  const goal = setup.captureSpans().lines.flatMap((line) => line.spans).find((span) => span.text.includes("Goal"));
  expect(goal?.fg.equals(RGBA.fromHex(landerTheme.text))).toBe(true);

  for (let step = 0; step < 3; step += 1) setup.mockInput.pressTab();
  const pane = await waitFor((lines) => selectedCell(lines) === "› Labels     none");
  expect(pane[9]).toBe(row("  Projects   Billing", "› Labels     none"));
  /** The columns of line `y` with the band, from the first to the last. */
  const bandOf = (y: number) => (setup.captureSpans().lines[y]?.spans ?? []).flatMap((span) => Array.from({ length: span.width }, () => span.bg.equals(RGBA.fromHex(landerTheme.raised)))).flatMap((band, x) => (band ? [x] : []));
  const rightCell = Array.from({ length: width / 2 }, (_, at) => width / 2 + at);
  expect(Array.from({ length: height }, (_, y) => bandOf(y))).toEqual(Array.from({ length: height }, (_, y) => (y === 9 ? rightCell : [])));
}, 20_000);

test("the detail pane keeps its scroll under the help and under the editor, which each take its whole place, and a wheel turn over the header scrolls it", async () => {
  using shown = await board({ height: 17 });
  const { setup, db, waitFor } = shown;
  const body = Array.from({ length: 8 }, (_, at) => `Step ${at + 1}.`);
  db.run("UPDATE issue SET body = ? WHERE id = 1", [body.join("\n")]);
  setup.mockInput.pressKey("R");
  select(shown, github);
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines[3] === "  #14 · data · GitHub");
  // The description is the field that enter opens in the editor. Its heading is the last line of the pane after 7 tabs.
  for (let step = 0; step < 7; step += 1) setup.mockInput.pressTab();
  await waitFor((lines) => lines[15] === "› Description");
  setup.mockInput.pressKey("j");
  await setup.mockMouse.scroll(10, 0, "down");
  const scrolled = await waitFor((lines) => lines[13] === "› Description");
  setup.mockInput.pressKey("?");
  await waitFor((lines) => lines[3] === " Keys");
  setup.mockInput.pressKey("x");
  expect(await waitFor((lines) => lines[3] !== " Keys")).toEqual(scrolled);

  setup.mockInput.pressEnter();
  const editor = await waitFor((lines) => lines.includes(" Body of #14"));
  expect(editor.slice(3, -1).filter((line) => line !== "")).toEqual([" Body of #14", ...body.map((step) => `  ${step}`)]);
  setup.mockInput.pressEscape();
  expect(await waitFor((lines) => !lines.includes(" Body of #14"))).toEqual(scrolled);
}, 20_000);
