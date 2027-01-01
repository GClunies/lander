import { expect, test } from "bun:test";
import type { Form } from "../../src/board/form/edit.ts";
import { fieldBlocks, fieldsOf, fieldStep } from "../../src/board/form/fields.ts";
import type { Line } from "../../src/board/lines.ts";
import type { IssueValues, StoredIssue, TrackerOption } from "../../src/core/sync/values.ts";
import type { Write } from "../../src/core/sync/write.ts";

const text = (lines: Line[]) => lines.map((line) => line.parts.map((part) => part.text).join("").trimEnd());
const values: IssueValues = {
  title: "Add invoice export",
  body: "\n  \nFirst line of the body.\nSecond line.",
  state: "open",
  status: [
    { project: null, option: { id: "IS_kgAE", name: "In progress" } },
    { project: { id: "p1", name: "Billing" }, option: { id: "o1", name: "Todo" } },
    { project: { id: "p2", name: "Roadmap" }, option: null },
  ],
  phase: "started",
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
const linear: StoredIssue = { ...github, tracker: "linear", source: "DATA", key: "DATA-1", values: { ...values, status: [{ project: null, option: { id: "w1", name: "Todo" } }], phase: "planned", projects: [{ id: "p1", name: "Billing" }], priority: 2, due_date: "2026-12-31", estimate: { id: "3", name: "M" } } };

type Given = Parameters<typeof fieldBlocks>;
/** The text of the lines of each row of the two columns. */
const rowsText = (...given: Given) => fieldBlocks(...given).rows.map(({ lines }) => text(lines));
/** The text of the lines of the row of the two columns that holds the field. */
const rowText = (field: string, ...given: Given) => text(fieldBlocks(...given).rows.find(({ fields }) => fields.some((each) => each === field))?.lines ?? []);
/** The text of the outcomes under the row of the two columns that holds the field. */
const outcomesText = (field: string, ...given: Given) => text(fieldBlocks(...given).rows.find(({ fields }) => fields.some((each) => each === field))?.outcomes ?? []);
/** The text of the lines of the title. */
const titleText = (...given: Given) => text(fieldBlocks(...given).title.lines);

test("the fields of an Issue of each Tracker show in two columns with their labels and values, and the phase beside the status with its glyph", () => {
  expect(rowsText(github, [], "title", undefined, 84, 30)).toEqual([
    ["  Status     In progress                    Phase      ◑ Started"],
    ["  Projects   Billing, Roadmap               Labels     bug, export"],
    ["  Blockers   #2                             Assignees  none"],
    ["                                            Milestone  none"],
  ]);
  expect(rowsText(linear, [], "title", undefined, 84, 30)).toEqual([
    ["  Status     Todo                           Phase      ◔ Planned"],
    ["  Project    Billing                        Labels     bug, export"],
    ["  Priority   high                           Assignees  none"],
    ["  Estimate   M                              Milestone  none"],
    ["  Blockers   #2                             Due date   2026-12-31"],
    ["  Team       DATA"],
  ]);
});

test("the fields that tab selects follow the reading order of each Tracker, without the phase", () => {
  expect(fieldsOf("github")).toEqual(["title", "status", "projects", "labels", "blockers", "assignees", "milestone", "body"]);
  expect(fieldsOf("linear")).toEqual(["title", "status", "projects", "labels", "priority", "assignees", "estimate", "milestone", "blockers", "due_date", "team", "body"]);
});

test("the title is a heading that wraps over a rule, and the selected field has the marker and the band, which in a column covers only its cell", () => {
  const long: StoredIssue = { ...github, values: { ...values, title: "Add the export of each invoice to the new ledger" } };
  const { title, body } = fieldBlocks(long, [], "title", undefined, 40, 30);
  expect(text(title.lines)).toEqual(["› Add the export of each invoice to the", "  new ledger", `  ${"━".repeat(37)}`]);
  expect(title.lines.map(({ band }) => band)).toEqual([true, true, false]);
  expect(title.lines[0]?.parts[1]).toMatchObject({ color: "accent", bold: true });
  expect(text(body.lines)).toEqual(["  Description"]);
  const [line] = fieldBlocks(github, [], "labels", undefined, 84, 30).rows[1]?.lines ?? [];
  const banded = (line?.parts ?? []).filter(({ band }) => band).map((part) => part.text).join("");
  expect(banded).toBe("› Labels     bug, export".padEnd(42));
});

test.each([github, linear])("an Issue that Lander has not read since it stores the phase shows none as its phase, and one with no status shows none as its status", (issue) => {
  const unread: StoredIssue = { ...issue, values: { ...issue.values, status: [{ project: null, option: null }], phase: null } };
  expect(rowText("status", unread, [], "title", undefined, 84, 30)).toEqual(["  Status     none                           Phase      none"]);
});

/** The statuses of the source of the GitHub Issue, and the Status options of its Project Billing. */
const statuses: TrackerOption[] = [
  { kind: "status", parent: null, id: "IS_kgAE", name: "In progress" },
  { kind: "status", parent: null, id: "IS_kgAF", name: "Done" },
  { kind: "status", parent: "p1", id: "o1", name: "Todo" },
  { kind: "status", parent: "p1", id: "o2", name: "Shipped" },
];

/** The status list of the GitHub Issue with the status. */
const statusStep = (option: { id: string; name: string } | null) => {
  const issue: StoredIssue = { ...github, values: { ...values, status: [{ project: null, option }, { project: { id: "p1", name: "Billing" }, option: { id: "o1", name: "Todo" } }] } };
  const step = fieldStep(issue, "status", { options: statuses, teams: () => [], blockers: () => [], texts: () => {
      throw new Error("The status list reads no text.");
    },
  });
  if (step.kind !== "list") throw new Error("The status field opens a list.");
  return { issue, step };
};

test("the status list of a GitHub Issue gives the statuses of the Issue and no Status of a Project, with the current one marked, and a pick sets the status of the Issue itself", () => {
  const { issue, step } = statusStep({ id: "IS_kgAE", name: "In progress" });
  expect(step.choices.map(({ label, current }) => ({ label, current }))).toEqual([{ label: "In progress", current: true }, { label: "Done", current: false }]);
  expect(step.choices[1]?.choose()).toEqual({ kind: "edit", issue, change: { field: "status", kind: "set", value: { project: null, name: "Done" } } });
});

test("the status list marks no choice for a status that it does not offer, and the row still shows that status", () => {
  const { issue, step } = statusStep({ id: "IS_kgAH", name: "Duplicate" });
  expect(step.choices.map(({ current }) => current)).toEqual([false, false]);
  expect(rowText("status", issue, [], "title", undefined, 84, 30)[0]).toStartWith("  Status     Duplicate ");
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
  expect(rowText("team", linear, [], "team", { step: { ...step, index: 2 }, back: undefined, error: "" }, 53, 30).slice(2)).toEqual([
    "               ● DATA  Data",
    "                 ADS  Ads  leaves the board",
    "             ›   INTD  Internal De…  leaves the board",
  ]);
});

/** The write of an edit of #1, pending unless `more` settles it. */
const write = (more: object) => ({ id: 1, source_id: "edit:1", tracker: "github", made_at: 0, sent_at: null, issue_id: 1, repo_id: 1, source: "acme/data", kind: "set", outcome: null, settled_at: null, reason: null, ...more }) as Write;
const lost = (outcome: "skipped" | "failed", reason: string) => ({ outcome, settled_at: 1, reason });
const titleWrite = { field: "title", base: "Add invoice export", value: "Add the export" };
const docs = { field: "labels", kind: "add", base: values.labels, value: { id: "l3", name: "docs" } };

test("a field ends with the mark of its pending write, also where its value wraps between two values, and a write that is done leaves no mark", () => {
  expect(titleText(github, [write(titleWrite)], "status", undefined, 40, 30)[0]).toBe("  Add invoice export  ◌");
  expect(titleText(github, [write({ ...titleWrite, outcome: "done", settled_at: 1 })], "status", undefined, 40, 30)).toEqual(["  Add invoice export", `  ${"━".repeat(37)}`]);
  const wrapped = rowText("labels", github, [write(docs)], "title", undefined, 50, 30);
  expect(wrapped.map((line) => line.slice(25))).toEqual(["  Labels     bug,", "             export  ◌"]);
});

test("a skipped or failed write shows its reason under its field, until a newer write changes the same target", () => {
  const failed = write({ ...docs, ...lost("failed", "GitHub refused the label.") });
  const skipped = write({ field: "milestone", base: null, value: { id: "m1", name: "v1" }, ...lost("skipped", "The milestone changed.") });
  const right = (field: string, writes: Write[]) => outcomesText(field, github, writes, "title", undefined, 84, 30).map((line) => line.slice(42));
  const label = ['             ✕ failed  add label "docs"', "             GitHub refused the label."];
  expect(right("labels", [failed, skipped])).toEqual(label);
  expect(right("milestone", [failed, skipped])).toEqual(['             ↷ skipped  milestone "v1"', "             The milestone changed."]);
  // A write of another label keeps the reason, and a newer write of the same label takes its place.
  expect(right("labels", [failed, write({ ...docs, value: { id: "l4", name: "ui" } })])).toEqual(label);
  expect(right("labels", [failed, write({ ...docs, kind: "remove" })])).toEqual([]);
});

test("a failed write that changes no field of the pane shows under the title, which its pending write does not mark, and a write of the state counts for the status", () => {
  const remove = { field: "issue", kind: "delete", base: {}, value: { rewire: [] } };
  const state = { field: "state", base: "open", value: "closed" };
  const failed = [write({ ...remove, ...lost("failed", "GitHub refused the delete.") }), write({ ...state, ...lost("failed", "GitHub is down.") })];
  expect(text(fieldBlocks(github, failed, "status", undefined, 84, 30).title.outcomes)).toEqual(["  ✕ failed  delete", "  GitHub refused the delete."]);
  expect(titleText(github, [write(remove)], "status", undefined, 84, 30)[0]).toBe("  Add invoice export");
  expect(outcomesText("status", github, failed, "title", undefined, 84, 30)).toEqual(["             ✕ failed  state closed", "             GitHub is down."]);
  // A newer status of the Issue takes the place of the state, because both open or close the Issue.
  const status = write({ field: "status", base: values.status, value: { project: null, name: "Done" } });
  expect(outcomesText("status", github, [...failed, status], "title", undefined, 84, 30)).toEqual([]);
  expect(rowText("status", github, [write(state)], "title", undefined, 84, 30)[0]).toStartWith("  Status     In progress  ◌");
});

test("a word wider than its room breaks at the edge, and a name of a list that is wider than its column breaks at its spaces, so no value is cut", () => {
  const wide: StoredIssue = { ...github, values: { ...values, title: "A".repeat(50), projects: [{ id: "p1", name: "Redesign of the board and of its panes" }] } };
  expect(titleText(wide, [], "status", undefined, 40, 30).slice(0, 2)).toEqual([`  ${"A".repeat(37)}`, `  ${"A".repeat(13)}`]);
  expect(rowText("projects", wide, [], "title", undefined, 84, 30).map((line) => line.slice(0, 42).trimEnd())).toEqual(["  Projects   Redesign of the board and of", "             its panes"]);
});

test("an open text field shows the end of the typed text with the cursor in place of its value, and the reason of a refused write under it", () => {
  const open = (typed: string, error: string): Form => ({ step: { kind: "text", title: "Title", text: typed, done: "save", ends: () => ({ kind: "delete", add: () => [] }) }, back: undefined, error });
  const title = open("A title much longer than the row", "The title of an Issue cannot be empty.");
  expect(titleText(github, [], "title", title, 30, 30)).toEqual(["› … much longer than the row▏", `  ${"━".repeat(27)}`, "  The title of an Issue cannot", "  be empty."]);
  // The mark of a pending write takes its room from the start of the text, so the cursor still shows.
  expect(titleText(github, [write(titleWrite)], "title", title, 30, 30)[0]).toEndWith("longer than the row▏  ◌");
  const due = rowText("due_date", linear, [], "due_date", open("2026-13-01", "A due date is a day."), 84, 30);
  expect(due.map((line) => line.slice(42))).toEqual(["› Due date   2026-13-01▏", "             A due date is a day."]);
});

test("the status has the mark of a pending write of the status of the Issue itself, and not of its Status in a GitHub Project", () => {
  const status = (project: { id: string; name: string } | null) => write({ field: "status", base: values.status, value: { project, name: "Done" } });
  const left = (pending: Write) => rowText("status", github, [pending], "title", undefined, 84, 30)[0]?.slice(0, 42).trimEnd();
  expect(left(status(null))).toBe("  Status     In progress  ◌");
  expect(left(status({ id: "p1", name: "Billing" }))).toBe("  Status     In progress");
});

/** The open list of the labels, with 16 labels to pick, and `index` selected. */
const labels = (index: number): Form => ({
  step: { kind: "list", title: "Labels", choices: Array.from({ length: 16 }, (_, at) => ({ label: `label${String(at + 1).padStart(2, "0")}`, current: false, choose: () => ({ kind: "close" }) })), index, filter: "" },
  back: undefined,
  error: "",
});

test("an open list fits the pane under its row from the column of its values, with the selected choice on its page and a line that counts the choices past the page", () => {
  // A pane of 8 lines: the row, the filter, 4 choices, and the count, with one line of the pane left.
  expect(rowText("labels", github, [], "labels", labels(7), 84, 8)).toEqual([
    "  Projects   Billing, Roadmap             › Labels     bug, export",
    `${" ".repeat(55)}/▏`,
    `${" ".repeat(55)}    label05`,
    `${" ".repeat(55)}    label06`,
    `${" ".repeat(55)}    label07`,
    `${" ".repeat(55)}›   label08`,
    `${" ".repeat(55)}  5-8 of 16`,
  ]);
  // A tall pane shows a page of at most 10 lines.
  expect(rowText("labels", github, [], "labels", labels(0), 84, 30).slice(-2)).toEqual([`${" ".repeat(55)}    label08`, `${" ".repeat(55)}  1-8 of 16`]);
});

test("the reason that an open list has no values wraps under its row, so it shows whole", () => {
  const empty: Form = { step: { kind: "list", title: "Estimate", choices: [], index: 0, filter: "", empty: "Estimates are off for the Linear team DATA, so DATA-1 takes no estimate." }, back: undefined, error: "" };
  expect(rowText("estimate", linear, [], "estimate", empty, 60, 30).slice(1)).toEqual([
    "             /▏",
    "               Estimates are off for the Linear team DATA,",
    "               so DATA-1 takes no estimate.",
  ]);
});
