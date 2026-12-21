import { expect, test } from "bun:test";
import { bottomLines, bottomOf } from "../../src/board/keys.ts";
import { headerLines, itemText, type Line, type AgentNow } from "../../src/board/lines.ts";
import { columnsOf, itemLine, previewLines } from "../../src/board/list.ts";
import { issueLines, keyLines } from "../../src/board/panes.ts";
import { itemsOf } from "../../src/board/tree.ts";
import type { AbsolutePath } from "../../src/core/config/user-file.ts";
import type { Stage } from "../../src/core/stage.ts";
import type { IssueWork, Work } from "../../src/core/work.ts";

const now = 1_000_000_000;
const text = (lines: Line[]) => lines.map((line) => line.parts.map((part) => part.text).join("").trimEnd());

function issue(id: number, title: string, stage: Stage): IssueWork {
  return { id, repo_id: 1, project_id: null, key: `#${id}`, title, body: "", url: `https://github.com/acme/data/issues/${id}`, stage, changed_at: now, agent_id: null, write_pending: false };
}

const work: Work = {
  repos: [{ id: 1, name: "data" }],
  projects: [],
  issues: [
    issue(1, "Add invoice export", { kind: "planned", waits: "agent", reason: "no agent yet" }),
    issue(2, "Backfill invoice totals", { kind: "planned", waits: "blockers", reason: "blocked by #1" }),
    issue(3, "Round each line to cents", { kind: "no-qa-rungs", reason: "merged, and the Repo has no QA rungs" }),
    issue(4, "Show the currency", { kind: "planned", waits: "slot", reason: "waiting for an auto slot (2/2)" }),
  ],
  requests: [],
  blockedBy: [],
  agents: [],
  creates: [],
};
const items = itemsOf(work, { closed: new Set(), filter: "", done: true });
const rows = (size: number) => {
  const columns = columnsOf(items, new Map(), size);
  return text(items.map((item) => itemLine(item, new Map(), columns, now, size, false)));
};

test("a row leaves out the reason that only repeats its stage, and the preview and the status text keep each reason", () => {
  expect(rows(120)).toEqual([
    "   data  4 Issues  ────────────────────────────────────────────────────────────────────────────────────────────────────",
    "     No Project  ━━━━━━━━━━  1/4 done",
    "       #1  Add invoice export                                        ○ planned                                      now",
    "       #2  Backfill invoice totals                                   ○ planned      blocked by #1                   now",
    "       #3  Round each line to cents                                  ✓ no QA rungs                                  now",
    "       #4  Show the currency                                         ○ planned      waiting for an auto slot (2/2)  now",
  ]);
  const [, , first, , third] = items;
  if (first === undefined || third === undefined) throw new Error("The list has no Issue lines.");
  expect(text(previewLines(first, work, new Map(), 100))[1]).toBe("   data · No Project · ○ planned · no agent yet");
  expect(text(previewLines(third, work, new Map(), 100))[1]).toBe("   data · No Project · ✓ no QA rungs · merged, and the Repo has no QA rungs");
  expect(itemText(first, new Map())).toBe("    #1 Add invoice export · planned · no agent yet");
});

test("a row whose newest write is pending shows the mark in a column of its own after the title, and the status text names it", () => {
  const writing: Work = {
    ...work,
    issues: [
      { ...issue(1, "Add invoice export", { kind: "planned", waits: "agent", reason: "no agent yet" }), write_pending: true },
      issue(2, "Backfill invoice totals", { kind: "planned", waits: "agent", reason: "no agent yet" }),
    ],
  };
  const lines = itemsOf(writing, { closed: new Set(), filter: "", done: true });
  const columns = columnsOf(lines, new Map(), 80);
  expect(text(lines.map((item) => itemLine(item, new Map(), columns, now, 80, false))).slice(2)).toEqual([
    "       #1  Add invoice export                   ◌ write pending  ○ planned  now",
    "       #2  Backfill invoice totals                               ○ planned  now",
  ]);
  expect(lines.slice(2).map((item) => itemText(item, new Map()))).toEqual([
    "    #1 Add invoice export · planned · no agent yet · write pending",
    "    #2 Backfill invoice totals · planned · no agent yet",
  ]);
});

