import { expect, test } from "bun:test";
import { boxLines, chatLines } from "../../src/board/chat.ts";
import { headerLines, hintParts, itemText, type Line, line } from "../../src/board/lines.ts";
import { columnsOf, itemLine, previewLines } from "../../src/board/list.ts";
import { issueLines, keyLines } from "../../src/board/panes.ts";
import { itemsOf } from "../../src/board/tree.ts";
import type { Stage } from "../../src/core/stage.ts";
import type { IssueWork, Work } from "../../src/core/work.ts";

const now = 1_000_000_000;
const text = (lines: Line[]) => lines.map((line) => line.parts.map((part) => part.text).join("").trimEnd());

function issue(id: number, title: string, stage: Stage): IssueWork {
  return { id, repo_id: 1, project_id: null, key: `#${id}`, title, body: "", url: `https://github.com/acme/data/issues/${id}`, stage, changed_at: now, mission_id: null, plan_id: null };
}

const work: Work = {
  repos: [{ id: 1, name: "data" }],
  projects: [],
  issues: [
    issue(1, "Add invoice export", { kind: "planned", waits: "mission", reason: "no mission yet" }),
    issue(2, "Backfill invoice totals", { kind: "planned", waits: "blockers", reason: "blocked by #1" }),
    issue(3, "Round each line to cents", { kind: "no-qa-rungs", reason: "merged, and the Repo has no QA rungs" }),
    issue(4, "Show the currency", { kind: "planned", waits: "slot", reason: "waiting for an auto slot (2/2)" }),
  ],
  requests: [],
  blockedBy: [],
  missions: [],
  plans: [],
};
const items = itemsOf(work, { closed: new Set(), filter: "", landed: true });
const rows = (size: number) => {
  const columns = columnsOf(items, new Map(), size);
  return text(items.map((item) => itemLine(item, new Map(), columns, now, size, false)));
};

test("a row leaves out the reason that only repeats its stage, and the preview and the chat keep each reason", () => {
  expect(rows(120)).toEqual([
    "   data  4 Issues  ────────────────────────────────────────────────────────────────────────────────────────────────────",
    "     No Project  ━━━━━━━━━━  0/4 landed",
    "       #1  Add invoice export                                        ○ planned                                      now",
    "       #2  Backfill invoice totals                                   ○ planned      blocked by #1                   now",
    "       #3  Round each line to cents                                  ✓ no QA rungs                                  now",
    "       #4  Show the currency                                         ○ planned      waiting for an auto slot (2/2)  now",
  ]);
  const [, , first, , third] = items;
  if (first === undefined || third === undefined) throw new Error("The list has no Issue lines.");
  expect(text(previewLines(first, work, new Map(), 100))[1]).toBe("   data · No Project · ○ planned · no mission yet");
  expect(text(previewLines(third, work, new Map(), 100))[1]).toBe("   data · No Project · ✓ no QA rungs · merged, and the Repo has no QA rungs");
  expect(itemText(first, new Map())).toBe("    #1 Add invoice export · planned · no mission yet");
});

test("a short reason that adds to its stage keeps the reason column on a wide board", () => {
  const short: Work = { ...work, issues: [issue(5, "Start the export mission", { kind: "working", reason: "no PR yet" })] };
  const lines = itemsOf(short, { closed: new Set(), filter: "", landed: true });
  const columns = columnsOf(lines, new Map(), 100);
  expect(text(lines.map((item) => itemLine(item, new Map(), columns, now, 100, false)))[2]).toContain("◐ working  no PR yet");
});

test("a narrow board leaves out the reason column first, and keeps the stage and the age", () => {
  expect(rows(64).slice(2)).toEqual([
    "       #1  Add invoice export                ○ planned      now",
    "       #2  Backfill invoice totals           ○ planned      now",
    "       #3  Round each line to cents          ✓ no QA rungs  now",
    "       #4  Show the currency                 ○ planned      now",
  ]);
});

