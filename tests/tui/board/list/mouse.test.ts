import { expect, test } from "bun:test";
import { openScreen } from "../../screen.ts";
import { bothRepos, bottom, cols, headings, list, listBottom, ownerLine, rows, seededHome, shortRows, shownList, trimmed, walk, wheel } from "./seed.ts";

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
    expect(below.slice(3, 11)).toEqual(shownList(7, 3, 11, { cover: 1 }));
    expect(below[12]).toBe("   DATA-9  Fix the typo in the footer");

    // At the end of the list, the selection moves on over the blank line between the Repos to the last line, and stops there.
    screen.press(wheel("down", 5).repeat(10));
    const last = trimmed(await screen.waitFor((l) => l[10]?.startsWith(" ›") === true));
    expect(last.slice(3, 11)).toEqual(shownList(12, 5, 13, { cover: 1 }));
    expect(last[12]).toBe("   #11  Telemetry for Issues");

    screen.press(wheel("up", 5).repeat(20));
    expect(trimmed(await screen.waitFor((l) => l[3]?.trimEnd() === list[3])).slice(3, 11)).toEqual(list.slice(3, 11));

    // The owner line is selected on the top line. The Repo line then takes the top line, so the selected line moves to the line under it.
    screen.press(wheel("down", 5).repeat(4));
    const wheeled = trimmed(await screen.waitFor((l) => l[4]?.startsWith(" ›     DATA-3") === true));
    expect(wheeled.slice(3, 11)).toEqual(shownList(4, 3, 11, { cover: 1 }));
    expect(wheeled[12]).toBe("   DATA-3  Show the invoice total");
    screen.press("\r");
    await screen.waitFor((l) => l[3]?.trimEnd() === "  DATA-3 · data · Linear · PR 103 open" && l[5]?.trimEnd() === "› Show the invoice total");
  },
  { timeout: 20_000 },
);

test(
  "from one Repo to the next, the wheel shows the Repo line on the top line until the last Issue of the Repo passed, then the blank line, the next Repo line in its own place, and that Repo line over its own lines",
  async () => {
    const home = await seededHome(Date.now());
    await using screen = await openScreen(home, { cols, rows: shortRows });
    await screen.waitFor((l) => l[5]?.includes("Billing") === true);
    // A board that just drew its first frame can miss the mouse, so the first input is a key.
    await walk(screen, "j", [[1, 0]]);
    await walk(screen, wheel("down", 5), [[2, 1], [3, 2, 1], [4, 3, 1], [5, 4, 1], [6, 5, 1], [7, 6, 1], [9, 8], [10, 9], [11, 10, 9], [12, 10, 9]]);
    expect(screen.underlined(3)).toEqual(headings);
    await walk(screen, wheel("up", 5), [[11, 9], [10, 8], [9, 7, 1], [7, 5, 1], [6, 4, 1], [5, 3, 1], [4, 2, 1], [3, 1], [2, 0], [1, 0], [0, 0]]);
  },
  { timeout: 20_000 },
);

test(
  "from one owner to the next, the wheel and k show the owner line in its own place with no Repo line over it",
  async () => {
    const home = await seededHome(Date.now(), undefined, bothRepos, { data: 'github = ["acme/data"]\nlinear = ["DATA"]\n', lander: 'github = ["GClunies/lander"]\n' });
    await using screen = await openScreen(home, { cols, rows: shortRows });
    // Line 9 is the owner line of lander, and line 10 is the Repo line of lander.
    const owners = [ownerLine("1 Repo · 4 Issues", { name: "acme" }), ...list.slice(4, 12), ownerLine("1 Repo · 2 Issues", { name: "GClunies" }), ...list.slice(12)];
    await screen.waitFor((l) => l[5]?.includes("Billing") === true);
    await walk(screen, "j", [[1, 0], [2, 0], [3, 1], [4, 2, 1], [5, 3, 1], [6, 4, 1]], owners);
    await walk(screen, wheel("down", 5), [[7, 5, 1], [9, 7, 1], [10, 8], [11, 9], [12, 10], [13, 11, 10]], owners);
    expect(screen.underlined(3)).toEqual(headings);
    await walk(screen, "k", [[12, 11, 10], [11, 10], [10, 10], [9, 9], [7, 6, 1]], owners);
  },
  { timeout: 20_000 },
);

test(
  "a click on the Repo line that covers the top line selects and closes that Repo and not the covered line, and a second click opens the Repo",
  async () => {
    const home = await seededHome(Date.now());
    await using screen = await openScreen(home, { cols, rows: shortRows });
    await screen.waitFor((l) => l[5]?.includes("Billing") === true);
    await walk(screen, "j", [[1, 0], [2, 0], [3, 1], [4, 2, 1], [5, 3, 1]]);
    screen.press(click(3));
    const closedRepo = trimmed(await screen.waitFor((l) => l[3]?.includes("4 Issues …") === true));
    expect(closedRepo[3]).toBe(" › data  4 Issues …");
    expect(closedRepo[shortRows - 1]).toBe(listBottom("open Repo"));
    await walk(screen, click(3), [[1, 1]]);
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
