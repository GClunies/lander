import { expect, test } from "bun:test";
import { board, height, keys, linear, row, select, type Shown } from "../scene.tsx";

const toml = '# My settings\n[board]\n# the columns of the list\ncolumns = ["phase", "status"] # mine\n\n';

/** The lines of the popup of the columns on the screen: it stands two cells in, from the line under the header. */
const popup = (lines: string[]) => lines.slice(3, 15).map((line) => line.slice(2, 36));
/** The popup with its columns, each line with its marker, its mark, and its name, for example "› ✓ Phase". */
const popupWith = (...columns: string[]) => [
  "╭─ Columns ──────────────────────╮",
  ...columns.map((column) => `│ ${column.padEnd(30)} │`),
  "│ enter show or hide  J K move   │",
  "╰────────────────────────────────╯",
];
const isOpen = (lines: string[]) => lines[3]?.includes("╭─ Columns ─") === true;
/** The headings of the Repo line, which show at the right of the popup. */
const headings = (lines: string[]) => lines[4]?.slice(36).trim().split(/ {2,}/);
const showHeadings = (...names: string[]) => (lines: string[]) => Bun.deepEquals(headings(lines), names);
const config = ({ configFile }: Shown) => Bun.file(configFile).text();

/** Presses the keys with no wait between them. */
function press({ setup }: Pick<Shown, "setup">, ...names: string[]) {
  for (const name of names) {
    if (name === "enter") setup.mockInput.pressEnter();
    else if (name === "esc") setup.mockInput.pressEscape();
    else setup.mockInput.pressKey(name);
  }
}

/** Opens the popup, and gives the screen with it. */
async function open(shown: Pick<Shown, "setup" | "waitFor">): Promise<string[]> {
  press(shown, "c");
  return shown.waitFor(isOpen);
}

test("c shows the columns at the left, each change shows in the list and in config.toml at once with its comments, and a restart shows the same columns", async () => {
  using shown = await board({ toml });
  shown.db.run(`UPDATE issue SET labels = '["bug"]' WHERE id = 1`);
  const before = await config(shown);
  /** The text of config.toml with other columns and nothing else changed. */
  const withColumns = (columns: string) => before.replace('["phase", "status"]', columns);

  const opened = await open(shown);
  expect(popup(opened)).toEqual(popupWith("› ✓ Phase", "  ✓ Status", "  · Est", "  · Blockers", "  · PR", "  · Agent", "  · Updated", "  · Assignees", "  · Labels"));
  expect(headings(opened)).toEqual(["Phase", "Status"]);
  expect(opened[height - 1]).toBe(keys("j k select  esc close"));

  press(shown, "j", "enter");
  expect(popup(await shown.waitFor(showHeadings("Phase"))).slice(1, 4)).toEqual(popupWith("  ✓ Phase", "› · Status", "  · Est").slice(1, 4));
  expect(await config(shown)).toBe(withColumns('["phase"]'));
  press(shown, "enter");
  await shown.waitFor(showHeadings("Phase", "Status"));
  expect(await config(shown)).toBe(before);

  // The second K is at the top, so it changes nothing.
  press(shown, "K", "K");
  expect(popup(await shown.waitFor(showHeadings("Status", "Phase"))).slice(1, 3)).toEqual(popupWith("› ✓ Status", "  ✓ Phase").slice(1, 3));
  press(shown, "J");
  await shown.waitFor(showHeadings("Phase", "Status"));
  press(shown, "K");
  await shown.waitFor(showHeadings("Status", "Phase"));

  // The ninth j is at the bottom, so Labels stays selected.
  press(shown, ..."jjjjjjjjj", "enter");
  const labels = await shown.waitFor(showHeadings("Status", "Phase", "Labels"));
  expect(popup(labels)[9]).toBe("│ › ✓ Labels                     │");
  expect(labels.find((line) => line.includes("#14") || line.includes("bug"))).toEndWith("bug");
  const saved = withColumns('["status", "phase", "labels"]');
  expect(await config(shown)).toBe(saved);

  press(shown, "esc");
  const closed = await shown.waitFor((lines) => !isOpen(lines));
  expect(headings(closed)).toEqual(["Status", "Phase", "Labels"]);

  const again = await shown.restart();
  expect(headings(await again.waitFor(() => true))).toEqual(["Status", "Phase", "Labels"]);
  expect(popup(await open(again))).toEqual(popupWith("› ✓ Status", "  ✓ Phase", "  ✓ Labels", "  · Est", "  · Blockers", "  · PR", "  · Agent", "  · Updated", "  · Assignees"));
  expect(await config(shown)).toBe(saved);
});