test("the header leaves out the last counts of the stages that do not fit in the width", () => {
  const telemetry = { kind: "runs" } as const;
  const read = { at: now, now };
  expect(text(headerLines(work, telemetry, "/home", read, 60)).slice(0, 2)).toEqual([" ◆ Lander                        ● telemetry live  read now", " 4 Issues  ○ 3 planned  ✓ 1 no QA rungs"]);
  expect(text(headerLines(work, telemetry, "/home", read, 30))[1]).toBe(" 4 Issues  ○ 3 planned");
});

test("failed CI reads CI failed in its row, apart from CI that waits, and the header counts the two apart", () => {
  const ci: Work = {
    ...work,
    issues: [issue(1, "Add invoice export", { kind: "ci", failed: false, reason: "waiting for check `test`" }), issue(2, "Backfill invoice totals", { kind: "ci", failed: true, reason: "check `test` failed" })],
  };
  const lines = itemsOf(ci, { closed: new Set(), filter: "", landed: true });
  const columns = columnsOf(lines, new Map(), 100);
  const shown = lines.map((item) => itemLine(item, new Map(), columns, now, 100, false));
  expect(text(shown).slice(2)).toEqual([
    "       #1  Add invoice export                            ◑ CI         waiting for check `test`  now",
    "       #2  Backfill invoice totals                       ◑ CI failed  check `test` failed       now",
  ]);
  expect(shown[3]?.parts.filter((part) => part.text.includes("◑") || part.text.includes("CI")).map((part) => part.color)).toEqual(["bad", "bad"]);
  expect(text(headerLines(ci, { kind: "runs" }, "/home", { at: now, now }, 100))[1]).toBe(" 2 Issues  ◑ 1 CI  ◑ 1 CI failed");
});

const needsYou = new Map([[7, { kind: "needs_user", reason: "permission" } as const]]);
const long: Work = {
  ...work,
  projects: [{ id: 3, title: "Move every invoice of the old billing system to the new ledger", url: "https://github.com/orgs/acme/projects/3" }],
  issues: [
    {
      ...issue(1, "Add invoice export", { kind: "ci", failed: true, reason: "check `test` failed, check `lint` failed, check `build` failed, check `e2e` waits" }),
      project_id: 3,
      mission_id: 7,
    },
  ],
};

test("the preview shows the status of the mission before the reason, and wraps a long reason onto the next lines with each mark whole", () => {
  const [, , selected] = itemsOf(long, { closed: new Set(), filter: "", landed: true });
  if (selected === undefined) throw new Error("The list has no Issue line.");
  expect(text(previewLines(selected, long, needsYou, 80))).toEqual([
    "   #1  Add invoice export",
    "   data · Move every invoice of the old billing system to the new ledger ·",
    "   ◑ CI failed · ◆ needs you · permission · check `test` failed, check `lint`",
    "   failed, check `build` failed, check `e2e` waits",
    "   https://github.com/acme/data/issues/1",
  ]);
});

test("the detail pane wraps a long reason under its value, and the help wraps a long action under its column", () => {
  const [first] = long.issues;
  if (first === undefined) throw new Error("The work has no Issue.");
  const detail = text(issueLines(first, long, { pullRequests: [], signals: [] }, needsYou.get(7), now, 60));
  expect(detail.slice(4, 8)).toEqual([" stage    ◑ CI failed", " reason   check `test` failed, check `lint` failed, check", "          `build` failed, check `e2e` waits", " mission  ◆ needs you · permission"]);
  expect(text(keyLines([{ label: "⇧enter", does: "start a mission for the selected Issue or Project, or the review of the PR of the review queue" }], 60))).toEqual([
    " Keys",
    "   ⇧enter  start a mission for the selected Issue or",
    "           Project, or the review of the PR of the review",
    "           queue",
  ]);
});

test("a long Project title is cut so that the bar and the count fit, and a narrow board narrows the status before the title", () => {
  const lines = itemsOf(long, { closed: new Set(), filter: "", landed: true });
  const at = (size: number) => text(lines.map((item) => itemLine(item, needsYou, columnsOf(lines, needsYou, size), now, size, false)));
  expect(at(80)[1]).toBe("     Move every invoice of the old billing system to …  ━━━━━━━━━━  0/1 landed");
  expect(at(60)).toEqual([
    "   data  1 Issue  ─────────────────────────────────────────",
    "     Move every invoice of the ol…  ━━━━━━━━━━  0/1 landed",
    "       #1  Add invoice expo…  ◑ CI failed  ◆ needs you  now",
  ]);
});

