import { expect, test } from "bun:test";
import { bottomLines, bottomOf } from "../../src/board/keys.ts";
import type { Line } from "../../src/board/lines.ts";
import type { Item } from "../../src/board/tree.ts";

const text = (lines: Line[]) => lines.map((line) => line.parts.map((part) => part.text).join("").trimEnd());
const issue: Item = {
  kind: "issue",
  id: "issue:1",
  repo: "data",
  issue: { id: 1, repo_id: 1, project_id: null, key: "#1", title: "Add invoice export", url: "https://github.com/acme/data/issues/1", stage: { kind: "ready", reason: "no agent yet" }, older_open: false, merge: null, changed_at: null, agent_id: null, write_pending: false, status: null },
};
const list = { mode: { kind: "list" }, notice: undefined, filter: "", done: false, selected: issue } as const;
/** The rule `size` wide with `keys` set into it at the right. */
const rule = (keys: string, size: number) => ` ${"─".repeat(size - 6 - keys.length)} ${keys} ──`;

test("the last line is a rule with the keys at the right, and keys that do not fit shrink to the help and the quit", () => {
  expect(text(bottomLines(bottomOf(list), 72))).toEqual([" ───────────── enter open  / filter  d show done  ? all keys  q quit ──"]);
  expect(text(bottomLines(bottomOf(list), 40))).toEqual([" ──────────────── ? all keys  q quit ──"]);
});

test("the keys of an owner line and of a Repo line name what enter does on it, the keys of the detail pane and the help name the wheel, the keys of the detail pane of an Issue name its fields, and a narrow board shrinks the keys of each line and of the detail pane", () => {
  const owner = { kind: "owner", id: "owner:acme", owner: "acme", repos: 2, count: 4, total: 4, done: 1, open: true } as const;
  const repo = { kind: "repo", id: "repo:1", repo: "data", count: 4, total: 4, done: 1, open: true } as const;
  const project = { kind: "project", id: "project:1:1", projectId: 1, repo: "data", title: "Billing", done: 0, total: 3, plan: null, open: true } as const;
  const detail = { ...list, mode: { kind: "detail", target: { kind: "issue", id: 1, field: "projects" } } } as const;
  const projectPane = { ...list, mode: { kind: "detail", target: { kind: "project", id: 1, repo: "data" } } } as const;
  const help = { ...list, mode: { kind: "help", under: { kind: "list" }, offset: 0 } } as const;
  const views = [{ ...list, selected: owner }, { ...list, selected: { ...owner, open: false } }, { ...list, selected: repo }, { ...list, selected: { ...repo, open: false } }, { ...list, selected: project }, list, detail, projectPane];
  expect(views.map((view) => text(bottomLines(bottomOf(view), 80)))).toEqual([
    [rule("enter close owner  / filter  d show done  ? all keys  q quit", 80)],
    [rule("enter open owner  / filter  d show done  ? all keys  q quit", 80)],
    [rule("enter close Repo  / filter  d show done  ? all keys  q quit", 80)],
    [rule("enter open Repo  / filter  d show done  ? all keys  q quit", 80)],
    [rule("enter open  / filter  d show done  ? all keys  q quit", 80)],
    [rule("enter open  / filter  d show done  ? all keys  q quit", 80)],
    [rule("tab field  enter edit  j k wheel scroll  esc close  ? all keys  q quit", 80)],
    [rule("j k wheel scroll  esc close  ? all keys  q quit", 80)],
  ]);
  expect(text(bottomLines(bottomOf(help), 80))).toEqual([rule("j k wheel scroll  other key close  q quit", 80)]);
  expect(views.map((view) => text(bottomLines(bottomOf(view), 40)))).toEqual(views.map(() => [rule("? all keys  q quit", 40)]));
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

test("a question keeps its keys while a notice shows, shows the key of its answer and the label of each other key, and wraps each key whole with its action", () => {
  const answer = (key: string, label: string) => ({ key, label, does: () => undefined });
  const start = { kind: "question", under: { kind: "list" }, text: "Start one agent for 3 Issues of Billing in data?", answers: [answer("y", "yes")], other: "no" } as const;
  expect(text(bottomLines(bottomOf({ ...list, mode: start, notice: { text: "ignored" } }), 50))).toEqual([" Start one agent for 3 Issues of Billing in data?", " y yes  other key no", ` ${"─".repeat(48)}`]);
});
