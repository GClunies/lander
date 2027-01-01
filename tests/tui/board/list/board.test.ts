import { expect, test } from "bun:test";
import { landerTheme } from "../../../../src/board/theme/theme.ts";
import { openUserDatabase } from "../../../../src/core/database.ts";
import { openScreen } from "../../screen.ts";
import { bothRepos, bottom, cols, list, listBottom, minute, ownerLine, rows, seededHome, shownList, trimmed, wheel } from "./seed.ts";

/**
 * The seeded home with the status of each Tracker on some Issues: DATA-2 is In Review and DATA-3 is Triage in Linear, #9 is In Progress
 * and #11 is Todo in the GitHub Project Lander, and the title of #11 holds `Triage` too.
 */
async function trackedHome(): Promise<string> {
  const home = await seededHome(Date.now());
  const db = openUserDatabase(home);
  db.exec(`
    UPDATE issue SET status = '{"id":"w2","name":"In Review"}' WHERE id = 2;
    UPDATE issue SET status = '{"id":"w1","name":"Triage"}' WHERE id = 3;
    UPDATE issue SET title = 'Triage the Issues' WHERE id = 7;
    UPDATE issue_project SET status_option = '{"id":"o1","name":"In Progress"}' WHERE issue_id = 6;
    UPDATE issue_project SET status_option = '{"id":"o2","name":"Todo"}' WHERE issue_id = 7;
  `);
  db.close();
  return home;
}

test(
  "the first frame shows each owner, its Repos, their Projects, and their Issues, and the first key works, with the network denied",
  async () => {
    const home = await seededHome(Date.now());
    await using screen = await openScreen(home, { cols, rows, wrapper: ["sandbox-exec", "-p", "(version 1)(allow default)(deny network-outbound (remote ip))"] });
    const frame = trimmed(await screen.waitFor((l) => l[15]?.includes("#11") === true));
    expect(frame.slice(0, list.length)).toEqual(list);
    // The preview of the selected owner line sits right above the rule. An owner has no URL, so its last line is blank. #7 is done too.
    const preview = ["   No owner", "   2 Repos · 8 Issues · 2 done", ""];
    expect(frame.slice(list.length, rows - 1)).toEqual([...Array.from({ length: rows - 1 - list.length - preview.length }, () => ""), ...preview]);
    expect(frame[rows - 1]).toBe(listBottom("close owner"));

    screen.press("j");
    const repo = trimmed(await screen.waitFor((l) => l[4]?.startsWith(" ›") === true));
    expect(repo.slice(3, 5)).toEqual([ownerLine("2 Repos · 6 Issues"), " › data  4 Issues"]);
    expect(repo.slice(rows - 4, rows - 1)).toEqual(["   data", "   5 Issues · 1 done", ""]);
    expect(repo[rows - 1]).toBe(listBottom("close Repo"));

    screen.press("j");
    const moved = trimmed(await screen.waitFor((l) => l[5]?.startsWith(" ›") === true));
    expect(moved.slice(4, 6)).toEqual(["   data  4 Issues", " ›   Billing     ━━━━━━━━━━  1/4 done"]);
    expect(moved.slice(rows - 4, rows - 1)).toEqual(["   Billing", "   data · 1/4 done", "   https://linear.app/acme/project/billing"]);
  },
  { timeout: 20_000 },
);

