import { expect, test } from "bun:test";
import type { Form } from "../../src/board/form/edit.ts";
import { fieldLines, fieldStep } from "../../src/board/form/fields.ts";
import type { Line } from "../../src/board/lines.ts";
import type { IssueValues, StoredIssue, TrackerOption } from "../../src/core/sync/values.ts";
import type { Write } from "../../src/core/sync/write.ts";

const text = (lines: Line[]) => lines.map((line) => line.parts.map((part) => part.text).join("").trimEnd());
const values: IssueValues = {
  title: "Add invoice export",
  body: "\n  \nFirst line of the body.\nSecond line.",
  state: "open",
  status: [
    { project: { id: "p1", name: "Billing" }, option: { id: "o1", name: "In progress" } },
    { project: { id: "p2", name: "Roadmap" }, option: null },
  ],
  labels: ["bug", "export"],
  projects: [
    { id: "p1", name: "Billing" },
    { id: "p2", name: "Roadmap" },
  ],
  blockers: [{ id: "i2", key: "#2" }],
  parent: null,
  assignees: [],
  milestone: null,
  priority: null,
  due_date: null,
  estimate: null,
};
const github: StoredIssue = { id: 1, repo_id: 1, tracker: "github", source: "acme/data", source_id: "i1", key: "#1", values };
const linear: StoredIssue = { ...github, tracker: "linear", source: "DATA", key: "DATA-1", values: { ...values, status: [{ project: null, option: { id: "w1", name: "Todo" } }], projects: [{ id: "p1", name: "Billing" }], priority: 2, due_date: "2026-12-31", estimate: { id: "3", name: "M" } } };

test("the field rows of an Issue give each field of its Tracker with its label and value, the body by its first line that is not blank, and mark the selected row", () => {
  const rows = fieldLines(github, [], 2, undefined, 60, 30);
  expect(rows.map(text)).toEqual([
    ["   Projects    Billing, Roadmap"],
    ["   title       Add invoice export"],
    [" › status      Billing: In progress, Roadmap: none"],
    ["   body        First line of the body."],
    ["   state       open"],
    ["   labels      bug, export"],
    ["   blocked by  #2"],
    ["   assignees   none"],
    ["   milestone   none"],
  ]);
  expect(rows.map(([row]) => row?.band)).toEqual([false, false, true, false, false, false, false, false, false]);
  expect(fieldLines(linear, [], 0, undefined, 60, 30).map(text)).toEqual([
    [" › Project     Billing"],
    ["   title       Add invoice export"],
    ["   status      Todo"],
    ["   body        First line of the body."],
    ["   labels      bug, export"],
    ["   blocked by  #2"],
    ["   assignees   none"],
    ["   milestone   none"],
    ["   priority    high"],
    ["   estimate    M"],
    ["   due date    2026-12-31"],
    ["   team        DATA"],
  ]);
  expect(text(fieldLines({ ...linear, values: { ...linear.values, estimate: null } }, [], 0, undefined, 60, 30)[9] ?? [])).toEqual(["   estimate    none"]);
});

/** The step of the estimate of the Linear Issue with the options of its team. */
const estimateStep = (options: TrackerOption[]) => {
  const step = fieldStep(linear, "estimate", { options, teams: () => [], blockers: () => [], texts: () => {
      throw new Error("The estimate list reads no text.");
    },
  });
  if (step.kind !== "list") throw new Error("The estimate field opens a list.");
  return step;
};

test("the estimate list of a Linear Issue gives none and the scale of its team in order with the current value marked, and a pick sets the value or clears it", () => {
  const scale = ["XS", "S", "M", "L", "XL"].map((name, at): TrackerOption => ({ kind: "estimate", parent: null, id: String([1, 2, 3, 5, 8][at]), name }));
  const step = estimateStep([{ kind: "status", parent: null, id: "w1", name: "Todo" }, ...scale]);
  expect(step.choices.map(({ label, current }) => (current ? `● ${label}` : label))).toEqual(["none", "XS", "S", "● M", "L", "XL"]);
  expect(step.index).toBe(3);
  expect(step.choices[4]?.choose()).toEqual({ kind: "edit", issue: linear, change: { field: "estimate", kind: "set", value: { id: "5", name: "L" } } });
  expect(step.choices[0]?.choose()).toEqual({ kind: "edit", issue: linear, change: { field: "estimate", kind: "set", value: null } });
});

test("the estimate list of a team with estimates off is empty with the reason, and of a team that telemetry has not read is empty with the reason of the other lists", () => {
  const off = estimateStep([{ kind: "status", parent: null, id: "w1", name: "Todo" }]);
  expect([off.choices, off.empty]).toEqual([[], "Estimates are off for the Linear team DATA, so DATA-1 takes no estimate."]);
  const unread = estimateStep([]);
  expect([unread.choices, unread.empty]).toEqual([[], undefined]);
});

