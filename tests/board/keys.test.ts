import { expect, test } from "bun:test";
import type { ActionItem } from "../../src/board/form/action.ts";
import { bottomLines, bottomOf, popupOf } from "../../src/board/keys.ts";
import type { Line } from "../../src/board/lines.ts";
import type { Item } from "../../src/board/tree.ts";
import { issue } from "./issue.ts";

const text = (lines: Line[]) => lines.map((line) => line.parts.map((part) => part.text).join("").trimEnd());
const line: Item = {
  kind: "issue",
  id: "issue:1",
  repo: "data",
  issue: issue(1, "Add invoice export", { kind: "ready", reason: "no agent yet" }),
};
const list = { mode: { kind: "list" }, notice: undefined, filter: "", closed: false, selected: line, item: undefined, unfolded: new Set<number>() } as const;
const lifecycle = { ...list, mode: { kind: "detail", target: { kind: "issue", id: 1, field: "lifecycle" } } } as const;
const ready = { stage: "ready", agent: undefined } as const;
/** The rule `size` wide with `keys` set into it at the right. */
const rule = (keys: string, size: number) => ` ${"─".repeat(size - 6 - keys.length)} ${keys} ──`;

test("the last line is a rule with the keys at the right, and keys that do not fit shrink to the help and the quit", () => {
  expect(text(bottomLines(bottomOf(list), 80))).toEqual([" ──────── enter open  / filter  d show closed  c columns  ? all keys  q quit ──"]);
  expect(text(bottomLines(bottomOf(list), 40))).toEqual([" ──────────────── ? all keys  q quit ──"]);
});

test("the keys of an owner line and of a Repo line name what enter does on it, the keys of the detail pane and the help name the wheel, the keys of the detail pane of an Issue name its fields, or on the heading of its Lifecycle what enter does with the steps, only a line of no owner and no Repo names the columns, and a narrow board shrinks the keys of each line and of the detail pane", () => {
  const owner = { kind: "owner", id: "owner:acme", owner: "acme", repos: 2, count: 4, total: 4, closed: 1, open: true } as const;
  const repo = { kind: "repo", id: "repo:1", repo: "data", count: 4, total: 4, closed: 1, open: true } as const;
  const project = { kind: "project", id: "project:1:1", projectId: 1, repo: "data", title: "Billing", done: 0, closed: 0, total: 3, plan: null, open: true } as const;
  const detail = { ...list, mode: { kind: "detail", target: { kind: "issue", id: 1, field: "projects" } } } as const;
  const projectPane = { ...list, mode: { kind: "detail", target: { kind: "project", id: 1, repo: "data" } } } as const;
  const textsPane = { ...list, mode: { kind: "detail", target: { kind: "texts", id: 1 } } } as const;
  const help = { ...list, mode: { kind: "help", under: { kind: "list" }, offset: 0 } } as const;
  const views = [{ ...list, selected: owner }, { ...list, selected: { ...owner, open: false } }, { ...list, selected: repo }, { ...list, selected: { ...repo, open: false } }, { ...list, selected: project }, list, detail, projectPane, textsPane];
  expect(views.map((view) => text(bottomLines(bottomOf(view), 80)))).toEqual([
    [rule("enter close owner  / filter  d show closed  ? all keys  q quit", 80)],
    [rule("enter open owner  / filter  d show closed  ? all keys  q quit", 80)],
    [rule("enter close Repo  / filter  d show closed  ? all keys  q quit", 80)],
    [rule("enter open Repo  / filter  d show closed  ? all keys  q quit", 80)],
    [rule("enter open  / filter  d show closed  c columns  ? all keys  q quit", 80)],
    [rule("enter open  / filter  d show closed  c columns  ? all keys  q quit", 80)],
    [rule("tab field  enter edit  j k wheel scroll  esc close  ? all keys  q quit", 80)],
    [rule("j k wheel scroll  esc close  ? all keys  q quit", 80)],
    [rule("j k wheel scroll  esc close  ? all keys  q quit", 80)],
  ]);
  expect(text(bottomLines(bottomOf(lifecycle), 84))).toEqual([rule("tab field  enter show steps  j k wheel scroll  esc close  ? all keys  q quit", 84)]);
  expect(text(bottomLines(bottomOf({ ...lifecycle, unfolded: new Set([1]) }), 84))).toEqual([rule("tab field  enter hide steps  j k wheel scroll  esc close  ? all keys  q quit", 84)]);
  expect(text(bottomLines(bottomOf(help), 80))).toEqual([rule("j k wheel scroll  other key close  q quit", 80)]);
  expect(views.map((view) => text(bottomLines(bottomOf(view), 40)))).toEqual(views.map((view) => [rule(view === detail ? "esc close  ? all keys  q quit" : "? all keys  q quit", 40)]));
  expect(text(bottomLines(bottomOf(detail), 36))).toEqual([rule("? all keys  q quit", 36)]);
});