test(
  "a Repo that config.toml does not name leaves the board with its Issues and its Project group, and the Repo that it names stays",
  async () => {
    const home = await seededHome(Date.now(), undefined, { data: bothRepos.data });
    await using screen = await openScreen(home, { cols, rows });
    const frame = trimmed(await screen.waitFor((l) => l[10]?.includes("DATA-9") === true));
    expect(frame[1]).toBe(" 5 Issues  ○ 1 blocked  ◑ 1 CI failed  ● 1 mergeable  ◆ 1 QA  ✓ 1 landed");
    expect(frame.slice(3, 11)).toEqual([ownerLine("1 Repo · 4 Issues", { chosen: true }), ...list.slice(4, 11)]);
    // The rules of the owner line have the color line, and `No owner` has the color muted.
    const owner = frame[3] ?? "";
    expect([screen.colorsAt(3, 3).fg, screen.colorsAt(owner.indexOf("No owner"), 3).fg, screen.colorsAt(owner.lastIndexOf("─"), 3).fg]).toEqual([landerTheme.line, landerTheme.muted, landerTheme.line]);
    // The rows of the Repo lander stay in the database, and the board shows none of them: no Repo line, no group Lander, no #9 or #11.
    expect(frame.slice(1).filter((line) => /lander|#9 |#11 /i.test(line))).toEqual([]);
  },
  { timeout: 20_000 },
);

test(
  "the keys open the detail pane, close and open a group, filter, show the done rows, list all keys, and quit",
  async () => {
    const home = await seededHome(Date.now());
    await using screen = await openScreen(home, { cols, rows });
    await screen.waitFor((l) => l[15]?.includes("#11") === true);

    screen.press("jj\r");
    const project = trimmed(await screen.waitFor((l) => l[14]?.includes("blocked by DATA-3") === true));
    expect(project.slice(3, 18)).toEqual([
      " Billing  1/4 done",
      " https://linear.app/acme/project/billing",
      "",
      " Summary",
      "  none",
      "",
      " Issues",
      "   DATA-1  Rate limit the login    ✓ landed",
      "   DATA-2  Retry the export job    ◆ QA",
      "   DATA-3  Show the invoice total  ◑ CI failed",
      "   DATA-4  Email the invoice       ○ blocked",
      "           blocked by DATA-3",
      "",
      " Body",
      "  none",
    ]);
    expect(project[rows - 1]).toBe(bottom("j k wheel scroll  esc close  ? all keys  q quit"));

    screen.press("\x1b");
    await screen.waitFor((l) => l[5]?.startsWith(" ›   Billing") === true && l[rows - 1]?.includes("enter open") === true);
    screen.press("jj\r");
    const issue = trimmed(await screen.waitFor((l) => l[15]?.startsWith("   team") === true && l[28]?.startsWith("   2h") === true));
    // The fields of the Linear Issue come first, with the first selected.
    expect(issue.slice(3, 29)).toEqual([
      " › Project     Billing",
      "   title       Show the invoice total",
      "   status      none",
      "   phase       none",
      "   body        The invoice page shows the total of each line.",
      "   labels      none",
      "   blocked by  none",
      "   assignees   none",
      "   milestone   none",
      "   priority    none",
      "   estimate    none",
      "   due date    none",
      "   team        DATA",
      "",
      " DATA-3 · data",
      " https://linear.app/acme/issue/DATA-3",
      "",
      " stage    ◑ CI failed",
      " reason   check `test` failed",
      " agent    agent 1",
      " PRs      PR 103 open  https://github.com/acme/data/pull/103",
      " age      5m",
      "",
      " Signals",
      "   5m  check `test` failed on PR 103",
      "   2h  PR 103 opened",
    ]);
    expect(issue[rows - 1]).toBe(bottom("tab field  enter edit  j k wheel scroll  esc close  ? all keys  q quit"));

    screen.press("\x1b");
    await screen.waitFor((l) => l[7]?.startsWith(" ›     DATA-3") === true);
    screen.press("h");
    const closed = trimmed(await screen.waitFor((l) => l[5]?.trimEnd().endsWith("…") === true));
    // With the rows of Billing closed, the columns fit the rows that stay.
    expect(closed.slice(3, 8)).toEqual([
      ownerLine("2 Repos · 6 Issues"),
      "   data  4 Issues",
      " ›   Billing     ━━━━━━━━━━  1/4 done …",
      "     No Project  ━━━━━━━━━━  0/1 done",
      "       DATA-9  Fix the typo in the footer                                          ● mergeable   3h",
    ]);
    screen.press("l");
    expect(trimmed(await screen.waitFor((l) => l[6]?.includes("DATA-2") === true)).slice(5, 9)).toEqual([" ›   Billing     ━━━━━━━━━━  1/4 done", ...list.slice(6, 9)]);

    // enter on a Repo line closes the Repo and opens it again, and the closed Billing stays closed. A closed Repo stacks on the next Repo.
    screen.press("hk\r");
    const closedRepo = trimmed(await screen.waitFor((l) => l[4]?.includes("4 Issues …") === true));
    expect(closedRepo.slice(3, 7)).toEqual([ownerLine("2 Repos · 6 Issues"), " › data  4 Issues …", "   lander  2 Issues", "     Lander  ━━━━━━━━━━  1/3 done"]);
    expect(closedRepo.some((line) => line.includes("Billing") || line.includes("DATA-"))).toBe(false);
    expect(closedRepo[rows - 1]).toBe(listBottom("open Repo"));
    screen.press("\r");
    const openRepo = trimmed(await screen.waitFor((l) => l[5]?.includes("Billing") === true));
    expect(openRepo.slice(3, 7)).toEqual(shownList(1, 0, 2).concat(["     Billing     ━━━━━━━━━━  1/4 done …", "     No Project  ━━━━━━━━━━  0/1 done"]));
    expect(openRepo[rows - 1]).toBe(listBottom("close Repo"));

    // enter, h, and l on the owner line close it and open it, n creates nothing on it, and the closed Repo data stays closed.
    screen.press("\rk\r");
    const closedOwner = trimmed(await screen.waitFor((l) => l[3]?.includes("6 Issues …") === true));
    expect(closedOwner.slice(3, 5)).toEqual([ownerLine("2 Repos · 6 Issues …", { chosen: true }), ""]);
    expect(closedOwner[rows - 1]).toBe(listBottom("open owner"));
    // A create sent to a Repo of the owner would open the form of a new Issue in data, which keeps the next keys, so the owner would not open.
    screen.press("n");
    screen.press("\r");
    const openOwner = trimmed(await screen.waitFor((l) => l[3]?.includes("6 Issues ─") === true));
    expect(openOwner.some((line) => line.includes("New Issue"))).toBe(false);
    expect(openOwner.slice(3, 7)).toEqual([ownerLine("2 Repos · 6 Issues", { chosen: true }), "   data  4 Issues …", "   lander  2 Issues", "     Lander  ━━━━━━━━━━  1/3 done"]);
    expect(openOwner[rows - 1]).toBe(listBottom("close owner"));
    screen.press("h");
    await screen.waitFor((l) => l[3]?.includes("6 Issues …") === true && l[4]?.trim() === "");
    screen.press("l");
    await screen.waitFor((l) => l[4]?.includes("4 Issues …") === true);
    screen.press("j\rjl");
    await screen.waitFor((l) => l[5]?.startsWith(" ›   Billing") === true && l[6]?.includes("DATA-2") === true);

    screen.press("d");
    // d shows each done Issue: the landed DATA-1, and #7, which merged in a Repo with no QA rungs.
    const done = trimmed(await screen.waitFor((l) => l[rows - 1]?.includes("d hide done") === true));
    expect(done.slice(3, 18)).toEqual([
      ownerLine("2 Repos · 8 Issues"),
      "   data  5 Issues",
      " ›   Billing     ━━━━━━━━━━  1/4 done",
      "       DATA-1  Rate limit the login                                           ✓ landed           2d",
      "       DATA-2  Retry the export job                                           ◆ QA",
      "       DATA-3  Show the invoice total                                         ◑ CI failed        5m",
      "       DATA-4  Email the invoice                                              ○ blocked DATA-3",
      "     No Project  ━━━━━━━━━━  0/1 done",
      "       DATA-9  Fix the typo in the footer                                     ● mergeable        3h",
      "",
      "   lander  3 Issues",
      "     Lander      ━━━━━━━━━━  1/3 done",
      "           #7  Telemetry for GitHub PRs                                       ✓ no QA rungs",
      "           #9  Board: the repo view                                           ◐ started",
      "          #11  Telemetry for Issues                                           ○ ready           59m",
    ]);
    screen.press("d");
    await screen.waitFor((l) => l[rows - 1] !== undefined && l[rows - 1]?.trimEnd() === listBottom() && l[6]?.includes("DATA-2") === true);

    // The filter hides the Repo lander with no match, and shows the owner of data open.
    screen.press("/invoice");
    const filtered = trimmed(await screen.waitFor((l) => l[rows - 1]?.includes("/invoice▏") === true && l[8]?.trim() === ""));
    expect(filtered.slice(3, 8)).toEqual([
      ownerLine("2 Repos · 2 Issues"),
      "   data  2 Issues",
      " ›   Billing  ━━━━━━━━━━  1/4 done",
      "       DATA-3  Show the invoice total                                         ◑ CI failed        5m",
      "       DATA-4  Email the invoice                                              ○ blocked DATA-3",
    ]);
    expect(filtered[rows - 1]).toBe(bottom("/invoice▏  enter keep  esc clear"));
    screen.press("\r");
    expect(trimmed(await screen.waitFor((l) => l[rows - 1]?.includes("/invoice ") === true))[rows - 1]).toBe(bottom("/invoice  esc clear  ? all keys  q quit"));
    screen.press("\x1b");
    expect(trimmed(await screen.waitFor((l) => l[15]?.includes("#11") === true)).slice(3, list.length)).toEqual(shownList(2, 0, list.length - 3));

    screen.press("?");
    const help = trimmed(await screen.waitFor((l) => l[3]?.trimEnd() === " Keys"));
    expect(help.slice(3, 19)).toEqual([
      " Keys",
      "   j ↓     move down, or scroll the detail pane or the help down",
      "   k ↑     move up, or scroll the detail pane or the help up",
      "   h ←     close the group of the selected line",
      "   l →     open the selected group",
      "   enter   open or close the selected owner or Repo, open the Project or Issue in the detail pane,",
      "           or edit the selected field there",
      "   tab     select the next field of the Issue in the detail pane, and the first after the last",
      "   ⇧tab    select the previous field of the Issue in the detail pane, and the last before the first",
      "   esc     close the detail pane, or clear the filter",
      "   /       filter the Issues by ID, title, and status. enter keeps the filter, esc clears it",
      "   d       show or hide the done Issues",
      "   R       read the database again",
      "   ,       open the config menu, to change config.toml or clear a merge answer",
      "   ?       show all keys",
      "   q       quit",
    ]);
    screen.press("jjjj");
    const more = trimmed(await screen.waitFor((l) => l.some((line) => line.startsWith("   r       "))));
    expect(more.filter((line) => /^ {3}(e|E|n|x|r) /.test(line))).toEqual([
      "   E       end the agent of the selected Issue and close its tab, after a yes",
      "   e       open the selected Issue in the detail pane with its first field selected, edit the",
      "   n       create an Issue in the selected Repo or Project",
      "   x       delete the selected Issue or Project in its Tracker, after a prompt",
      "   r       resend your text of a draft in the detail pane",
    ]);
    expect(help.some((line) => /^ {3}(c|p|\+|-) /.test(line))).toBe(false);
    // The agent asks the user in its tab for a merge and for a draft review, so y says yes only to a promotion, and m does nothing.
    expect(help.filter((line) => /^ {3}(y|m) /.test(line))).toEqual(["   y       say yes to the promotion to prod when its Repo asks for the yes"]);
    // The rung of lander has no QA skill, so the next setup step is to name one, pinned above the rule.
    expect(help.slice(rows - 2)).toEqual([" Next: name a QA skill for the rungs of lander. Ask your agent to tune Lander.", bottom("j k wheel scroll  other key close  q quit")]);
    // The key of a revert is below the first screen of the help, so j scrolls to it.
    screen.press("j");
    await screen.waitFor((l) => l.some((line) => line.trimEnd() === "   v       revert a draft of the detail pane to the text of its Tracker"));
    screen.press("x");
    await screen.waitFor((l) => l[15]?.includes("#11") === true);

    screen.press("q");
    expect(await screen.board.exited).toBe(0);
    await screen.waitFor(screen.left);
  },
  { timeout: 30_000 },
);

test(
  "the filter matches the status of an Issue as it matches its ID and its title, in any case, with the owner, Repo, and Project lines open",
  async () => {
    await using screen = await openScreen(await trackedHome(), { cols, rows });
    await screen.waitFor((l) => l[15]?.includes("#11") === true);
    // DATA-3 matches by its status alone, and #11 by its title.
    screen.press("/triage");
    const filtered = trimmed(await screen.waitFor((l) => l[rows - 1]?.includes("/triage▏") === true && l[10]?.includes("#11") === true));
    expect(filtered.slice(3, 12)).toEqual([
      ownerLine("2 Repos · 2 Issues", { chosen: true }),
      "   data  1 Issue",
      "     Billing  ━━━━━━━━━━  1/4 done",
      "       DATA-3  Show the invoice total                                      Triage  ◑ CI failed   5m",
      "",
      "   lander  1 Issue",
      "     Lander   ━━━━━━━━━━  1/3 done",
      "          #11  Triage the Issues                                           Todo    ○ ready      59m",
      "",
    ]);
  },
  { timeout: 20_000 },
);

test(
  "on a narrow board the title of a row gives up its width first, then its status, and the stage stays whole",
  async () => {
    await using screen = await openScreen(await trackedHome(), { cols: 49, rows });
    const frame = trimmed(await screen.waitFor((l) => l[15]?.includes("#11") === true));
    expect([...frame.slice(6, 9), frame[10], ...frame.slice(14, 16)]).toEqual([
      "       DATA-2  …  In Rev…  ◆ QA",
      "       DATA-3  …  Triage   ◑ CI failed        5m",
      "       DATA-4  …           ○ blocked DATA-3",
      "       DATA-9  …           ● mergeable        3h",
      "           #9  …  In Pro…  ◐ started",
      "          #11  …  Todo     ○ ready           59m",
    ]);
  },
  { timeout: 20_000 },
);

test(
  "in a terminal of 24 rows, the help keeps its key hints on the last line, j, k, and the wheel scroll it, and another key closes it",
  async () => {
    const home = await seededHome(Date.now());
    await using screen = await openScreen(home);
    await screen.waitFor((l) => l[14]?.includes("#9") === true);
    const hints = bottom("j k wheel scroll  other key close  q quit", 80);

    screen.press("?");
    const first = trimmed(await screen.waitFor((l) => l[3]?.startsWith(" Keys") === true));
    // An action wider than the screen wraps under its column.
    expect(first.slice(8, 10)).toEqual(["   enter   open or close the selected owner or Repo, open the Project or Issue", "           in the detail pane, or edit the selected field there"]);
    expect(first[23]).toBe(hints);

    // The twenty-first j shows the last line, on the line above the next setup step.
    screen.press("j".repeat(21));
    const last = trimmed(await screen.waitFor((l) => l[21]?.startsWith("   click ") === true));
    expect(last.slice(16)).toEqual([
      "   r       resend your text of a draft in the detail pane",
      "   v       revert a draft of the detail pane to the text of its Tracker",
      "   u       upgrade Lander to the release that the header names",
      "   wheel   move the selection with the scroll of the list, or scroll the detail",
      "           pane, the help, or the text of a popup",
      "   click   select a line, and do what enter does on it",
      " Next: name a QA skill for the rungs of lander. Ask your agent to tune Lander.",
      hints,
    ]);

    screen.press("k");
    expect(trimmed(await screen.waitFor((l) => l[21]?.startsWith("           pane, ") === true))[20]).toStartWith("   wheel ");

    // The wheel scrolls the help as j and k do, and a turn past an end does not count.
    screen.press(wheel("down", 10).repeat(3));
    await screen.waitFor((l) => l[21]?.startsWith("   click ") === true);
    screen.press(wheel("up", 10).repeat(20));
    await screen.waitFor((l) => l[3]?.startsWith(" Keys") === true);
    screen.press(wheel("down", 10));
    expect(trimmed(await screen.waitFor((l) => l[3]?.startsWith(" Keys") !== true))[3]).toStartWith("   j ↓");

    screen.press("x");
    await screen.waitFor((l) => l[14]?.includes("#9") === true);
  },
  { timeout: 20_000 },
);

test(
  "when the list fills its room, a blank line keeps the selected last line apart from its preview",
  async () => {
    const home = await seededHome(Date.now());
    await using screen = await openScreen(home, { cols: 80, rows: 21 });
    await screen.waitFor((l) => l[15]?.includes("#11") === true);
    // #11 is the twelfth line of the list and the last that shows in a terminal of 21 rows.
    screen.press("j".repeat(11));
    const frame = trimmed(await screen.waitFor((l) => l[15]?.startsWith(" ›") === true));
    expect(frame.slice(15, 19)).toEqual([" ›        #11  Telemetry for Issues                       ○ ready           59m", "", "   #11  Telemetry for Issues", "   lander · Lander · ○ ready · no agent yet"]);
  },
  { timeout: 20_000 },
);

test(
  "j, k, and the wheel scroll a long detail pane",
  async () => {
    const home = await seededHome(Date.now());
    await using screen = await openScreen(home, { cols, rows });
    await screen.waitFor((l) => l[15]?.includes("#11") === true);
    // The last line of the pane is above the rule, and the first line is under the two lines of the header and its blank line.
    const last = rows - 2;
    screen.press("jjjjjjj\r");
    await screen.waitFor((l) => l[3]?.startsWith(" › Project") === true);
    screen.press("j");
    expect(trimmed(await screen.waitFor((l) => l[3]?.startsWith("   title") === true))[last]).toBe(" Body");
    screen.press("jj");
    expect(trimmed(await screen.waitFor((l) => l[last]?.startsWith("  Step 2.") === true))[3]).toBe("   phase       none");
    screen.press("k");
    expect(trimmed(await screen.waitFor((l) => l[last]?.startsWith("  Step 1.") === true))[3]).toBe("   status      none");
    screen.press(wheel("down", 10).repeat(2));
    await screen.waitFor((l) => l[last]?.startsWith("  Step 3.") === true);
    screen.press(wheel("up", 10));
    expect(trimmed(await screen.waitFor((l) => l[last]?.startsWith("  Step 2.") === true))[3]).toBe("   phase       none");
  },
  { timeout: 20_000 },
);

test(
  "the board draws the rows again when they change, with no restart",
  async () => {
    const home = await seededHome(Date.now());
    await using screen = await openScreen(home, { cols, rows });
    await screen.waitFor((l) => l[15]?.includes("#11") === true);

    const db = openUserDatabase(home);
    db.run("UPDATE check_run SET state = 'passed' WHERE pull_request_id = 3");
    db.run("INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES (9, 2, 'github', 'GClunies/lander', 'i9', '#15', 'Board chat input', '', 'https://github.com/GClunies/lander/issues/15', 'open'); INSERT INTO issue_project (issue_id, project_id, position) VALUES (9, 2, 0)");
    db.run("INSERT INTO blocked_by (issue_id, blocker_id) VALUES (9, 6)");
    db.close();

    const frame = trimmed(await screen.waitFor((l) => l[16]?.includes("#15") === true && l[7]?.includes("mergeable") === true));
    expect(frame[1]).toBe(" 9 Issues  ○ 2 blocked  ○ 1 ready  ◐ 1 started  ● 2 mergeable  ◆ 1 QA  ✓ 1 landed  ✓ 1 no QA rungs");
    expect(frame[3]).toBe(ownerLine("2 Repos · 7 Issues", { chosen: true }));
    expect(frame[7]).toBe("       DATA-3  Show the invoice total                                         ● mergeable        5m");
    expect(frame[16]).toBe("          #15  Board chat input                                               ○ blocked #9");
  },
  { timeout: 20_000 },
);

test(
  "R reads the database again, and the ages count from that time",
  async () => {
    const now = Date.now();
    const home = await seededHome(now, now - 60 * minute + 5000);
    await using screen = await openScreen(home, { cols, rows });
    await screen.waitFor((l) => l[15]?.trimEnd().endsWith("59m") === true);
    // The signal of #11 is 1h old 5 seconds after the seed.
    await Bun.sleep(now + 5500 - Date.now());
    expect(screen.lines()[15]?.trimEnd()).toEndWith("59m");
    screen.press("R");
    expect(trimmed(await screen.waitFor((l) => l[15]?.trimEnd().endsWith(" 1h") === true))[15]).toBe(
      "          #11  Telemetry for Issues                                           ○ ready            1h",
    );
  },
  { timeout: 20_000 },
);
