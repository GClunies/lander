import { expect, test } from "bun:test";
import { openScreen } from "../../screen.ts";
import { bottom, cols, list, listBottom, rows, seededHome, shownList, trimmed, wheel } from "./seed.ts";

/** What a terminal in SGR mouse mode sends for a press and a release of the left button over line `y` of the screen. */
const click = (y: number) => `\x1b[<0;10;${y + 1}M\x1b[<0;10;${y + 1}m`;

test(
  "in a list taller than the screen, the wheel moves the selection with the list so the selected line keeps its place, at each end it moves the selection to the first or the last line, and enter opens the line that it selected",
  async () => {
    const home = await seededHome(Date.now());
    // The list has room for 8 of its 13 lines, and each turn of the wheel moves one line.
    await using screen = await openScreen(home, { cols, rows: 16 });
    await screen.waitFor((l) => l[10]?.includes("DATA-9") === true);
    screen.press("jjjj");
    expect(trimmed(await screen.waitFor((l) => l[7]?.startsWith(" ›     DATA-3") === true)).slice(3, 11)).toEqual(shownList(4, 0, 8));

    // Three turns down move the list and the selection three lines, so the selected line stays on line 7 of the screen, now on DATA-9.
    screen.press(wheel("down", 5).repeat(3));
    const below = trimmed(await screen.waitFor((l) => l[7]?.startsWith(" ›     DATA-9") === true));
    expect(below.slice(3, 11)).toEqual(shownList(7, 3, 11));
    expect(below[12]).toBe("   DATA-9  Fix the typo in the footer");

    // At the end of the list, the selection moves on over the blank line between the Repos to the last line, and stops there.
    screen.press(wheel("down", 5).repeat(10));
    const last = trimmed(await screen.waitFor((l) => l[10]?.startsWith(" ›") === true));
    expect(last.slice(3, 11)).toEqual(shownList(12, 5, 13));
    expect(last[12]).toBe("   #11  Telemetry for Issues");

    screen.press(wheel("up", 5).repeat(20));
    expect(trimmed(await screen.waitFor((l) => l[3]?.trimEnd() === list[3])).slice(3, 11)).toEqual(list.slice(3, 11));

    screen.press(wheel("down", 5).repeat(4));
    const wheeled = trimmed(await screen.waitFor((l) => l[3]?.startsWith(" ›     DATA-3") === true));
    expect(wheeled.slice(3, 11)).toEqual(shownList(4, 4, 12));
    expect(wheeled[12]).toBe("   DATA-3  Show the invoice total");
    screen.press("\r");
    await screen.waitFor((l) => l[3]?.trimEnd() === "  DATA-3 · data · Linear · PR 103 open" && l[5]?.trimEnd() === "› Show the invoice total");
  },
  { timeout: 20_000 },
);

test(
  "in a list that fits on the screen, the wheel moves the selection line by line over the blank line before a Repo, down to the last line and up to the first",
  async () => {
    const home = await seededHome(Date.now());
    await using screen = await openScreen(home, { cols, rows });
    await screen.waitFor((l) => l[15]?.includes("#11") === true);
    // A board that just drew its first frame can miss the mouse, so the first input is a key.
    screen.press("j");
    await screen.waitFor((l) => l[4]?.startsWith(" ›") === true);
    screen.press(wheel("down", 5).repeat(7));
    const lander = trimmed(await screen.waitFor((l) => l[12]?.startsWith(" › lander") === true));
    expect(lander.slice(3, 16)).toEqual(shownList(9, 0, 13));
    expect(lander[rows - 1]).toBe(listBottom("close Repo"));
    screen.press(wheel("up", 5));
    await screen.waitFor((l) => l[10]?.startsWith(" ›     DATA-9") === true);
    screen.press(wheel("down", 5).repeat(20));
    expect(trimmed(await screen.waitFor((l) => l[15]?.startsWith(" ›") === true)).slice(3, 16)).toEqual(shownList(12, 0, 13));
    screen.press(wheel("up", 5).repeat(20));
    expect(trimmed(await screen.waitFor((l) => l[3]?.trimEnd() === list[3])).slice(3, 16)).toEqual(list.slice(3));
  },
  { timeout: 20_000 },
);

test(
  "a click on a Project line or an Issue line opens it in the detail pane, a click on a Repo line closes and opens the Repo, and a click in the filter keeps the filter",
  async () => {
    const home = await seededHome(Date.now());
    await using screen = await openScreen(home, { cols, rows });
    await screen.waitFor((l) => l[15]?.includes("#11") === true);
    // A board that just drew its first frame can miss the mouse, so the first input is a key.
    screen.press("j");
    await screen.waitFor((l) => l[4]?.startsWith(" ›") === true);

    screen.press(click(5));
    await screen.waitFor((l) => l[3]?.trimEnd() === " Billing  1/4 done");
    screen.press("\x1b");
    await screen.waitFor((l) => l[5]?.startsWith(" ›   Billing") === true);
    screen.press(click(7));
    await screen.waitFor((l) => l[3]?.trimEnd() === "  DATA-3 · data · Linear · PR 103 open" && l[5]?.trimEnd() === "› Show the invoice total");
    screen.press("\x1b");
    await screen.waitFor((l) => l[7]?.startsWith(" ›     DATA-3") === true);

    // A click on the blank line before a Repo does nothing, and a click on a Repo line closes the Repo.
    screen.press(click(11) + click(12));
    const closedRepo = trimmed(await screen.waitFor((l) => l[12]?.includes("2 Issues …") === true));
    expect(closedRepo.slice(11, 14)).toEqual(["", " › lander  2 Issues …", ""]);
    screen.press(click(12));
    expect(trimmed(await screen.waitFor((l) => l[13]?.includes("Lander") === true)).slice(12, 16)).toEqual(shownList(9, 9, 13));

    screen.press("/invoice");
    await screen.waitFor((l) => l[rows - 1]?.includes("/invoice▏") === true && l[8]?.trim() === "");
    screen.press(click(7));
    await screen.waitFor((l) => l[5]?.trimEnd() === "› Email the invoice");
    screen.press("\x1b");
    const kept = trimmed(await screen.waitFor((l) => l[7]?.startsWith(" ›     DATA-4") === true));
    expect(kept[rows - 1]).toBe(bottom("/invoice  esc clear  ? all keys  q quit"));
  },
  { timeout: 20_000 },
);