test("the list hides each Issue and request in a final stage until d, and the Repo and the Project count both final stages as done", () => {
  const finished: Work = {
    ...work,
    projects: [{ id: 3, title: "Billing", url: "https://github.com/orgs/acme/projects/3" }],
    issues: [
      { ...issue(1, "Add invoice export", { kind: "landed", reason: "QA passed on prod" }), project_id: 3 },
      { ...issue(2, "Backfill invoice totals", { kind: "no-qa-rungs", reason: "merged, and the Repo has no QA rungs" }), project_id: 3 },
      { ...issue(3, "Show the currency", { kind: "working", reason: "no PR yet" }), project_id: 3 },
    ],
    requests: [{ id: 9, repo_id: 1, request: "Bump the lockfile", stage: { kind: "no-qa-rungs", reason: "merged, and the Repo has no QA rungs" }, changed_at: now, agent_id: 1 }],
  };
  const shown = (done: boolean) => itemsOf(finished, { closed: new Set(), filter: "", done }).map((item) => itemText(item, new Map()));
  expect(shown(false)).toEqual(["data · 3 Issues", "  Billing · 2/3 done", "    #3 Show the currency · working · no PR yet"]);
  expect(shown(true)).toEqual([
    "data · 3 Issues",
    "  Billing · 2/3 done",
    "    #1 Add invoice export · landed · QA passed on prod",
    "    #2 Backfill invoice totals · no QA rungs · merged, and the Repo has no QA rungs",
    "    #3 Show the currency · working · no PR yet",
    "  No Project · 0/0 done",
    "    Bump the lockfile · no QA rungs · merged, and the Repo has no QA rungs",
  ]);
});

test("a short reason that adds to its stage keeps the reason column on a wide board", () => {
  const short: Work = { ...work, issues: [issue(5, "Start the export agent", { kind: "working", reason: "no PR yet" })] };
  const lines = itemsOf(short, { closed: new Set(), filter: "", done: true });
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
  const lines = itemsOf(ci, { closed: new Set(), filter: "", done: true });
  const columns = columnsOf(lines, new Map(), 100);
  const shown = lines.map((item) => itemLine(item, new Map(), columns, now, 100, false));
  expect(text(shown).slice(2)).toEqual([
    "       #1  Add invoice export                            ◑ CI         waiting for check `test`  now",
    "       #2  Backfill invoice totals                       ◑ CI failed  check `test` failed       now",
  ]);
  expect(shown[3]?.parts.filter((part) => part.text.includes("◑") || part.text.includes("CI")).map((part) => part.color)).toEqual(["bad", "bad"]);
  expect(text(headerLines(ci, { kind: "runs" }, "/home", { at: now, now }, 100))[1]).toBe(" 2 Issues  ◑ 1 CI  ◑ 1 CI failed");
});

test("a mergeable PR that asks the user reads merge? in its row, also on a board too narrow for the reason, and the header counts it apart", () => {
  const merging: Work = {
    ...work,
    issues: [
      issue(1, "Add invoice export", { kind: "mergeable", pull_request_id: 1, asks: false, reason: "approved by alice" }),
      issue(2, "Backfill invoice totals", { kind: "mergeable", pull_request_id: 2, asks: true, reason: "press m: auto-merge?" }),
    ],
  };
  const lines = itemsOf(merging, { closed: new Set(), filter: "", done: true });
  const columns = columnsOf(lines, new Map(), 60);
  const shown = lines.map((item) => itemLine(item, new Map(), columns, now, 60, false));
  expect(text(shown).slice(2)).toEqual([
    "       #1  Add invoice export              ● mergeable  now",
    "       #2  Backfill invoice totals         ● merge?     now",
  ]);
  expect(shown[3]?.parts.filter((part) => part.text.includes("●") || part.text.includes("merge?")).map((part) => part.color)).toEqual(["warn", "warn"]);
  expect(text(headerLines(merging, { kind: "runs" }, "/home", { at: now, now }, 100))[1]).toBe(" 2 Issues  ● 1 mergeable  ● 1 merge?");
});

