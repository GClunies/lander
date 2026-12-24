import { expect, test } from "bun:test";
import { openUserDatabase } from "../../../src/core/database.ts";
import { configureRepos, openScreen } from "../screen.ts";
import { scratchFolder } from "../../scratch.ts";

const minute = 60_000;

/**
 * The Repos of `config.toml`: data, whose rungs the database has, and lander, whose rung dev has no QA skill, so the next setup step is to
 * name one. The database has no rung of lander, so the rung changes no row of the board.
 */
const bothRepos = {
  data: "rungs = []\n",
  lander: '[[rungs]]\nname = "dev"\nlive = [{ kind = "branch", branch = "develop" }]\npromote = { kind = "none" }\n',
};

/**
 * A home folder with a database of two Repos: each stage of an Issue or request, and two Issues that no agent has. `opened` is the time of the
 * signal of #11. The default keeps the age of #11 at 59m for one minute after `now`, so a slow start of the board shows the same ages.
 * `config.toml` names the Repos of `configured`.
 */
async function seededHome(now: number, opened = now - 59 * minute, configured: Readonly<Record<string, string>> = bothRepos): Promise<string> {
  const home = scratchFolder("lander-home-");
  await configureRepos(home, configured);
  const db = openUserDatabase(home);
  db.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data'), (2, 'lander');
    INSERT INTO rung (id, repo_id, name) VALUES (1, 1, 'dev'), (2, 1, 'prod');
    INSERT INTO project (id, tracker, source_id, title, url) VALUES
      (1, 'linear', 'p1', 'Billing', 'https://linear.app/acme/project/billing'),
      (2, 'github', 'p2', 'Lander', 'https://github.com/users/GClunies/projects/2');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES
      (1, 1, 'linear', 'DATA', 'i1', 'DATA-1', 'Rate limit the login', '', 'https://linear.app/acme/issue/DATA-1', 'open'),
      (2, 1, 'linear', 'DATA', 'i2', 'DATA-2', 'Retry the export job', '', 'https://linear.app/acme/issue/DATA-2', 'open'),
      (3, 1, 'linear', 'DATA', 'i3', 'DATA-3', 'Show the invoice total', 'The invoice page shows the total of each line.
It rounds each total to cents.', 'https://linear.app/acme/issue/DATA-3', 'open'),
      (4, 1, 'linear', 'DATA', 'i4', 'DATA-4', 'Email the invoice', '', 'https://linear.app/acme/issue/DATA-4', 'open'),
      (5, 1, 'linear', 'DATA', 'i5', 'DATA-9', 'Fix the typo in the footer', '', 'https://linear.app/acme/issue/DATA-9', 'open'),
      (6, 2, 'github', 'GClunies/lander', 'i6', '#9', 'Board: the repo view', '', 'https://github.com/GClunies/lander/issues/9', 'open'),
      (7, 2, 'github', 'GClunies/lander', 'i7', '#11', 'Telemetry for Issues', '', 'https://github.com/GClunies/lander/issues/11', 'open'),
      (8, 2, 'github', 'GClunies/lander', 'i8', '#7', 'Telemetry for GitHub PRs', '', 'https://github.com/GClunies/lander/issues/7', 'closed');
    INSERT INTO issue_project (issue_id, project_id, position) VALUES (1, 1, 0), (2, 1, 0), (3, 1, 0), (4, 1, 0), (6, 2, 0), (7, 2, 0), (8, 2, 0);
    INSERT INTO blocked_by (issue_id, blocker_id) VALUES (4, 3), (7, 8);
    INSERT INTO agent (id, repo_id, harness) VALUES (1, 1, 'fake'), (2, 2, 'fake');
    INSERT INTO work (id, agent_id, issue_id) VALUES (1, 1, 1), (2, 1, 2), (3, 1, 3), (5, 1, 5), (6, 2, 6), (8, 2, 8);
    INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state, merge_sha) VALUES
      (1, 'acme/data', 101, 'change', 1, 1, 'h1', 1, 'merged', 'm1'),
      (2, 'acme/data', 102, 'change', 2, 1, 'h2', 1, 'merged', 'm2'),
      (3, 'acme/data', 103, 'change', 3, 1, 'h3', 1, 'open', NULL),
      (5, 'acme/data', 104, 'change', 5, 1, 'h5', 1, 'open', NULL),
      (8, 'GClunies/lander', 12, 'change', 8, 1, 'h8', 1, 'merged', 'm8');
    INSERT INTO check_run (pull_request_id, commit_sha, name, state) VALUES (3, 'h3', 'test', 'failed'), (5, 'h5', 'test', 'passed');
    INSERT INTO review (source_id, pull_request_id, author, author_kind, state, submitted_at) VALUES ('r1', 5, 'alice', 'person', 'approved', 1);
    INSERT INTO deployment (rung_id, commit_sha) VALUES (1, 'm1'), (2, 'm1'), (1, 'm2');
    INSERT INTO qa_run (work_id, rung_id, commit_sha, result, reported_at) VALUES (1, 1, 'm1', 'pass', 0), (1, 2, 'm1', 'pass', 0);
  `);
  const signal = db.query("INSERT INTO signal (source_id, observed_at, pull_request_id, issue_id, fact, url) VALUES (?, ?, ?, ?, ?, ?)");
  signal.run("s1", now - 2 * 24 * 60 * minute, 1, null, "PR 101 merged", "https://github.com/acme/data/pull/101");
  signal.run("s2", now - 2 * 60 * minute, 3, null, "PR 103 opened", "https://github.com/acme/data/pull/103");
  signal.run("s3", now - 5 * minute, 3, null, "check `test` failed on PR 103", "https://github.com/acme/data/pull/103");
  signal.run("s4", now - 3 * 60 * minute, 5, null, "alice approved PR 104", "https://github.com/acme/data/pull/104");
  db.run("UPDATE issue SET body = ? WHERE id = 5", [Array.from({ length: 30 }, (_, step) => `Step ${step + 1}.`).join("\n")]);
  signal.run("s5", opened, null, 7, "#11 opened", "https://github.com/GClunies/lander/issues/11");
  db.close();
  return home;
}

const cols = 100;
const rows = 30;
const trimmed = (l: string[]) => l.map((line) => line.trimEnd());

const list = [
  " ◆ Lander                                                                ● telemetry live  read now",
  " 8 Issues  ○ 1 blocked  ○ 1 ready  ◐ 1 started  ◑ 1 CI failed  ● 1 mergeable  ◆ 1 QA  ✓ 1 landed",
  "",
  ` › data  5 Issues  ${"─".repeat(80)}`,
  "     Billing     ━━━━━━━━━━  1/4 done",
  "       DATA-2  Retry the export job                                           ◆ QA",
  "       DATA-3  Show the invoice total                                         ◑ CI failed        5m",
  "       DATA-4  Email the invoice                                              ○ blocked DATA-3",
  "     No Project  ━━━━━━━━━━  0/1 done",
  "       DATA-9  Fix the typo in the footer                                     ● mergeable        3h",
  "",
  `   lander  3 Issues  ${"─".repeat(78)}`,
  "     Lander      ━━━━━━━━━━  1/3 done",
  "           #9  Board: the repo view                                           ◐ started",
  "          #11  Telemetry for Issues                                           ○ ready           59m",
];
/** The rule on the last line of the screen, with the key hints set into it at the right. */
const bottom = (hints: string, width = cols) => ` ${"─".repeat(width - 6 - hints.length)} ${hints} ──`;
/** The rule of the list, with the action of `enter` on the selected line. */
const listBottom = (enter = "open") => bottom(`enter ${enter}  / filter  d show done  ? all keys  q quit`);
/** The lines `from` up to `to` of the list, with the marker on its line `chosen`. Line 0 is the Repo data. */
const shownList = (chosen: number, from: number, to: number) => list.slice(3 + from, 3 + to).map((line, at) => (line === "" ? line : ` ${from + at === chosen ? "›" : " "}${line.slice(2)}`));
/** What a terminal in SGR mouse mode sends for a press and a release of the left button, or for one turn of the wheel, over line `y` of the screen. */
const click = (y: number) => `\x1b[<0;10;${y + 1}M\x1b[<0;10;${y + 1}m`;
const wheel = (direction: "up" | "down", y: number) => `\x1b[<${direction === "up" ? 64 : 65};10;${y + 1}M`;

test(
  "the first frame shows each Repo, its Projects, and its Issues, and the first key works, with the network denied",
  async () => {
    const home = await seededHome(Date.now());
    await using screen = await openScreen(home, { cols, rows, wrapper: ["sandbox-exec", "-p", "(version 1)(allow default)(deny network-outbound (remote ip))"] });
    const frame = trimmed(await screen.waitFor((l) => l[14]?.includes("#11") === true));
    expect(frame.slice(0, list.length)).toEqual(list);
    // The preview of the selected Repo line sits right above the rule. A Repo has no URL, so its last line is blank.
    const preview = ["   data", "   5 Issues · 1 done", ""];
    expect(frame.slice(list.length, rows - 1)).toEqual([...Array.from({ length: rows - 1 - list.length - preview.length }, () => ""), ...preview]);
    expect(frame[rows - 1]).toBe(listBottom("close Repo"));

    screen.press("j");
    const moved = trimmed(await screen.waitFor((l) => l[4]?.startsWith(" ›") === true));
    expect(moved.slice(3, 5)).toEqual([`   data  5 Issues  ${"─".repeat(80)}`, " ›   Billing     ━━━━━━━━━━  1/4 done"]);
    expect(moved.slice(rows - 4, rows - 1)).toEqual(["   Billing", "   data · 1/4 done", "   https://linear.app/acme/project/billing"]);
  },
  { timeout: 20_000 },
);

test(
  "a Repo that config.toml does not name leaves the board with its Issues and its Project group, and the Repo that it names stays",
  async () => {
    const home = await seededHome(Date.now(), undefined, { data: bothRepos.data });
    await using screen = await openScreen(home, { cols, rows });
    const frame = trimmed(await screen.waitFor((l) => l[9]?.includes("DATA-9") === true));
    expect(frame[1]).toBe(" 5 Issues  ○ 1 blocked  ◑ 1 CI failed  ● 1 mergeable  ◆ 1 QA  ✓ 1 landed");
    expect(frame.slice(3, 10)).toEqual(list.slice(3, 10));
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
    await screen.waitFor((l) => l[14]?.includes("#11") === true);

    screen.press("j\r");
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
    await screen.waitFor((l) => l[4]?.startsWith(" ›   Billing") === true && l[rows - 1]?.includes("enter open") === true);
    screen.press("jj\r");
    const issue = trimmed(await screen.waitFor((l) => l[19]?.includes("cents") === true));
    expect(issue.slice(3, 21)).toEqual([
      " DATA-3  Show the invoice total",
      " data · Billing",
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
      "",
      " Body",
      "  The invoice page shows the total of each line.",
      "  It rounds each total to cents.",
      "",
    ]);

    screen.press("\x1b");
    await screen.waitFor((l) => l[6]?.startsWith(" ›     DATA-3") === true);
    screen.press("h");
    const closed = trimmed(await screen.waitFor((l) => l[4]?.trimEnd().endsWith("…") === true));
    // With the rows of Billing closed, the columns fit the rows that stay.
    expect(closed.slice(3, 7)).toEqual([
      `   data  5 Issues  ${"─".repeat(80)}`,
      " ›   Billing     ━━━━━━━━━━  1/4 done …",
      "     No Project  ━━━━━━━━━━  0/1 done",
      "       DATA-9  Fix the typo in the footer                                          ● mergeable   3h",
    ]);
    screen.press("l");
    expect(trimmed(await screen.waitFor((l) => l[5]?.includes("DATA-2") === true)).slice(4, 8)).toEqual([" ›   Billing     ━━━━━━━━━━  1/4 done", ...list.slice(5, 8)]);

    // enter on a Repo line closes the Repo and opens it again, and the closed Billing stays closed.
    screen.press("hk\r");
    const closedRepo = trimmed(await screen.waitFor((l) => l[3]?.includes("5 Issues …") === true));
    expect(closedRepo.slice(3, 6)).toEqual([` › data  5 Issues …  ${"─".repeat(78)}`, "", `   lander  3 Issues  ${"─".repeat(78)}`]);
    expect(closedRepo.some((line) => line.includes("Billing") || line.includes("DATA-"))).toBe(false);
    expect(closedRepo[rows - 1]).toBe(listBottom("open Repo"));
    screen.press("\r");
    const openRepo = trimmed(await screen.waitFor((l) => l[4]?.includes("Billing") === true));
    expect(openRepo.slice(3, 6)).toEqual([...list.slice(3, 4), "     Billing     ━━━━━━━━━━  1/4 done …", "     No Project  ━━━━━━━━━━  0/1 done"]);
    expect(openRepo[rows - 1]).toBe(listBottom("close Repo"));
    screen.press("jl");
    await screen.waitFor((l) => l[4]?.startsWith(" ›   Billing") === true && l[5]?.includes("DATA-2") === true);

    screen.press("d");
    // d shows each done Issue: the landed DATA-1, and #7, which merged in a Repo with no QA rungs.
    const done = trimmed(await screen.waitFor((l) => l[rows - 1]?.includes("d hide done") === true));
    expect(done.slice(3, 17)).toEqual([
      `   data  5 Issues  ${"─".repeat(80)}`,
      " ›   Billing     ━━━━━━━━━━  1/4 done",
      "       DATA-1  Rate limit the login                                           ✓ landed           2d",
      "       DATA-2  Retry the export job                                           ◆ QA",
      "       DATA-3  Show the invoice total                                         ◑ CI failed        5m",
      "       DATA-4  Email the invoice                                              ○ blocked DATA-3",
      "     No Project  ━━━━━━━━━━  0/1 done",
      "       DATA-9  Fix the typo in the footer                                     ● mergeable        3h",
      "",
      `   lander  3 Issues  ${"─".repeat(78)}`,
      "     Lander      ━━━━━━━━━━  1/3 done",
      "           #7  Telemetry for GitHub PRs                                       ✓ no QA rungs",
      "           #9  Board: the repo view                                           ◐ started",
      "          #11  Telemetry for Issues                                           ○ ready           59m",
    ]);
    screen.press("d");
    await screen.waitFor((l) => l[rows - 1] !== undefined && l[rows - 1]?.trimEnd() === listBottom() && l[5]?.includes("DATA-2") === true);

    screen.press("/invoice");
    const filtered = trimmed(await screen.waitFor((l) => l[rows - 1]?.includes("/invoice▏") === true && l[7]?.trim() === ""));
    expect(filtered.slice(3, 7)).toEqual([
      `   data  5 Issues  ${"─".repeat(80)}`,
      " ›   Billing  ━━━━━━━━━━  1/4 done",
      "       DATA-3  Show the invoice total                                         ◑ CI failed        5m",
      "       DATA-4  Email the invoice                                              ○ blocked DATA-3",
    ]);
    expect(filtered[rows - 1]).toBe(bottom("/invoice▏  enter keep  esc clear"));
    screen.press("\r");
    expect(trimmed(await screen.waitFor((l) => l[rows - 1]?.includes("/invoice ") === true))[rows - 1]).toBe(bottom("/invoice  esc clear  ? all keys  q quit"));
    screen.press("\x1b");
    expect(trimmed(await screen.waitFor((l) => l[14]?.includes("#11") === true)).slice(3, list.length)).toEqual(
      list.slice(3).map((line) => line.replace(" › data", "   data").replace("     Billing", " ›   Billing")),
    );

    screen.press("?");
    const help = trimmed(await screen.waitFor((l) => l[3]?.trimEnd() === " Keys"));
    expect(help.slice(3, 16)).toEqual([
      " Keys",
      "   j ↓     move down, or scroll the detail pane or the help down",
      "   k ↑     move up, or scroll the detail pane or the help up",
      "   h ←     close the group of the selected line",
      "   l →     open the selected group",
      "   enter   open or close the selected Repo, or open the selected Project or Issue in the detail pane",
      "   esc     close the detail pane, or clear the filter",
      "   /       filter the Issues by ID and title. enter keeps the filter, esc clears it",
      "   d       show or hide the done Issues",
      "   R       read the database again",
      "   ,       open the config menu, to change the settings of config.toml",
      "   ?       show all keys",
      "   q       quit",
    ]);
    expect(help.filter((line) => /^ {3}(e|E|n|x|r) /.test(line))).toEqual([
      "   E       end the agent of the selected Issue and close its tab, after a yes",
      "   e       edit a field of the selected Issue or Project in its Tracker",
      "   n       create an Issue in the selected Repo or Project",
      "   x       delete the selected Issue or Project in its Tracker, after a prompt",
      "   r       resend your text of a draft in the detail pane",
    ]);
    expect(help.some((line) => /^ {3}(tab|c|p|\+|-) /.test(line))).toBe(false);
    // The agent asks the user in its tab for a merge and for a draft review, so y says yes only to a promotion, and m does nothing.
    expect(help.filter((line) => /^ {3}(y|m) /.test(line))).toEqual(["   y       say yes to the promotion to prod when its Repo asks for the yes"]);
    // The rung of lander has no QA skill, so the next setup step is to name one, pinned above the rule.
    expect(help.slice(rows - 2)).toEqual([" Next: name a QA skill for the rungs of lander. Ask your agent to tune Lander.", bottom("j k wheel scroll  other key close  q quit")]);
    // The key of a revert is below the first screen of the help, so j scrolls to it.
    screen.press("j");
    await screen.waitFor((l) => l.some((line) => line.trimEnd() === "   v       revert a draft of the detail pane to the text of its Tracker"));
    screen.press("x");
    await screen.waitFor((l) => l[14]?.includes("#11") === true);

    screen.press("q");
    expect(await screen.board.exited).toBe(0);
    await screen.waitFor(screen.left);
  },
  { timeout: 30_000 },
);

test(
  "in a terminal of 24 rows, the help keeps its key hints on the last line, j, k, and the wheel scroll it, and another key closes it",
  async () => {
    const home = await seededHome(Date.now());
    await using screen = await openScreen(home);
    await screen.waitFor((l) => l[13]?.includes("#9") === true);
    const hints = bottom("j k wheel scroll  other key close  q quit", 80);

    screen.press("?");
    const first = trimmed(await screen.waitFor((l) => l[3]?.startsWith(" Keys") === true));
    // An action wider than the screen wraps under its column.
    expect(first.slice(18, 20)).toEqual(["   ⇧enter  start an agent for the selected Issue or Project, also in the detail", "           pane, the review of the PR of the review queue, or the Project review"]);
    expect(first[23]).toBe(hints);

    // The fifteenth j shows the last line, on the line above the next setup step.
    screen.press("j".repeat(15));
    const last = trimmed(await screen.waitFor((l) => l[21]?.startsWith("   click ") === true));
    expect(last.slice(16)).toEqual([
      "   x       delete the selected Issue or Project in its Tracker, after a prompt",
      "   r       resend your text of a draft in the detail pane",
      "   v       revert a draft of the detail pane to the text of its Tracker",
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
    await screen.waitFor((l) => l[13]?.includes("#9") === true);
  },
  { timeout: 20_000 },
);

test(
  "when the list fills its room, a blank line keeps the selected last line apart from its preview",
  async () => {
    const home = await seededHome(Date.now());
    await using screen = await openScreen(home, { cols: 80, rows: 20 });
    await screen.waitFor((l) => l[14]?.includes("#11") === true);
    // #11 is the eleventh line of the list and the last that shows in a terminal of 20 rows.
    screen.press("j".repeat(10));
    const frame = trimmed(await screen.waitFor((l) => l[14]?.startsWith(" ›") === true));
    expect(frame.slice(14, 18)).toEqual([" ›        #11  Telemetry for Issues                       ○ ready           59m", "", "   #11  Telemetry for Issues", "   lander · Lander · ○ ready · no agent yet"]);
  },
  { timeout: 20_000 },
);

test(
  "j, k, and the wheel scroll a long detail pane",
  async () => {
    const home = await seededHome(Date.now());
    await using screen = await openScreen(home, { cols, rows });
    await screen.waitFor((l) => l[14]?.includes("#11") === true);
    // The last line of the pane is above the rule, and the first line is under the two lines of the header and its blank line.
    const last = rows - 2;
    screen.press("jjjjjj\r");
    expect(trimmed(await screen.waitFor((l) => l[3]?.startsWith(" DATA-9") === true))[last]).toBe("  Step 12.");
    screen.press("jj");
    expect(trimmed(await screen.waitFor((l) => l[last]?.startsWith("  Step 14.") === true))[3]).toBe(" https://linear.app/acme/issue/DATA-9");
    screen.press("k");
    expect(trimmed(await screen.waitFor((l) => l[last]?.startsWith("  Step 13.") === true))[3]).toBe(" data · No Project");
    screen.press(wheel("down", 10).repeat(2));
    await screen.waitFor((l) => l[last]?.startsWith("  Step 15.") === true);
    screen.press(wheel("up", 10));
    expect(trimmed(await screen.waitFor((l) => l[last]?.startsWith("  Step 14.") === true))[3]).toBe(" https://linear.app/acme/issue/DATA-9");
  },
  { timeout: 20_000 },
);

test(
  "in a list taller than the screen, the wheel moves the selection with the list so the selected line keeps its place, at each end it moves the selection to the first or the last line, and enter opens the line that it selected",
  async () => {
    const home = await seededHome(Date.now());
    // The list has room for 8 of its 12 lines, and each turn of the wheel moves one line.
    await using screen = await openScreen(home, { cols, rows: 16 });
    await screen.waitFor((l) => l[9]?.includes("DATA-9") === true);
    screen.press("jjj");
    expect(trimmed(await screen.waitFor((l) => l[6]?.startsWith(" ›     DATA-3") === true)).slice(3, 11)).toEqual(shownList(3, 0, 8));

    // Three turns down move the list and the selection three lines, so the selected line stays on line 6 of the screen, now on DATA-9.
    screen.press(wheel("down", 5).repeat(3));
    const below = trimmed(await screen.waitFor((l) => l[6]?.startsWith(" ›     DATA-9") === true));
    expect(below.slice(3, 11)).toEqual(shownList(6, 3, 11));
    expect(below[12]).toBe("   DATA-9  Fix the typo in the footer");

    // At the end of the list, the selection moves on over the blank line between the Repos to the last line, and stops there.
    screen.press(wheel("down", 5).repeat(10));
    const last = trimmed(await screen.waitFor((l) => l[10]?.startsWith(" ›") === true));
    expect(last.slice(3, 11)).toEqual(shownList(11, 4, 12));
    expect(last[12]).toBe("   #11  Telemetry for Issues");

    screen.press(wheel("up", 5).repeat(20));
    expect(trimmed(await screen.waitFor((l) => l[3]?.startsWith(" › data") === true)).slice(3, 11)).toEqual(list.slice(3, 11));

    screen.press(wheel("down", 5).repeat(3));
    const wheeled = trimmed(await screen.waitFor((l) => l[3]?.startsWith(" ›     DATA-3") === true));
    expect(wheeled.slice(3, 11)).toEqual(shownList(3, 3, 11));
    expect(wheeled[12]).toBe("   DATA-3  Show the invoice total");
    screen.press("\r");
    await screen.waitFor((l) => l[3]?.trimEnd() === " DATA-3  Show the invoice total" && l[4]?.trimEnd() === " data · Billing");
  },
  { timeout: 20_000 },
);

test(
  "in a list that fits on the screen, the wheel moves the selection line by line over the blank line between the Repos, down to the last line and up to the first",
  async () => {
    const home = await seededHome(Date.now());
    await using screen = await openScreen(home, { cols, rows });
    await screen.waitFor((l) => l[14]?.includes("#11") === true);
    screen.press(wheel("down", 5).repeat(7));
    const lander = trimmed(await screen.waitFor((l) => l[11]?.startsWith(" › lander") === true));
    expect(lander.slice(3, 15)).toEqual(shownList(8, 0, 12));
    expect(lander[rows - 1]).toBe(listBottom("close Repo"));
    screen.press(wheel("up", 5));
    await screen.waitFor((l) => l[9]?.startsWith(" ›     DATA-9") === true);
    screen.press(wheel("down", 5).repeat(20));
    expect(trimmed(await screen.waitFor((l) => l[14]?.startsWith(" ›") === true)).slice(3, 15)).toEqual(shownList(11, 0, 12));
    screen.press(wheel("up", 5).repeat(20));
    expect(trimmed(await screen.waitFor((l) => l[3]?.startsWith(" › data") === true)).slice(3, 15)).toEqual(list.slice(3));
  },
  { timeout: 20_000 },
);

test(
  "a click on a Project line or an Issue line opens it in the detail pane, a click on a Repo line closes and opens the Repo, and a click in the filter keeps the filter",
  async () => {
    const home = await seededHome(Date.now());
    await using screen = await openScreen(home, { cols, rows });
    await screen.waitFor((l) => l[14]?.includes("#11") === true);

    screen.press(click(4));
    await screen.waitFor((l) => l[3]?.trimEnd() === " Billing  1/4 done");
    screen.press("\x1b");
    await screen.waitFor((l) => l[4]?.startsWith(" ›   Billing") === true);
    screen.press(click(6));
    await screen.waitFor((l) => l[3]?.trimEnd() === " DATA-3  Show the invoice total");
    screen.press("\x1b");
    await screen.waitFor((l) => l[6]?.startsWith(" ›     DATA-3") === true);

    // A click on the blank line between two Repos does nothing, and a click on a Repo line closes the Repo.
    screen.press(click(10) + click(11));
    const closedRepo = trimmed(await screen.waitFor((l) => l[11]?.includes("3 Issues …") === true));
    expect(closedRepo.slice(10, 13)).toEqual(["", ` › lander  3 Issues …  ${"─".repeat(76)}`, ""]);
    screen.press(click(11));
    expect(trimmed(await screen.waitFor((l) => l[12]?.includes("Lander") === true)).slice(11, 15)).toEqual([` › lander  3 Issues  ${"─".repeat(78)}`, ...list.slice(12, 15)]);

    screen.press("/invoice");
    await screen.waitFor((l) => l[rows - 1]?.includes("/invoice▏") === true && l[7]?.trim() === "");
    screen.press(click(6));
    await screen.waitFor((l) => l[3]?.trimEnd() === " DATA-4  Email the invoice");
    screen.press("\x1b");
    const kept = trimmed(await screen.waitFor((l) => l[6]?.startsWith(" ›     DATA-4") === true));
    expect(kept[rows - 1]).toBe(bottom("/invoice  esc clear  ? all keys  q quit"));
  },
  { timeout: 20_000 },
);

test(
  "the board draws the rows again when they change, with no restart",
  async () => {
    const home = await seededHome(Date.now());
    await using screen = await openScreen(home, { cols, rows });
    await screen.waitFor((l) => l[14]?.includes("#11") === true);

    const db = openUserDatabase(home);
    db.run("UPDATE check_run SET state = 'passed' WHERE pull_request_id = 3");
    db.run("INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES (9, 2, 'github', 'GClunies/lander', 'i9', '#15', 'Board chat input', '', 'https://github.com/GClunies/lander/issues/15', 'open'); INSERT INTO issue_project (issue_id, project_id, position) VALUES (9, 2, 0)");
    db.run("INSERT INTO blocked_by (issue_id, blocker_id) VALUES (9, 6)");
    db.close();

    const frame = trimmed(await screen.waitFor((l) => l[15]?.includes("#15") === true && l[6]?.includes("mergeable") === true));
    expect(frame[1]).toBe(" 9 Issues  ○ 2 blocked  ○ 1 ready  ◐ 1 started  ● 2 mergeable  ◆ 1 QA  ✓ 1 landed  ✓ 1 no QA rungs");
    expect(frame[6]).toBe("       DATA-3  Show the invoice total                                         ● mergeable        5m");
    expect(frame[15]).toBe("          #15  Board chat input                                               ○ blocked #9");
  },
  { timeout: 20_000 },
);

test(
  "R reads the database again, and the ages count from that time",
  async () => {
    const now = Date.now();
    const home = await seededHome(now, now - 60 * minute + 5000);
    await using screen = await openScreen(home, { cols, rows });
    await screen.waitFor((l) => l[14]?.trimEnd().endsWith("59m") === true);
    // The signal of #11 is 1h old 5 seconds after the seed.
    await Bun.sleep(now + 5500 - Date.now());
    expect(screen.lines()[14]?.trimEnd()).toEndWith("59m");
    screen.press("R");
    expect(trimmed(await screen.waitFor((l) => l[14]?.trimEnd().endsWith(" 1h") === true))[14]).toBe(
      "          #11  Telemetry for Issues                                           ○ ready            1h",
    );
  },
  { timeout: 20_000 },
);
