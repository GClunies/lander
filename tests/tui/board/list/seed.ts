import { expect } from "bun:test";
import { openUserDatabase } from "../../../../src/core/database.ts";
import { configureRepos, type openScreen } from "../../screen.ts";
import { scratchFolder } from "../../../scratch.ts";

export const minute = 60_000;

/**
 * The Repos of `config.toml`: data, whose rungs the database has, and lander, whose rung dev has no QA skill, so the next setup step is to
 * name one. The database has no rung of lander, so the rung changes no row of the board.
 */
export const bothRepos = {
  data: "rungs = []\n",
  lander: '[[rungs]]\nname = "dev"\nlive = [{ kind = "branch", branch = "develop" }]\npromote = { kind = "none" }\n',
};

/**
 * A home folder with a database of two Repos: Issues in four phases, two of them closed, and two Issues that no agent has. `opened` is the time of the
 * signal of #11. The default keeps the age of #11 at 59m for one minute after `now`, so a slow start of the board shows the same ages.
 * `config.toml` names the Repos of `configured`, each with its `keys`. data names the Linear team of its Issues, so `n` on a line of data
 * opens the form of a new Issue.
 */
export async function seededHome(now: number, opened = now - 59 * minute, configured: Readonly<Record<string, string>> = bothRepos, keys: Readonly<Record<string, string>> = { data: 'linear = ["DATA"]\n' }): Promise<string> {
  const home = scratchFolder("lander-home-");
  await configureRepos(home, configured, keys);
  const db = openUserDatabase(home);
  db.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data'), (2, 'lander');
    INSERT INTO rung (id, repo_id, name) VALUES (1, 1, 'dev'), (2, 1, 'prod');
    INSERT INTO project (id, tracker, source_id, title, url) VALUES
      (1, 'linear', 'p1', 'Billing', 'https://linear.app/acme/project/billing'),
      (2, 'github', 'p2', 'Lander', 'https://github.com/users/GClunies/projects/2');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state, status, status_position, phase, estimate) VALUES
      (1, 1, 'linear', 'DATA', 'i1', 'DATA-1', 'Rate limit the login', '', 'https://linear.app/acme/issue/DATA-1', 'closed', '{"id":"w5","name":"Done"}', 1, 'completed', NULL),
      (2, 1, 'linear', 'DATA', 'i2', 'DATA-2', 'Retry the export job', '', 'https://linear.app/acme/issue/DATA-2', 'open', '{"id":"w4","name":"In QA"}', 3, 'started', 5),
      (3, 1, 'linear', 'DATA', 'i3', 'DATA-3', 'Show the invoice total', 'The invoice page shows the total of each line.
It rounds each total to cents.', 'https://linear.app/acme/issue/DATA-3', 'open', '{"id":"w2","name":"In Progress"}', 1, 'started', 3),
      (4, 1, 'linear', 'DATA', 'i4', 'DATA-4', 'Email the invoice', '', 'https://linear.app/acme/issue/DATA-4', 'open', '{"id":"w1","name":"Todo"}', 1, 'planned', NULL),
      (5, 1, 'linear', 'DATA', 'i5', 'DATA-9', 'Fix the typo in the footer', '', 'https://linear.app/acme/issue/DATA-9', 'open', '{"id":"w3","name":"In Review"}', 2, 'started', NULL),
      (6, 2, 'github', 'GClunies/lander', 'i6', '#9', 'Board: the repo view', '', 'https://github.com/GClunies/lander/issues/9', 'open', '{"id":"IS_kgAE","name":"In progress"}', 3, 'started', NULL),
      (7, 2, 'github', 'GClunies/lander', 'i7', '#11', 'Telemetry for Issues', '', 'https://github.com/GClunies/lander/issues/11', 'open', '{"id":"IS_kgAC","name":"Backlog"}', 1, 'backlog', NULL),
      (8, 2, 'github', 'GClunies/lander', 'i8', '#7', 'Telemetry for GitHub PRs', '', 'https://github.com/GClunies/lander/issues/7', 'closed', '{"id":"IS_kgAF","name":"Done"}', 5, 'completed', NULL);
    INSERT INTO issue_project (issue_id, project_id, position) VALUES (1, 1, 0), (2, 1, 0), (3, 1, 0), (4, 1, 0), (6, 2, 0), (7, 2, 0), (8, 2, 0);
    INSERT INTO blocked_by (issue_id, blocker_id) VALUES (4, 3), (7, 8);
    INSERT INTO agent (id, repo_id, harness) VALUES (1, 1, 'fake'), (2, 2, 'fake');
    INSERT INTO work (id, agent_id, issue_id) VALUES (1, 1, 1), (2, 1, 2), (3, 1, 3), (5, 1, 5), (6, 2, 6), (8, 2, 8);
    INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state, merge_sha, push_runs_read) VALUES
      (1, 'acme/data', 101, 'change', 1, 1, 'h1', 1, 'merged', 'm1', 1),
      (2, 'acme/data', 102, 'change', 2, 1, 'h2', 1, 'merged', 'm2', 1),
      (3, 'acme/data', 103, 'change', 3, 1, 'h3', 1, 'open', NULL, 0),
      (5, 'acme/data', 104, 'change', 5, 1, 'h5', 1, 'open', NULL, 0),
      (8, 'GClunies/lander', 12, 'change', 8, 1, 'h8', 1, 'merged', 'm8', 1);
    INSERT INTO check_run (pull_request_id, commit_sha, name, state) VALUES (3, 'h3', 'test', 'failed'), (5, 'h5', 'test', 'passed');
    INSERT INTO review (source_id, pull_request_id, author, author_kind, state, submitted_at) VALUES ('r1', 5, 'alice', 'person', 'approved', 1);
    INSERT INTO deployment (rung_id, commit_sha) VALUES (1, 'm1'), (2, 'm1'), (1, 'm2');
    INSERT INTO qa_run (work_id, rung_id, commit_sha, result, reported_at) VALUES (1, 1, 'm1', 'pass', 0), (1, 2, 'm1', 'pass', 0);
  `);
  const signal = db.query("INSERT INTO signal (source_id, step, observed_at, pull_request_id, issue_id, fact, url) VALUES (?, ?, ?, ?, ?, ?, ?)");
  signal.run("s1", "merged", now - 2 * 24 * 60 * minute, 1, null, "PR 101 merged", "https://github.com/acme/data/pull/101");
  signal.run("s2", "pr", now - 2 * 60 * minute, 3, null, "PR 103 opened", "https://github.com/acme/data/pull/103");
  signal.run("s3", "ci", now - 5 * minute, 3, null, "check `test` failed on PR 103", "https://github.com/acme/data/pull/103");
  signal.run("s4", "review", now - 3 * 60 * minute, 5, null, "alice approved PR 104", "https://github.com/acme/data/pull/104");
  db.run("UPDATE issue SET body = ? WHERE id = 5", [Array.from({ length: 30 }, (_, step) => `Step ${step + 1}.`).join("\n")]);
  signal.run("s5", "opened", opened, null, 7, "#11 opened", "https://github.com/GClunies/lander/issues/11");
  db.close();
  return home;
}

export const cols = 100;
export const rows = 30;
export const trimmed = (l: string[]) => l.map((line) => line.trimEnd());

/**
 * The line of an owner on a board `width` columns wide: its name in the center of the width, then its counts, with ` …` in the counts when
 * it is closed, between two rules that reach from the fourth column to the last but one, and the marker when it is selected. The owner of
 * the seeded Repos, which have no GitHub repository in `config.toml`, is `No owner`.
 */
export function ownerLine(counts: string, { chosen = false, name = "No owner", width = cols } = {}): string {
  const before = " ".padStart(Math.floor((width - name.length) / 2) - 3, "─");
  return `${chosen ? " › " : "   "}${before}${name}  ${counts} `.padEnd(width - 1, "─");
}

export const list = [
  " ◆ Lander                                                                ● telemetry live  read now",
  " 8 Issues  ○ 1 Backlog  ◔ 1 Planned  ◑ 4 Started  ✓ 2 Completed",
  "",
  ownerLine("2 Repos · 6 Issues", { chosen: true }),
  "   data  4 Issues                             Phase  Status       Est  Blockers  PR         Updated",
  "     Billing     ━━━━━━━━━━  1/4 closed",
  "       DATA-2  Retry the export job             ◑    In QA          5",
  "       DATA-3  Show the invoice total           ◑    In Progress    3            CI failed       5m",
  "       DATA-4  Email the invoice                ◔    Todo              DATA-3",
  "     No Project  ━━━━━━━━━━  0/1 closed",
  "       DATA-9  Fix the typo in the footer       ◑    In Review                   can merge       3h",
  "",
  "   lander  2 Issues                           Phase  Status       Est  Blockers  PR         Updated",
  "     Lander      ━━━━━━━━━━  1/3 closed",
  "           #9  Board: the repo view             ◑    In progress",
  "          #11  Telemetry for Issues             ○    Backlog                                    59m",
];
/** The rule on the last line of the screen, with the key hints set into it at the right. */
export const bottom = (hints: string, width = cols) => ` ${"─".repeat(width - 6 - hints.length)} ${hints} ──`;
/** The rule of the list, with the action of `enter` on the selected line. An owner line and a Repo line, which `enter` opens or closes by name, do not name `c`. */
export const listBottom = (enter = "open") => bottom(`enter ${enter}  / filter  d show closed  ${enter === "open" ? "c columns  " : ""}? all keys  q quit`);
/**
 * The lines `from` up to `to` of the list `lines`, with the marker on its line `chosen`. The Repo line `cover` takes the place of the line
 * `from`. In the list of the seeded Repos, line 0 is the owner line, line 1 is the Repo data, and line 9 is the Repo lander.
 */
export const shownList = (chosen: number, from: number, to: number, { cover = from, lines = list.slice(3) } = {}) =>
  [cover, ...Array.from({ length: to - from - 1 }, (_, at) => from + 1 + at)].map((at) => (lines[at] === "" ? "" : ` ${at === chosen ? "›" : " "}${lines[at]?.slice(2)}`));
/** The headings of the seeded list, which are underlined on a Repo line. */
export const headings = ["Phase", "Status", "Est", "Blockers", "PR", "Updated"];
/** The height of a terminal with room for 3 lines of the list, on the lines 3 to 5 of the screen, and for no preview. */
export const shortRows = 7;
/**
 * Sends `input` one time for each step to a board in a terminal of `shortRows`, and checks the 3 lines of the list after it. A step is the
 * selected line, the line that the list shows from, and the Repo line that covers that line, if one does.
 */
export async function walk(screen: Awaited<ReturnType<typeof openScreen>>, input: string, steps: [chosen: number, from: number, cover?: number][], lines?: string[]) {
  for (const [chosen, from, cover] of steps) {
    const shown = shownList(chosen, from, from + 3, { cover, lines });
    const marked = shown.findIndex((line) => line.startsWith(" ›"));
    screen.press(input);
    expect(trimmed(await screen.waitFor((l) => l.some((line) => line.trimEnd() === shown[marked]))).slice(3, 6)).toEqual(shown);
  }
}
/** What a terminal in SGR mouse mode sends for one turn of the wheel over line `y` of the screen. */
export const wheel = (direction: "up" | "down", y: number) => `\x1b[<${direction === "up" ? 64 : 65};10;${y + 1}M`;