const needsYou = new Map([[7, { kind: "needs_user", reason: "permission" } as const]]);
const long: Work = {
  ...work,
  projects: [{ id: 3, title: "Move every invoice of the old billing system to the new ledger", url: "https://github.com/orgs/acme/projects/3" }],
  issues: [
    {
      ...issue(1, "Add invoice export", { kind: "ci", failed: true, reason: "check `test` failed, check `lint` failed, check `build` failed, check `e2e` waits" }),
      project_id: 3,
      agent_id: 7,
    },
  ],
};

test("the preview shows the status of the agent before the reason, and wraps a long reason onto the next lines with each mark whole", () => {
  const [, , selected] = itemsOf(long, { closed: new Set(), filter: "", done: true });
  if (selected === undefined) throw new Error("The list has no Issue line.");
  expect(text(previewLines(selected, long, needsYou, 80))).toEqual([
    "   #1  Add invoice export",
    "   data · Move every invoice of the old billing system to the new ledger ·",
    "   ◑ CI failed · ◆ needs you · permission · check `test` failed, check `lint`",
    "   failed, check `build` failed, check `e2e` waits",
    "   https://github.com/acme/data/issues/1",
  ]);
});

test("the detail pane wraps a long reason under its value, shows the status in each Project, and the help wraps a long action under its column", () => {
  const [first] = long.issues;
  if (first === undefined) throw new Error("The work has no Issue.");
  const status = [
    { project: { id: "PVT_1", name: "Billing" }, option: { id: "o1", name: "In progress" } },
    { project: { id: "PVT_2", name: "Roadmap" }, option: null },
  ];
  const detail = text(issueLines(first, long, { pullRequests: [], signals: [], status, approach: null }, [], needsYou.get(7), now, 60));
  expect(detail.slice(4, 10)).toEqual([
    " stage    ◑ CI failed",
    " reason   check `test` failed, check `lint` failed, check",
    "          `build` failed, check `e2e` waits",
    " status   Billing: In progress",
    "          Roadmap: no status",
    " agent    ◆ needs you · permission",
  ]);
  const linear = text(issueLines(first, long, { pullRequests: [], signals: [], status: [{ project: null, option: { id: "s1", name: "In Review" } }], approach: null }, [], undefined, now, 60));
  expect(linear[7]).toBe(" status   In Review");
  expect(text(keyLines([{ label: "⇧enter", does: "start an agent for the selected Issue or Project, or the review of the PR of the review queue" }], 60))).toEqual([
    " Keys",
    "   ⇧enter  start an agent for the selected Issue or Project,",
    "           or the review of the PR of the review queue",
  ]);
});

test("the detail pane of an Issue whose agent runs shows the approach with its age and the key of the tab, or that none exists yet, and an Issue whose agent does not run shows only an approach that exists", () => {
  const [first] = long.issues;
  const [noAgent] = work.issues;
  if (first === undefined || noAgent === undefined) throw new Error("The work has no Issue.");
  const running: Work = { ...long, agents: [{ id: 7, repo: "data", harness: "claude", start: "manual", session: null, block: "block-7", folder: "/tmp/agent-7" as AbsolutePath, label: "#1 Add invoice export", tab_name: null }] };
  const empty = { pullRequests: [], signals: [], status: [] };
  const approach = { posted_at: now - 5 * 60_000, body: "Retry only the failed batch,\nbecause a retry of the whole export sends each invoice two times." };
  const block = (pane: Work, given: typeof approach | null, size: number) => {
    const lines = text(issueLines(first, pane, { ...empty, approach: given }, [], needsYou.get(7), now, size));
    return lines.includes(" Approach") ? lines.slice(lines.indexOf(" Approach"), lines.indexOf(" Signals")) : [];
  };
  expect(block(running, approach, 60)).toEqual([" Approach", "  5m  t answer in the tab of the agent", "  Retry only the failed batch,", "  because a retry of the whole export sends each invoice", "  two times.", ""]);
  expect(block(running, null, 60)).toEqual([" Approach", "  no account of the approach yet", "  t answer in the tab of the agent", ""]);
  // A narrow pane wraps the key with its action whole onto its own line.
  expect(block(running, approach, 38).slice(0, 3)).toEqual([" Approach", "  5m", "  t answer in the tab of the agent"]);
  // The agent of a landed Issue no longer runs: its approach stays, with no key, and with no approach the pane shows no block.
  expect(block(long, approach, 60)).toEqual([" Approach", "  5m", "  Retry only the failed batch,", "  because a retry of the whole export sends each invoice", "  two times.", ""]);
  expect(block(long, null, 60)).toEqual([]);
  expect(text(issueLines(noAgent, work, { ...empty, approach: null }, [], undefined, now, 60))).not.toContain(" Approach");
});