test.each([
  ["⇧enter start", ready],
  ["t agent tab", { stage: "started", agent: { state: undefined, session: false } }],
  ["t agent tab", { stage: "started", agent: { state: { kind: "working" }, session: true } }],
  ["t agent tab", { stage: "started", agent: { state: { kind: "needs_you", reason: "stuck" }, session: true } }],
  ["t answer", { stage: "started", agent: { state: { kind: "needs_you", reason: "question" }, session: true } }],
  ["t answer", { stage: "started", agent: { state: { kind: "needs_you", reason: "permission" }, session: true } }],
  ["t sign in", { stage: "started", agent: { state: { kind: "needs_you", reason: "auth" }, session: true } }],
  ["t resume", { stage: "started", agent: { state: { kind: "needs_you", reason: "lost" }, session: true } }],
  ["t remove agent", { stage: "started", agent: { state: { kind: "needs_you", reason: "lost" }, session: false } }],
] as const)("the Issue keys put %s first and keep it through the first two cuts", (action, issue) => {
  const view = { ...lifecycle, issue };
  const bottom = bottomOf(view);
  expect(text(bottomLines(bottom, 120))).toEqual([rule(`${action}  tab field  enter show steps  j k wheel scroll  esc close  ? all keys  q quit`, 120)]);
  expect(text(bottomLines(bottom, 84))).toEqual([rule(`${action}  tab field  enter show steps  esc close  ? all keys  q quit`, 84)]);
  expect(text(bottomLines(bottomOf({ ...view, unfolded: new Set([1]) }), 84))).toEqual([rule(`${action}  tab field  enter hide steps  esc close  ? all keys  q quit`, 84)]);
  expect(text(bottomLines(bottom, 53))).toEqual([rule(`${action}  esc close  ? all keys  q quit`, 53)]);
  expect(text(bottomLines(bottom, 40))).toEqual([rule("? all keys  q quit", 40)]);
});

test("a closed or blocked Issue with no agent has no start or tab action", () => {
  for (const stage of [null, "blocked"] as const) {
    const view = { ...lifecycle, issue: { stage, agent: undefined } };
    expect(text(bottomLines(bottomOf(view), 37))).toEqual([rule("esc close  ? all keys  q quit", 37)]);
  }
});

test("a kept filter never shrinks away, so keys too wide for the rule wrap above it with the filter", () => {
  expect(text(bottomLines(bottomOf({ ...list, filter: "data" }), 50))).toEqual([" ──────── /data  esc clear  ? all keys  q quit ──"]);
  expect(text(bottomLines(bottomOf({ ...list, filter: "data" }), 40))).toEqual([" /data  esc clear  ? all keys  q quit", ` ${"─".repeat(38)}`]);
});