test("a long Project title is cut so that the status of its plan mission fits too", () => {
  const planning: Work = { ...long, plans: [{ mission_id: 8, repo_id: 1, issue_id: null, project_id: 3 }] };
  const contacts = new Map([...needsYou, [8, { kind: "needs_user", reason: "permission" } as const]]);
  const lines = itemsOf(planning, { closed: new Set(), filter: "", landed: true });
  const [, project] = lines;
  if (project === undefined) throw new Error("The list has no Project line.");
  expect(text([itemLine(project, contacts, columnsOf(lines, contacts, 80), now, 80, false)])).toEqual([
    "     Move every invoice of th…  ━━━━━━━━━━  0/1 landed · planning  ◆ needs you",
  ]);
});

test("a narrow board narrows the status of a plan mission to its glyph and word before it cuts the Project titles", () => {
  const planning: Work = {
    ...long,
    projects: [...long.projects, { id: 4, title: "Billing", url: "https://github.com/orgs/acme/projects/4" }],
    issues: [...long.issues, { ...issue(2, "Show the currency", { kind: "planned", waits: "mission", reason: "no mission yet" }), project_id: 4 }],
    plans: [{ mission_id: 8, repo_id: 1, issue_id: null, project_id: 3 }],
  };
  const contacts = new Map([...needsYou, [8, { kind: "needs_user", reason: "permission" } as const]]);
  const lines = itemsOf(planning, { closed: new Set(), filter: "", landed: true });
  const projects = (size: number) => text(lines.flatMap((item) => (item.kind === "project" ? [itemLine(item, contacts, columnsOf(lines, contacts, size), now, size, false)] : [])));
  expect(projects(70)).toEqual(["     Billing          ━━━━━━━━━━  0/1 landed", "     Move every inv…  ━━━━━━━━━━  0/1 landed · planning  ◆ needs you"]);
  expect(projects(60)).toEqual(["     Bill…  ━━━━━━━━━━  0/1 landed", "     Move…  ━━━━━━━━━━  0/1 landed · planning  ◆ needs you"]);
});

test("a chat box with room for only its input line lists no command", () => {
  expect(text(chatLines(undefined, "/", true, true, 40, 1))).toEqual(["› /▏"]);
});

test("a question that wraps in the chat box keeps each key with its action", () => {
  const keys = [{ text: "Lander starts the review of acme/data#123 and posts it in your name." }, { text: "  " }, ...hintParts([["y", "yes"], ["other key", "no"]])];
  const box = boxLines({ title: "Chat", tag: "flywheel · ask only", rows: 6, body: (room) => Array.from({ length: room }, () => line([{ text: "› " }], 74)), status: [], keys, focused: false }, 80);
  expect(text(box).slice(-3)).toEqual([
    " │ Lander starts the review of acme/data#123 and posts it in your name.       │",
    " │ y yes  other key no                                                        │",
    " ╰────────────────────────────────────────────────────────────────────────────╯",
  ]);
});

test("the chat box keeps its title before its tag, and wraps a notice that does not fit in its bottom border onto its last lines", () => {
  const notice = "Lander gives the yes only while the review mission works or is idle. Press t to go to its tab.";
  const box = boxLines(
    { title: "Setup · 2 of 9 · Repos", tag: "flywheel · ask only", rows: 6, body: (room) => Array.from({ length: room }, () => line([{ text: "› " }], 34)), status: [{ text: "○ idle" }], keys: [{ text: notice, color: "bad" }], focused: false },
    40,
  );
  expect(text(box)).toEqual([
    " ╭ Setup · 2 of 9 · Repos ─ flywhee… ─╮",
    " │ ›                                  │",
    " │ Lander gives the yes only while    │",
    " │ the review mission works or is     │",
    " │ idle. Press t to go to its tab.    │",
    " ╰ ○ idle ────────────────────────────╯",
  ]);
});