test("the team list of a Linear Issue gives each team in the order that it reads them, marks the current team and each team in no Repo also in a narrow pane, and a pick moves the Issue by the key of the team", () => {
  const teams = [
    { key: "DATA", id: "t1", name: "Data", repo: "data" },
    { key: "ADS", id: "t3", name: "Ads", repo: null },
    { key: "INTD", id: "t9", name: "Internal Developer Platform Engineering", repo: null },
  ];
  const step = fieldStep(linear, "team", { options: [], teams: () => teams, blockers: () => [], texts: () => {
      throw new Error("The team list reads no text.");
    },
  });
  if (step.kind !== "list") throw new Error("The team field opens a list.");
  expect(step.choices.map(({ label, value, current }) => ({ label, value: value?.text, current }))).toEqual([
    { label: "DATA  Data", value: undefined, current: true },
    { label: "ADS  Ads", value: "leaves the board", current: false },
    { label: "INTD  Internal Developer Platform Engineering", value: "leaves the board", current: false },
  ]);
  expect(step.filter).toBe("");
  expect(step.choices[1]?.choose()).toEqual({ kind: "edit", issue: linear, change: { field: "team", kind: "set", value: "ADS" } });
  // A long name gives way to the mark, which the list shows whole in a pane of 55 cells.
  expect(text(fieldLines(linear, [], 10, { step: { ...step, index: 2 }, back: undefined, error: "" }, 55, 30)[10] ?? []).slice(2)).toEqual([
    "                 ● DATA  Data",
    "                   ADS  Ads  leaves the board",
    "               ›   INTD  Internal De…  leaves the board",
  ]);
});

/** A write of the title of #1, pending or failed. */
const titleWrite = (failed: boolean): Write => ({
  id: 1,
  source_id: "edit:1",
  tracker: "github",
  made_at: 0,
  sent_at: null,
  issue_id: 1,
  repo_id: 1,
  source: "acme/data",
  field: "title",
  kind: "set",
  base: "Add invoice export",
  value: "Add the invoice export",
  ...(failed ? { outcome: "failed", settled_at: 1, reason: "GitHub is down." } : { outcome: null, settled_at: null, reason: null }),
});

test("a row cuts a long value with … so that the mark of a pending write of its field still fits, and a settled write leaves no mark", () => {
  expect(text(fieldLines(github, [titleWrite(false)], 0, undefined, 30, 30)[1] ?? [])).toEqual(["   title       Add invoice…  ◌"]);
  expect(text(fieldLines(github, [titleWrite(true)], 0, undefined, 30, 30)[1] ?? [])).toEqual(["   title       Add invoice ex…"]);
});

test("an open text field shows the end of the typed text with the cursor in its row, and the reason of a refused write under the row at the column of the values", () => {
  const open: Form = { step: { kind: "text", title: "title", text: "A title much longer than the row", done: "save", ends: () => ({ kind: "delete", add: () => [] }) }, back: undefined, error: "The title of an Issue cannot be empty." };
  expect(text(fieldLines(github, [], 1, open, 40, 30)[1] ?? [])).toEqual([" › title       …uch longer than the row▏", "               The title of an Issue", "               cannot be empty."]);
  // The mark of a pending write of the title takes its room from the start of the text, so the cursor still shows.
  expect(text(fieldLines(github, [titleWrite(false)], 1, open, 40, 30)[1] ?? [])[0]).toBe(" › title       … longer than the row▏  ◌");
});

test("a list value that does not fit wraps under the column of the values, between its values, with the mark of a pending write at its end", () => {
  const status: Write = { id: 2, source_id: "edit:2", tracker: "github", made_at: 0, sent_at: null, issue_id: 1, repo_id: 1, source: "acme/data", field: "status", kind: "set", base: values.status, value: { project: null, name: "Done" }, outcome: null, settled_at: null, reason: null };
  expect(fieldLines(github, [status], 0, undefined, 40, 30).map(text).slice(0, 4)).toEqual([
    [" › Projects    Billing, Roadmap"],
    ["   title       Add invoice export"],
    ["   status      Billing: In progress,", "               Roadmap: none  ◌"],
    ["   body        First line of the body."],
  ]);
});

/** The open list of the labels, with 16 labels to pick, and `index` selected. */
const labels = (index: number): Form => ({
  step: { kind: "list", title: "labels", choices: Array.from({ length: 16 }, (_, at) => ({ label: `label${String(at + 1).padStart(2, "0")}`, current: false, choose: () => ({ kind: "close" }) })), index, filter: "" },
  back: undefined,
  error: "",
});

test("an open list fits the pane under its row, with the selected choice on its page and a line that counts the choices past the page", () => {
  // A pane of 8 lines: the row, the filter, 4 choices, and the count, with one line of the pane left.
  expect(text(fieldLines(github, [], 5, labels(7), 60, 8)[5] ?? [])).toEqual([
    " › labels      bug, export",
    "               /▏",
    "                   label05",
    "                   label06",
    "                   label07",
    "               ›   label08",
    "                 5-8 of 16",
  ]);
  // A tall pane shows a page of at most 10 lines.
  expect(text(fieldLines(github, [], 5, labels(0), 60, 30)[5] ?? []).slice(-2)).toEqual(["                   label08", "                 1-8 of 16"]);
});

test("the reason that an open list has no values wraps under its row, so it shows whole", () => {
  const empty: Form = { step: { kind: "list", title: "status", choices: [], index: 0, filter: "", empty: "#1 is in no GitHub Project, so it has no status. Add a Project first." }, back: undefined, error: "" };
  expect(text(fieldLines(github, [], 2, empty, 60, 30)[2] ?? []).slice(1)).toEqual([
    "               /▏",
    "                 #1 is in no GitHub Project, so it has no",
    "                 status. Add a Project first.",
  ]);
});