test("a notice takes the place of the keys at the left of the rule, and a notice too wide for the rule wraps above it", () => {
  const notice = { text: "The selected line waits for no yes to promote.", color: "muted" } as const;
  expect(text(bottomLines(bottomOf({ ...list, notice }), 60))).toEqual([" ── The selected line waits for no yes to promote. ────────"]);
  expect(text(bottomLines(bottomOf({ ...list, notice }), 40))).toEqual([" The selected line waits for no yes to", " promote.", ` ${"─".repeat(38)}`]);
});

test("the popup of the columns marks each column that shows by a glyph and a color, a low terminal shows the page with the selected column above the keys, and a notice does not hide the keys that close it", () => {
  const choice = { order: ["phase", "labels", "pr", "agent", "status"], shown: new Set(["phase", "pr"] as const), index: 1 } as const;
  const mode = (index: number) => ({ kind: "columns", under: { kind: "list" }, choice: { ...choice, index } }) as const;
  const keys = "enter show or hide  J K move";
  const lines = popupOf(mode(1))?.lines(30, 18) ?? [];
  expect(text(lines)).toEqual(["  ✓ Phase", "› · Labels", "  ✓ PR", "  · Agent", "  · Status", keys]);
  expect(lines.slice(0, 2).map(({ parts, band }) => ({ band, colors: parts.slice(1, 3).map(({ color }) => color), bold: parts[2]?.bold }))).toEqual([
    { band: false, colors: ["good", "text"], bold: false },
    { band: true, colors: ["faint", "muted"], bold: true },
  ]);
  expect([1, 2, 4].map((index) => text(popupOf(mode(index))?.lines(30, 3) ?? []))).toEqual([
    ["  ✓ Phase", "› · Labels", keys],
    ["› ✓ PR", "  · Agent", keys],
    ["› · Status", keys],
  ]);
  expect(text(bottomLines(bottomOf({ ...list, mode: mode(1), notice: { text: "ignored" } }), 80))).toEqual([rule("j k select  esc close", 80)]);
});

test("a question keeps its keys while a notice shows, shows the key of its answer and the label of each other key, and wraps each key whole with its action", () => {
  const answer = (key: string, label: string) => ({ key, label, does: () => undefined });
  const start = { kind: "question", under: { kind: "list" }, text: "Start one agent for 3 Issues of Billing in data?", answers: [answer("y", "yes")], other: "no" } as const;
  expect(text(bottomLines(bottomOf({ ...list, mode: start, notice: { text: "ignored" } }), 50))).toEqual([" Start one agent for 3 Issues of Billing in data?", " y yes  other key no", ` ${"─".repeat(48)}`]);
});

test("the keys of the detail pane name the proposed action and the other actions of the selected item, and no edit on an item with no action", () => {
  const view = { ...list, issue: ready, mode: { kind: "detail", target: { kind: "issue", id: 1, field: "follow-up:1" } } } as const;
  const item: ActionItem = { id: "follow-up:1", title: "", text: "", proposal: "", proposed: { label: "Create the Issue", confirm: () => ({ kind: "list", title: "", choices: [], index: 0, filter: undefined }) }, others: [{ label: "Dismiss", current: false, choose: () => ({ kind: "close" }) }] };
  expect(text(bottomLines(bottomOf({ ...view, item }), 84))).toEqual([rule("enter Create the Issue  a other actions  tab next  esc close", 84)]);
  const close: ActionItem = { ...item, id: "lifecycle:1", proposed: { ...item.proposed, label: "Close the Issue" }, others: [] };
  const mode = { ...view.mode, target: { ...view.mode.target, field: close.id } };
  expect(text(bottomLines(bottomOf({ ...view, mode, item: close }), 84))).toEqual([rule("enter Close the Issue  tab next  esc close", 84)]);
  expect(text(bottomLines(bottomOf(view), 84))).toEqual([rule("⇧enter start  tab field  j k wheel scroll  esc close  ? all keys  q quit", 84)]);
});
