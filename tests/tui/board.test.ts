import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openUserDatabase } from "../../src/core/database.ts";
import { openScreen, quietTelemetry } from "./screen.ts";

const minute = 60_000;

/**
 * A home folder with a database of two Repos: each stage of a payload, and two Issues that no mission has. `opened` is the time of the
 * signal of #11. The default keeps the age of #11 at 59m for one minute after `now`, so a slow start of the board shows the same ages.
 */
async function seededHome(now: number, opened = now - 59 * minute): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), "lander-home-"));
  const db = openUserDatabase(home);
  db.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data'), (2, 'lander');
    INSERT INTO rung (id, repo_id, name) VALUES (1, 1, 'dev'), (2, 1, 'prod');
    INSERT INTO project (id, tracker, source_id, title, url) VALUES
      (1, 'linear', 'p1', 'Billing', 'https://linear.app/acme/project/billing'),
      (2, 'github', 'p2', 'Lander', 'https://github.com/users/GClunies/projects/2');
    INSERT INTO issue (id, repo_id, project_id, tracker, source_id, key, title, body, url, state) VALUES
      (1, 1, 1, 'linear', 'i1', 'DATA-1', 'Rate limit the login', '', 'https://linear.app/acme/issue/DATA-1', 'open'),
      (2, 1, 1, 'linear', 'i2', 'DATA-2', 'Retry the export job', '', 'https://linear.app/acme/issue/DATA-2', 'open'),
      (3, 1, 1, 'linear', 'i3', 'DATA-3', 'Show the invoice total', 'The invoice page shows the total of each line.
It rounds each total to cents.', 'https://linear.app/acme/issue/DATA-3', 'open'),
      (4, 1, 1, 'linear', 'i4', 'DATA-4', 'Email the invoice', '', 'https://linear.app/acme/issue/DATA-4', 'open'),
      (5, 1, NULL, 'linear', 'i5', 'DATA-9', 'Fix the typo in the footer', '', 'https://linear.app/acme/issue/DATA-9', 'open'),
      (6, 2, 2, 'github', 'i6', '#9', 'Board: the repo view', '', 'https://github.com/GClunies/lander/issues/9', 'open'),
      (7, 2, 2, 'github', 'i7', '#11', 'Telemetry for Issues', '', 'https://github.com/GClunies/lander/issues/11', 'open'),
      (8, 2, 2, 'github', 'i8', '#7', 'Telemetry for GitHub PRs', '', 'https://github.com/GClunies/lander/issues/7', 'closed');
    INSERT INTO blocked_by (issue_id, blocker_id) VALUES (4, 3), (7, 8);
    INSERT INTO mission (id, repo_id, harness) VALUES (1, 1, 'fake'), (2, 2, 'fake');
    INSERT INTO payload (id, mission_id, issue_id) VALUES (1, 1, 1), (2, 1, 2), (3, 1, 3), (5, 1, 5), (6, 2, 6), (8, 2, 8);
    INSERT INTO pull_request (id, github_repo, number, role, payload_id, opened_at, head_sha, head_committed_at, state, merge_sha) VALUES
      (1, 'acme/data', 101, 'change', 1, 1, 'h1', 1, 'merged', 'm1'),
      (2, 'acme/data', 102, 'change', 2, 1, 'h2', 1, 'merged', 'm2'),
      (3, 'acme/data', 103, 'change', 3, 1, 'h3', 1, 'open', NULL),
      (5, 'acme/data', 104, 'change', 5, 1, 'h5', 1, 'open', NULL),
      (8, 'GClunies/lander', 12, 'change', 8, 1, 'h8', 1, 'merged', 'm8');
    INSERT INTO check_run (pull_request_id, commit_sha, name, state) VALUES (3, 'h3', 'test', 'failed'), (5, 'h5', 'test', 'passed');
    INSERT INTO review (source_id, pull_request_id, author, author_kind, state, submitted_at) VALUES ('r1', 5, 'alice', 'person', 'approved', 1);
    INSERT INTO deployment (rung_id, commit_sha) VALUES (1, 'm1'), (2, 'm1'), (1, 'm2');
    INSERT INTO qa_run (payload_id, rung_id, commit_sha, result) VALUES (1, 1, 'm1', 'pass'), (1, 2, 'm1', 'pass');
  `);
  const signal = db.query("INSERT INTO signal (source_id, observed_at, pull_request_id, issue_id, fact, url) VALUES (?, ?, ?, ?, ?, ?)");
  signal.run("s1", now - 2 * 24 * 60 * minute, 1, null, "PR 101 merged", "https://github.com/acme/data/pull/101");
  signal.run("s2", now - 2 * 60 * minute, 3, null, "PR 103 opened", "https://github.com/acme/data/pull/103");
  signal.run("s3", now - 5 * minute, 3, null, "check `test` failed on PR 103", "https://github.com/acme/data/pull/103");
  signal.run("s4", now - 3 * 60 * minute, 5, null, "alice approved PR 104", "https://github.com/acme/data/pull/104");
  db.run("UPDATE issue SET body = ? WHERE id = 5", [Array.from({ length: 30 }, (_, step) => `Step ${step + 1}.`).join("\n")]);
  signal.run("s5", opened, null, 7, "#11 opened", "https://github.com/GClunies/lander/issues/11");
  db.close();
  // Telemetry writes facts to the database, so a quiet telemetry keeps the rows of each test as the seed wrote them.
  await quietTelemetry(home);
  return home;
}

const cols = 100;
const rows = 30;
const trimmed = (l: string[]) => l.map((line) => line.trimEnd());

const list = [
  "Lander  8 Issues · 2 planned · 1 working · 1 CI · 1 mergeable · 1 QA · 1 landed · 1 no QA rungs",
  "▸ data 5",
  "    Billing · 1/4 landed",
  "      DATA-2  Retry the export job                QA · live on dev, waiting for the QA report",
  "      DATA-3  Show the invoice total              CI · check `test` failed                        5m",
  "      DATA-4  Email the invoice                   planned · blocked by DATA-3",
  "    No Project · 0/1 landed",
  "      DATA-9  Fix the typo in the footer          mergeable · approved by alice                   3h",
  "  lander 3",
  "    Lander · 0/3 landed",
  "      #7      Telemetry for GitHub PRs            no QA rungs · merged, and the Repo has no QA…",
  "      #9      Board: the repo view                working · no PR yet",
  "      #11     Telemetry for Issues                planned · no mission yet                       59m",
];
const listFooter = "enter open · / filter · d show landed · ? all keys · q quit";
// The chat box takes 30 percent of the 30 lines: its rule, 7 lines for the answer, and the input line. The home folder has no config.toml, so the
// first line of the answer names the setup.
const chatBox = [
  `── Chat ${"─".repeat(cols - 8)}`,
  "  No config.toml yet. Type /lander-setup in the chat box to configure Lander.",
  ...Array.from({ length: 6 }, () => ""),
  "  tab ask about the planned work",
];

test(
  "the first frame shows each Repo, its Projects, and its Issues, and the first key works, with the network denied",
  async () => {
    const home = await seededHome(Date.now());
    await using screen = openScreen(home, cols, rows, ["sandbox-exec", "-p", "(version 1)(allow default)(deny network-outbound (remote ip))"]);
    const frame = trimmed(await screen.waitFor((l) => l[12]?.includes("#11") === true));
    expect(frame.slice(0, list.length)).toEqual(list);
    expect(frame.slice(list.length, rows - 1)).toEqual([...Array.from({ length: rows - 1 - list.length - chatBox.length }, () => ""), ...chatBox]);
    expect(frame[rows - 1]).toBe(listFooter);

    screen.press("j");
    const moved = trimmed(await screen.waitFor((l) => l[2]?.startsWith("▸") === true));
    expect(moved.slice(1, 3)).toEqual(["  data 5", "▸   Billing · 1/4 landed"]);
  },
  { timeout: 20_000 },
);

test(
  "the keys open the detail pane, close and open a group, filter, show the landed rows, list all keys, and quit",
  async () => {
    const home = await seededHome(Date.now());
    await using screen = openScreen(home, cols, rows);
    await screen.waitFor((l) => l[12]?.includes("#11") === true);

    screen.press("j\r");
    const project = trimmed(await screen.waitFor((l) => l[9]?.includes("blocked by DATA-3") === true));
    expect(project.slice(1, 11)).toEqual([
      "Billing · 1/4 landed",
      "https://linear.app/acme/project/billing",
      "",
      "Issues",
      "  DATA-1  Rate limit the login    landed",
      "  DATA-2  Retry the export job    QA",
      "  DATA-3  Show the invoice total  CI",
      "  DATA-4  Email the invoice       planned",
      "          blocked by DATA-3",
      "",
    ]);
    expect(project[rows - 1]).toBe("j k scroll · esc close · ? all keys · q quit");

    screen.press("\x1b");
    await screen.waitFor((l) => l[2]?.startsWith("▸   Billing") === true && l[rows - 1]?.startsWith("enter open") === true);
    screen.press("jj\r");
    const issue = trimmed(await screen.waitFor((l) => l[12]?.includes("cents") === true));
    expect(issue.slice(1, 14)).toEqual([
      "DATA-3  Show the invoice total",
      "data · Billing · https://linear.app/acme/issue/DATA-3",
      "CI · check `test` failed",
      "",
      "PRs",
      "  PR 103 open  https://github.com/acme/data/pull/103",
      "Signals",
      "   5m  check `test` failed on PR 103",
      "   2h  PR 103 opened",
      "Body",
      "  The invoice page shows the total of each line.",
      "  It rounds each total to cents.",
      "",
    ]);

    screen.press("\x1b");
    await screen.waitFor((l) => l[4]?.startsWith("▸     DATA-3") === true);
    screen.press("h");
    const closed = trimmed(await screen.waitFor((l) => l[2]?.trimEnd().endsWith("…") === true));
    expect(closed.slice(1, 5)).toEqual(["  data 5", "▸   Billing · 1/4 landed …", "    No Project · 0/1 landed", ...list.slice(7, 8)]);
    screen.press("l");
    expect(trimmed(await screen.waitFor((l) => l[3]?.includes("DATA-2") === true)).slice(2, 6)).toEqual(["▸   Billing · 1/4 landed", ...list.slice(3, 6)]);

    screen.press("d");
    const landed = trimmed(await screen.waitFor((l) => l[rows - 1]?.includes("d hide landed") === true));
    expect(landed[3]).toBe("      DATA-1  Rate limit the login                landed · QA passed on prod                      2d");
    expect(landed[4]).toBe(list[3]);
    screen.press("d");
    await screen.waitFor((l) => l[rows - 1] !== undefined && l[rows - 1]?.trimEnd() === listFooter && l[3]?.includes("DATA-2") === true);

    screen.press("/invoice");
    const filtered = trimmed(await screen.waitFor((l) => l[rows - 1]?.startsWith("/invoice▏") === true && l[5]?.trim() === ""));
    expect(filtered.slice(1, 5)).toEqual([
      "  data 5",
      "▸   Billing · 1/4 landed",
      "      DATA-3  Show the invoice total                                CI · check `test` failed      5m",
      "      DATA-4  Email the invoice                                     planned · blocked by DATA-3",
    ]);
    expect(filtered[rows - 1]).toBe("/invoice▏  enter keep · esc clear");
    screen.press("\r");
    expect(trimmed(await screen.waitFor((l) => l[rows - 1]?.startsWith("/invoice ") === true))[rows - 1]).toBe("/invoice  esc clear · ? all keys · q quit");
    screen.press("\x1b");
    expect(trimmed(await screen.waitFor((l) => l[12]?.includes("#11") === true)).slice(1, list.length)).toEqual(
      list.slice(1).map((line) => line.replace("▸ data", "  data").replace("    Billing", "▸   Billing")),
    );

    screen.press("?");
    const help = trimmed(await screen.waitFor((l) => l[1] === "Keys".padEnd(cols)));
    expect(help.slice(1, 14)).toEqual([
      "Keys",
      "  j ↓    move down, or scroll the detail pane or the help down",
      "  k ↑    move up, or scroll the detail pane or the help up",
      "  h ←    close the group of the selected line",
      "  l →    open the selected group",
      "  enter  open the selected Project or Issue in the detail pane",
      "  esc    close the detail pane, or clear the filter",
      "  /      filter the Issues by ID and title. enter keeps the filter, esc clears it",
      "  d      show or hide the landed Issues",
      "  R      read the database again",
      "  ,      open the config menu, to change the settings of config.toml",
      "  ?      show all keys",
      "  q      quit",
    ]);
    const chatKeys = help.findIndex((line) => line.startsWith("  tab "));
    expect(help.slice(chatKeys, chatKeys + 4)).toEqual([
      "  tab    move the focus to the chat box, and back to the board",
      "  c      hide or show the chat box",
      "  +      make the chat box taller",
      "  -      make the chat box shorter",
    ]);
    screen.press("x");
    await screen.waitFor((l) => l[12]?.includes("#11") === true);

    screen.press("q");
    expect(await screen.board.exited).toBe(0);
    await screen.waitFor(screen.left);
  },
  { timeout: 30_000 },
);

test(
  "in a terminal of 24 rows, the help keeps its footer, j and k scroll it, and another key closes it",
  async () => {
    const home = await seededHome(Date.now());
    await using screen = openScreen(home, 80, 24);
    await screen.waitFor((l) => l[12]?.includes("#11") === true);
    const footer = "j k scroll · other key close · q quit";

    screen.press("?");
    const first = trimmed(await screen.waitFor((l) => l[1]?.startsWith("Keys") === true));
    expect(first[22]).toBe("  -      make the chat box shorter");
    expect(first[23]).toBe(footer);

    screen.press("jjj");
    const last = trimmed(await screen.waitFor((l) => l[22]?.startsWith("  w ") === true));
    expect(last[1]).toBe("  k ↑    move up, or scroll the detail pane or the help up");
    expect(last[22]).toBe("  w      show the last texts that the mission of the selected line wrote");
    expect(last[23]).toBe(footer);

    screen.press("k");
    expect(trimmed(await screen.waitFor((l) => l[22]?.startsWith("  m ") === true))[1]).toBe("  j ↓    move down, or scroll the detail pane or the help down");

    screen.press("x");
    await screen.waitFor((l) => l[12]?.includes("#11") === true);
  },
  { timeout: 20_000 },
);

test(
  "j and k scroll a long detail pane",
  async () => {
    const home = await seededHome(Date.now());
    await using screen = openScreen(home, cols, rows);
    await screen.waitFor((l) => l[12]?.includes("#11") === true);
    // The last line of the pane is above the chat box.
    const last = rows - 2 - chatBox.length;
    screen.press("jjjjjj\r");
    expect(trimmed(await screen.waitFor((l) => l[1]?.startsWith("DATA-9") === true))[last]).toBe("  Step 10.");
    screen.press("jj");
    expect(trimmed(await screen.waitFor((l) => l[last]?.startsWith("  Step 12.") === true))[1]).toBe("mergeable · approved by alice");
    screen.press("k");
    expect(trimmed(await screen.waitFor((l) => l[last]?.startsWith("  Step 11.") === true))[1]).toBe(
      "data · No Project · https://linear.app/acme/issue/DATA-9",
    );
  },
  { timeout: 20_000 },
);

test(
  "the board draws the rows again when they change, with no restart",
  async () => {
    const home = await seededHome(Date.now());
    await using screen = openScreen(home, cols, rows);
    await screen.waitFor((l) => l[12]?.includes("#11") === true);

    const db = openUserDatabase(home);
    db.run("UPDATE check_run SET state = 'passed' WHERE pull_request_id = 3");
    db.run("INSERT INTO issue (id, repo_id, project_id, tracker, source_id, key, title, body, url, state) VALUES (9, 2, 2, 'github', 'i9', '#15', 'Board chat input', '', 'https://github.com/GClunies/lander/issues/15', 'open')");
    db.run("INSERT INTO blocked_by (issue_id, blocker_id) VALUES (9, 6)");
    db.close();

    const frame = trimmed(await screen.waitFor((l) => l[13]?.includes("#15") === true && l[4]?.includes("mergeable") === true));
    expect(frame[0]).toBe("Lander  9 Issues · 3 planned · 1 working · 2 mergeable · 1 QA · 1 landed · 1 no QA rungs");
    expect(frame[4]).toBe("      DATA-3  Show the invoice total              mergeable · waiting for a review                5m");
    expect(frame[13]).toBe("      #15     Board chat input                    planned · blocked by #9");
  },
  { timeout: 20_000 },
);

test(
  "R reads the database again, and the ages count from that time",
  async () => {
    const now = Date.now();
    const home = await seededHome(now, now - 60 * minute + 5000);
    await using screen = openScreen(home, cols, rows);
    await screen.waitFor((l) => l[12]?.trimEnd().endsWith("59m") === true);
    // The signal of #11 is 1h old 5 seconds after the seed.
    await Bun.sleep(now + 5500 - Date.now());
    expect(screen.lines()[12]?.trimEnd()).toEndWith("59m");
    screen.press("R");
    expect(trimmed(await screen.waitFor((l) => l[12]?.trimEnd().endsWith(" 1h") === true))[12]).toBe(
      "      #11     Telemetry for Issues                planned · no mission yet                        1h",
    );
  },
  { timeout: 20_000 },
);