test("a long Project title is cut so that the bar and the count fit, and a narrow board narrows the status before the title", () => {
  const lines = itemsOf(long, { closed: new Set(), filter: "", done: true });
  const at = (size: number) => text(lines.map((item) => itemLine(item, needsYou, columnsOf(lines, needsYou, size), now, size, false)));
  expect(at(80)[1]).toBe("     Move every invoice of the old billing system to th…  ━━━━━━━━━━  0/1 done");
  expect(at(60)).toEqual([
    "   data  1 Issue  ─────────────────────────────────────────",
    "     Move every invoice of the old …  ━━━━━━━━━━  0/1 done",
    "       #1  Add invoice expo…  ◑ CI failed  ◆ needs you  now",
  ]);
});

test("the status text of a line names the status of its agent and the ID of its tab, or no status yet", () => {
  const [, , selected] = itemsOf(long, { closed: new Set(), filter: "", done: true });
  if (selected === undefined) throw new Error("The list has no Issue line.");
  const line = (agent: AgentNow) => itemText(selected, new Map([[7, agent]]));
  expect(line({ tab: "block-7", contact: needsYou.get(7) })).toEndWith(" · agent ◆ needs you · permission · tab block-7");
  expect(line({ tab: "block-7", contact: undefined })).toEndWith(" · agent no status yet · tab block-7");
});

const list = { mode: { kind: "list" }, notice: undefined, filter: "", done: false, selected: "issue" } as const;

test("the last line is a rule with the keys at the right, and keys that do not fit shrink to the help and the quit", () => {
  expect(text(bottomLines(bottomOf(list), 72))).toEqual([" ───────────── enter open  / filter  d show done  ? all keys  q quit ──"]);
  expect(text(bottomLines(bottomOf(list), 40))).toEqual([" ──────────────── ? all keys  q quit ──"]);
});

test("a kept filter never shrinks away, so keys too wide for the rule wrap above it with the filter", () => {
  expect(text(bottomLines(bottomOf({ ...list, filter: "data" }), 50))).toEqual([" ──────── /data  esc clear  ? all keys  q quit ──"]);
  expect(text(bottomLines(bottomOf({ ...list, filter: "data" }), 40))).toEqual([" /data  esc clear  ? all keys  q quit", ` ${"─".repeat(38)}`]);
});

test("a notice takes the place of the keys at the left of the rule, and a notice too wide for the rule wraps above it", () => {
  const notice = { text: "The selected line waits for no answer to merge.", color: "muted" } as const;
  expect(text(bottomLines(bottomOf({ ...list, notice }), 60))).toEqual([" ── The selected line waits for no answer to merge. ───────"]);
  expect(text(bottomLines(bottomOf({ ...list, notice }), 40))).toEqual([" The selected line waits for no answer", " to merge.", ` ${"─".repeat(38)}`]);
});

test("a question keeps its keys while a notice shows, shows the key of each answer and the label of each other key, and wraps each key whole with its action", () => {
  const answer = (key: string, label: string) => ({ key, label, does: () => undefined });
  const start = { kind: "question", under: { kind: "list" }, text: "Start one agent for 3 Issues of Billing in data?", answers: [answer("y", "yes")], other: "no" } as const;
  expect(text(bottomLines(bottomOf({ ...list, mode: start, notice: { text: "ignored" } }), 50))).toEqual([" Start one agent for 3 Issues of Billing in data?", " y yes  other key no", ` ${"─".repeat(48)}`]);
  const merge = { kind: "question", under: { kind: "list" }, text: "Auto-merge PR 12 of acme/data?", answers: [answer("y", "yes"), answer("n", "no")], other: "later" } as const;
  expect(text(bottomLines(bottomOf({ ...list, mode: merge }), 80))).toEqual([` ${"─".repeat(14)} Auto-merge PR 12 of acme/data?  y yes  n no  other key later ──`]);
});