test("keys that come faster than the saves leave config.toml with the columns of the popup, and an open after them shows these columns", async () => {
  using shown = await board({ toml });
  await open(shown);
  press(shown, "J", "K", "enter", "J", "J", "enter", "enter", "j", "enter", "K", "j", "j", "enter", "J", "K", "K");
  const popupNow = popup(await shown.waitFor((lines) => popup(lines)[4]?.includes("› ✓") === true));
  expect(popupNow).toEqual(popupWith("  ✓ Status", "  · Est", "  ✓ Blockers", "› ✓ PR", "  · Phase", "  · Agent", "  · Updated", "  · Assignees", "  · Labels"));
  // The open reads config.toml after the saves that still run.
  press(shown, "esc");
  await shown.waitFor((lines) => !isOpen(lines));
  press(shown, "c");
  expect(popup(await shown.waitFor(isOpen)).slice(1, 5)).toEqual(popupWith("› ✓ Status", "  ✓ Blockers", "  ✓ PR", "  · Phase").slice(1, 5));
  expect(await config(shown)).toContain('columns = ["status", "blockers", "pr"] # mine\n');
});

test("a move among the hidden columns writes nothing, so columns with no value keep the default", async () => {
  using shown = await board();
  const before = await config(shown);
  await open(shown);
  press(shown, ..."jjjjjjjj", "K");
  expect(popup(await shown.waitFor((lines) => popup(lines)[8]?.includes("›") === true)).slice(7, 10)).toEqual(popupWith("  ✓ Updated", "› · Labels", "  · Assignees").slice(1, 4));
  press(shown, "esc");
  await shown.waitFor((lines) => !isOpen(lines));
  // The open waits for each save, so a write would be in the file now.
  await open(shown);
  expect(await config(shown)).toBe(before);
});

test("a save on a bad config.toml closes the popup and shows the error, and the file and the columns stay", async () => {
  using shown = await board({ toml });
  await open(shown);
  const bad = `theme = "blue"\n${await config(shown)}`;
  await Bun.write(shown.configFile, bad);
  press(shown, "enter", "j", "enter");
  const failed = await shown.waitFor((lines) => lines.some((line) => line.includes("theme must be one of")));
  expect(isOpen(failed)).toBe(false);
  expect(headings(failed)).toEqual(["Phase", "Status"]);
  // The next key clears the error, and the open reads the file after the last save that failed.
  await open(shown);
  expect(await config(shown)).toBe(bad);
});

test("a Linear status with a short name shows it in the list and its full name in the preview and the detail pane, and the filter finds it by either name", async () => {
  using shown = await board({ toml: '[linear.status_names]\n"Waiting for QA" = "QA"\n\n' });
  shown.db.run(`UPDATE issue SET status = '{"id":"w3","name":"Waiting for QA"}' WHERE id = 3`);
  select(shown, linear);
  const list = await shown.waitFor((lines) => lines.some((line) => line.startsWith(" ›     DATA-1") && line.includes("QA")));
  expect(list.find((line) => line.includes("DATA-1"))).not.toContain("Waiting");
  expect(list.slice(-4, -1).join("\n")).toContain("Waiting for QA");

  for (const text of ["waiting", "qa"]) {
    press(shown, "/", ...text);
    const found = await shown.waitFor((lines) => lines[height - 1]?.includes(`/${text}▏`) === true && !lines.some((line) => line.includes("DATA-2")));
    expect(found.flatMap((line) => line.match(/^ [› ] {5,}(\S+-\d+|#\d+) /)?.[1] ?? [])).toEqual(["DATA-1"]);
    press(shown, "esc");
    await shown.waitFor((lines) => lines.some((line) => line.includes("DATA-2")));
  }

  select(shown, linear);
  press(shown, "enter");
  const pane = await shown.waitFor((lines) => lines.some((line) => line.startsWith("  Status ")));
  expect(pane.find((line) => line.startsWith("  Status "))).toStartWith(row("  Status     Waiting for QA"));
});
