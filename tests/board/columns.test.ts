import { expect, test } from "bun:test";
import * as fc from "fast-check";
import { headerLines } from "../../src/board/header/header.ts";
import type { Line } from "../../src/board/lines.ts";
import { columnsOf, itemLine, previewLines } from "../../src/board/list.ts";
import { type Item, itemsOf, type View } from "../../src/board/tree.ts";
import { type AbsolutePath, type ColumnName, columnNames } from "../../src/core/config/user-file.ts";
import type { Stage } from "../../src/core/stage.ts";
import type { Phase } from "../../src/core/sync/values.ts";
import type { IssueWork, Work } from "../../src/core/work.ts";
import type { AgentState } from "../../src/telemetry/agent.ts";
import { closedIssue, defaultColumns, issue, now } from "./issue.ts";

const open: View = { folded: new Set(), filter: "", closed: false };
const ready: Stage = { kind: "ready", reason: "no agent yet" };
const text = (line: Line) => line.parts.map((part) => part.text).join("");

/** One Project with an Issue for each value of each column, one closed Issue, and a request, in the Repo lander. */
const work: Work = {
  repos: [{ id: 1, name: "lander", owner: "GClunies" }],
  projects: [{ id: 3, title: "Search", url: "https://github.com/users/GClunies/projects/3" }],
  issues: [
    { ...issue(38, "Search by owner", { kind: "blocked", blockers: ["#41", "#42"], reason: "blocked by #41, #42" }), project_id: 3, estimate: "3" },
    { ...issue(41, "Search by label in each list of the board", { kind: "ci", failed: true, reason: "check `test` failed" }), project_id: 3, status: "In review", status_position: 4, phase: "started", agent_id: 7 },
    { ...issue(42, "Search by status", { kind: "mergeable", pull_request_id: 1, reason: "approved by alice" }), project_id: 3, status: "In progress", status_position: 3, phase: "started", agent_id: 8 },
  ],
  closed: [{ ...closedIssue(30, "Search by ID"), project_id: 3 }],
  requests: [{ id: 9, repo_id: 1, request: "Bump the lockfile", stage: { kind: "started", reason: "the agent has opened no PR" }, older_open: false, merge: null, changed_at: now, agent_id: 9 }],
  agents: [],
  creates: [],
  undelivered: new Set(),
};
const states = new Map<string, AgentState>([
  ["issue:41", { kind: "working" }],
  ["issue:42", { kind: "needs_you", reason: "stuck" }],
]);

/** What the user chose for a screen of the list, and the drafts that wait for the user. */
type Choices = { view?: View; columns?: readonly ColumnName[]; tags?: ReadonlyMap<string, "warn"> };

/** The lines of the list as the board draws them, each with its item. */
function screen(shown: Work, size: number, { view = open, columns = defaultColumns, tags = new Map() }: Choices = {}): { item: Item; line: Line }[] {
  const items = itemsOf(shown, view);
  const widths = columnsOf(items, states, tags, columns, now, size);
  return items.map((item) => ({ item, line: itemLine(item, states, tags, widths, now, size, false) }));
}
const rows = (shown: Work, size: number, choices?: Choices) => screen(shown, size, choices).map(({ line }) => text(line).trimEnd());
/** The headings of the first Repo line. */
const headingsAt = (shown: Work, size: number, choices?: Choices) => (screen(shown, size, choices)[1]?.line.parts ?? []).flatMap((part) => (part.underline ? [part.text] : []));
/** The headings of the first Repo line, and the width of the titles of the Issues under it, when Phase is the first column. */
const stepAt = (shown: Work, size: number, choices?: Choices) => [headingsAt(shown, size, choices).join(" "), (rows(shown, size, choices)[3] ?? "").slice(12).indexOf("◑") - 4];

test("each Repo line with an Issue under it holds the headings, and each value stands under its heading", () => {
  expect(rows(work, 120)).toEqual([
    `   ${"─".repeat(52)} GClunies  1 Repo · 3 Issues ${"─".repeat(35)}`,
    "   lander  3 Issues                                  Phase  Status       Est  Blockers  PR         Agent        Updated",
    "     Search      ━━━━━━━━━━  1/4",
    "       #41  Search by label in each list of the bo…    ◑    In review                   CI failed  ● working        now",
    "       #42  Search by status                           ◑    In progress                 can merge  ■ needs you      now",
    "       #38  Search by owner                            ◔    Todo           3  #41 +1                                now",
    "     No Project  ━━━━━━━━━━  0/0",
    "            Bump the lockfile                                                                                       now",
  ]);
});

test("at 84, 120, and 160 columns each value starts or ends where its heading does, and the symbol of the phase is in the center of its heading", () => {
  for (const size of [84, 120, 160]) {
    const [, head = "", , label = "", status = "", owner = ""] = rows(work, size);
    const starts = (heading: string, row: string, value: string) => expect([size, value, row.indexOf(value, head.indexOf("Phase"))]).toEqual([size, value, head.indexOf(heading)]);
    expect(label.indexOf("◑")).toBe(head.indexOf("Phase") + 2);
    expect(owner.indexOf("◔")).toBe(head.indexOf("Phase") + 2);
    starts("Status", owner, "Todo");
    starts("Blockers", owner, "#41 +1");
    starts("PR", label, "CI failed");
    starts("PR", status, "can merge");
    starts("Agent", label, "● working");
    starts("Agent", status, "■ needs you");
    if (size === 84) continue;
    expect(owner.indexOf("3", head.indexOf("Est"))).toBe(head.indexOf("Est") + 2);
    expect(label).toHaveLength(head.length);
  }
});

test("the list shows only the chosen columns in the chosen order, and each of the assignees and the labels stands under its heading", () => {
  const people: Work = { ...work, issues: work.issues.map((row) => (row.id === 42 ? { ...row, assignees: ["alice", "bob"], labels: ["bug", "good\nfirst"] } : row)) };
  expect(rows(people, 100, { columns: ["labels", "status", "assignees", "phase"] }).slice(1)).toEqual([
    "   lander  3 Issues                                 Labels           Status       Assignees   Phase",
    "     Search      ━━━━━━━━━━  1/4",
    "       #41  Search by label in each list of the b…                   In review                  ◑",
    "       #42  Search by status                        bug, good first  In progress  alice, bob    ◑",
    "       #38  Search by owner                                          Todo                       ◔",
    "     No Project  ━━━━━━━━━━  0/0",
    "            Bump the lockfile",
  ]);
});

test("with no column the list shows only the ID and the title with the mark of a write and the tag of a draft, and the Repo line has no heading", () => {
  const writing: Work = { ...work, issues: work.issues.map((row) => (row.id === 42 ? { ...row, write_pending: true } : row)) };
  expect(rows(writing, 71, { columns: [], tags: new Map([["issue:38", "warn"]]) }).slice(1)).toEqual([
    "   lander  3 Issues",
    "     Search      ━━━━━━━━━━  1/4",
    "       #41  Search by label in each list of the board",
    "       #42  Search by status                           ◌ write pending",
    "       #38  Search by owner  draft",
    "     No Project  ━━━━━━━━━━  0/0",
    "            Bump the lockfile",
  ]);
});

test("a status with a short name shows it in the list and its full name in the preview, and the filter finds the Issue by either in any case", () => {
  const named: Work = { ...work, issues: work.issues.map((row) => (row.id === 41 ? { ...row, status: "Waiting for the customer", short_status: "Cust QA" } : row)) };
  const row = rows(named, 120)[3];
  expect(row).toContain("  ◑    Cust QA  ");
  expect(row).not.toContain("Waiting");
  const found = (filter: string) => itemsOf(named, { ...open, filter }).filter((item) => item.kind === "issue");
  for (const filter of ["cust qa", "CUST", "waiting FOR"]) expect([filter, ...found(filter).map(({ issue }) => issue.key)]).toEqual([filter, "#41"]);
  const [item] = found("cust");
  if (item === undefined) throw new Error("The filter finds no Issue.");
  expect(previewLines(item, named, states, 120).map(text)[2]).toContain("◑ Started · Waiting for the customer · CI failed");
});

test("each line fits the board and Project lines keep their counts and cut titles before the first column at every width", () => {
  const word = fc.string({ minLength: 1, maxLength: 40 });
  const words = fc.array(word, { maxLength: 3 });
  const shape = fc.record({ title: word, status: fc.option(word), short_status: fc.option(word), assignees: words, labels: words, estimate: fc.option(fc.constantFrom("3", "XL")), write_pending: fc.boolean(), blockers: fc.constantFrom<string[]>([], ["#1"], ["DATA-1000", "#2"]) });
  fc.assert(
    fc.property(fc.array(shape, { maxLength: 4 }), fc.integer({ min: 20, max: 200 }), word, fc.shuffledSubarray([...columnNames]), fc.boolean(), fc.boolean(), (shapes, size, project, columns, draft, folded) => {
      const issues = shapes.map((fields, at): IssueWork => ({ ...issue(at + 41, "", ready), ...fields, project_id: 3 }));
      issues.push(issue(50, "Export", ready));
      const view = { closed: true, filter: "", folded: new Set(folded ? ["project:1:3"] : []) };
      const tags = new Map<string, "warn">([["issue:41", "warn"]]);
      if (draft) tags.set("project:3", "warn");
      const shown = { ...work, projects: [{ id: 3, title: project, url: "" }], issues };
      const items = itemsOf(shown, view);
      const layout = columnsOf(items, states, tags, columns, now, size);
      const drawn = items.map((item) => ({ item, line: itemLine(item, states, tags, layout, now, size, false) }));
      expect(drawn.map(({ line }) => Bun.stringWidth(text(line)))).toEqual(drawn.map(() => size));
      const repo = drawn.find(({ item }) => item.kind === "repo");
      if (repo === undefined) throw new Error("The list has no Repo.");
      const parts = repo.line.parts;
      const heading = parts.findIndex((part) => part.underline);
      const columnsWidth = [...layout.widths.values()].reduce((sum, width) => sum + (width === 0 ? 0 : 2 + width), 0);
      const left = size - 1 - columnsWidth;
      if (heading >= 0) {
        const headingStart = Bun.stringWidth(parts.slice(0, heading).map((part) => part.text).join(""));
        expect(headingStart).toBeGreaterThanOrEqual(Math.max(0, left) + 2);
      }
      for (const { item, line } of drawn) {
        if (item.kind !== "project") continue;
        const count = `${item.closed}/${item.total}`;
        const tail = count + (item.open ? "" : " …");
        const row = text(line).trimEnd();
        expect(row).toEndWith(tail);
        // Five cells of indent, one title cell, two spaces, the count and room for the closed mark.
        if (left >= 5 + 1 + 2 + count.length + 2) expect(Bun.stringWidth(row)).toBeLessThanOrEqual(left);
        else expect(row).toBe(`     ${tail}`);
      }
    }),
  );
});

test("only a Repo line with an Issue under it has the headings, each underlined, and no other part of the list is underlined", () => {
  const more: Work = {
    ...work,
    repos: [...work.repos, { id: 2, name: "data", owner: "GClunies" }, { id: 3, name: "web", owner: "GClunies" }, { id: 4, name: "docs", owner: "GClunies" }],
    issues: [...work.issues, { ...issue(5, "Export", ready), repo_id: 4 }, { ...issue(6, "Import", ready), repo_id: 3 }],
    requests: work.requests.map((request) => ({ ...request, repo_id: 2 })),
  };
  // data has only a request, and the Issue of web is in a closed group.
  const view: View = { ...open, folded: new Set(["project:3:none"]) };
  const underlined = screen(more, 160, { view }).flatMap(({ item, line }) => {
    const texts = line.parts.flatMap((part) => (part.underline ? [part.text] : []));
    return texts.length === 0 ? [] : [[item.id, ...texts]];
  });
  const headings = ["Phase", "Status", "Est", "Blockers", "PR", "Agent", "Updated"];
  expect(underlined).toEqual([["repo:4", ...headings], ["repo:1", ...headings]]);
});

test("a column with no value in the list takes no room, and its heading goes too", () => {
  const plainWork: Work = { ...work, issues: [{ ...issue(5, "Export", ready), status: null, changed_at: null }], closed: [], requests: [] };
  expect(rows(plainWork, 60).slice(1)).toEqual([
    "   lander  1 Issue                         Phase  Status",
    "     No Project  ━━━━━━━━━━  0/1",
    "       #5  Export                            ◔    No status",
  ]);
});

test("when the board gets narrow the title shrinks to 20 cells, then Updated becomes Upd, Est leaves, Status shrinks, Updated leaves, and Status leaves, and then the title shrinks again", () => {
  const step = (size: number) => stepAt(work, size);
  const all = "Phase Status Est Blockers PR Agent Updated";
  expect(step(101)).toEqual([all, 20]);
  expect(step(100)).toEqual([all.replace("Updated", "Upd"), 23]);
  expect(step(97)).toEqual([all.replace("Updated", "Upd"), 20]);
  expect(step(96)).toEqual(["Phase Status Blockers PR Agent Upd", 24]);
  expect(step(92)).toEqual(["Phase Status Blockers PR Agent Upd", 20]);
  expect(rows(work, 92)[4]).toContain("In progress");
  expect(step(91)).toEqual(["Phase Status Blockers PR Agent Upd", 20]);
  expect(rows(work, 91)[4]).toContain("In progre…");
  expect(rows(work, 88)[4]).toContain("In pro…");
  expect(step(88)).toEqual(["Phase Status Blockers PR Agent Upd", 20]);
  expect(step(87)).toEqual(["Phase Status Blockers PR Agent", 24]);
  expect(step(83)).toEqual(["Phase Status Blockers PR Agent", 20]);
  expect(step(82)).toEqual(["Phase Blockers PR Agent", 28]);
  expect(step(74)).toEqual(["Phase Blockers PR Agent", 20]);
  expect(step(60)).toEqual(["Phase Blockers PR Agent", 6]);
});

test("Labels take at most 24 cells, and when the board gets narrow Labels shrink to their heading and leave, then Assignees shrink and leave, and then the other columns give way", () => {
  const people: Work = { ...work, issues: work.issues.map((row) => (row.id === 41 ? { ...row, assignees: ["alice", "bob", "carol"], labels: ["bug", "board", "search", "performance"] } : row)) };
  const columns: readonly ColumnName[] = [...defaultColumns, "assignees", "labels"];
  const step = (size: number) => stepAt(people, size, { columns });
  const row = (size: number) => rows(people, size, { columns })[3];
  const all = "Phase Status Est Blockers PR Agent Updated Assignees Labels";
  const noLabels = all.replace(" Labels", "");
  const neither = noLabels.replace(" Assignees", "");
  expect(step(160)).toEqual([all, 34]);
  expect(row(160)).toEndWith("  alice, bob, carol  bug, board, search, per…");
  expect(step(146)).toEqual([all, 20]);
  expect(row(146)).toEndWith("  alice, bob, carol  bug, board, search, per…");
  expect(step(145)).toEqual([all, 20]);
  expect(row(145)).toEndWith("  alice, bob, carol  bug, board, search, pe…");
  expect(step(128)).toEqual([all, 20]);
  expect(row(128)).toEndWith("  alice, bob, carol  bug, …");
  expect(step(127)).toEqual([noLabels, 27]);
  expect(step(120)).toEqual([noLabels, 20]);
  expect(row(120)).toEndWith("  alice, bob, carol");
  expect(step(119)).toEqual([noLabels, 20]);
  expect(row(119)).toEndWith("  alice, bob, car…");
  expect(step(112)).toEqual([noLabels, 20]);
  expect(row(112)).toEndWith("  alice, b…");
  expect(step(111)).toEqual([neither, 30]);
  expect(step(101)).toEqual([neither, 20]);
  expect(step(100)).toEqual([neither.replace("Updated", "Upd"), 23]);
});

test("the mark of a pending write keeps its column after the title with no heading, and on a narrow board it keeps its glyph before a column gives way", () => {
  const writing: Work = { ...work, issues: work.issues.map((row) => (row.id === 42 ? { ...row, write_pending: true } : row)) };
  expect(rows(writing, 130)[4]).toMatch(/ {2}Search by status {2,}◌ write pending {4}◑ {4}In progress /);
  expect(rows(writing, 110)[4]).toMatch(/ {2}Search by status {2,}◌ {4}◑ {4}In progress /);
  expect(headingsAt(writing, 110)).toContain("Updated");
});

test("a pending create shows + new in the Phase column, its mark, and its age", () => {
  const value = { id: "c1", title: "Refunds", body: "", labels: [], assignees: [], milestone: null, projects: [], status: null, priority: null, due_date: null };
  const create: Work["creates"][number] = { id: 1, kind: "create", field: "issue", issue_id: null, repo_id: 1, tracker: "github", source: "GClunies/lander", source_id: "create:c1", base: null, value, made_at: now - 60_000, sent_at: null, settled_at: null, outcome: null, reason: null };
  const [, head = "", row = ""] = rows({ ...work, creates: [create] }, 130);
  expect(row.indexOf("+ new")).toBe(head.indexOf("Phase"));
  expect(row).toMatch(/^ +Refunds +◌ write pending {2}\+ new +1m$/);
});

test("in a Project the Issues are in the order of the phases, the furthest status first in a phase, then the key, and d shows and hides the closed phases", () => {
  const at = (id: number, phase: Phase, status_position: number | null): IssueWork => ({ ...issue(id, "Step", ready), phase, status_position });
  const ordered: Work = {
    ...work,
    issues: [at(1, "triage", 1), at(2, "backlog", null), at(3, "backlog", 1), at(10, "planned", 2), at(9, "planned", 2), at(4, "started", 3), at(5, "started", 7), { ...at(6, "completed", 9), state: "closed" }, { ...at(7, "completed", 9), state: "closed", agent_id: 7 }],
    closed: [
      { ...closedIssue(8, "Step"), phase: "duplicate" },
      { ...closedIssue(11, "Step"), phase: "cancelled" },
    ],
    requests: [],
    agents: [{ id: 7, repo: "lander", harness: "claude", session: "s7", block: "block-7", folder: "/tmp/agent-7" as AbsolutePath, label: "", tab_name: null }],
  };
  const keys = (view: View) => itemsOf(ordered, view).flatMap((item) => (item.kind === "issue" ? [item.issue.id] : []));
  // The agent of 7 runs, so it shows also while the closed Issues are hidden.
  expect(keys(open)).toEqual([5, 4, 9, 10, 3, 2, 1, 7]);
  expect(keys({ ...open, closed: true })).toEqual([5, 4, 9, 10, 3, 2, 1, 6, 7, 11, 8]);
});

test("the filter matches the ID, the title, the status, and the phase in any case, and finds the closed Issues while they are hidden", () => {
  const found = (filter: string) => itemsOf(work, { ...open, filter }).flatMap((item) => (item.kind === "issue" ? [item.issue.key] : []));
  expect(found("STARTED")).toEqual(["#41", "#42"]);
  expect(found("planned")).toEqual(["#38"]);
  expect(found("completed")).toEqual(["#30"]);
  expect(found("in rev")).toEqual(["#41"]);
  expect(found("done")).toEqual(["#30"]);
  expect(found("by id")).toEqual(["#30"]);
  expect(found("#38")).toEqual(["#38"]);
  expect(found("ready")).toEqual([]);
});

test("the name of each owner is in the center of the width, whatever its counts are, and its counts follow it", () => {
  const owners: Work = { ...work, repos: [...work.repos, { id: 2, name: "data", owner: "crexi" }, { id: 3, name: "web", owner: "crexi" }] };
  for (const size of [84, 121]) {
    for (const row of rows(owners, size).filter((line) => line.includes("──"))) {
      const name = row.includes("crexi") ? "crexi" : "GClunies";
      expect(Math.abs(row.indexOf(name) * 2 + name.length - size)).toBeLessThanOrEqual(1);
      expect(row).toMatch(new RegExp(`─ ${name} {2}\\d Repos? · \\d Issues? ─`));
    }
  }
});

test("the bar of a Project leaves when it would stand under a heading, and then a long title is cut before the headings", () => {
  const long: Work = { ...work, projects: [{ id: 3, title: "Search each list of the board by its words", url: "" }] };
  const line = (size: number) => rows(long, size)[2];
  expect(line(160)).toBe("     Search each list of the board by its words  ━━━━━━━━━━  1/4");
  expect(line(130)).toBe("     Search each list of the board by its words  1/4");
  expect(line(113)).toBe("     Search each list of the board b…  1/4");
  expect(line(60)).toBe("     Searc…  1/4");
  expect(line(55)).toBe("     …  1/4");
  expect(line(54)).toBe("     1/4");
  expect(line(20)).toBe("     1/4");
  const tags = new Map<string, "warn">([["project:3", "warn"]]);
  expect(rows(long, 64, { tags })[2]).toBe("     Se…  draft  1/4");
  expect(rows(long, 54, { tags })[2]).toBe("     1/4");
  const view = { ...open, folded: new Set(["project:1:3"]) };
  expect(rows(long, 25, { columns: [], view })[2]).toBe("     Search each…  1/4 …");
});

test("when only the count fits, a selected closed Project keeps its mark and count without a draft tag or extra gap", () => {
  const items = itemsOf({ ...work, issues: [...work.issues, issue(50, "Export", ready)] }, { ...open, folded: new Set(["project:1:3"]) });
  const project = items.find((item) => item.id === "project:1:3");
  if (project === undefined) throw new Error("The list has no Search Project.");
  const tags = new Map<string, "warn">([["project:3", "warn"]]);
  const columns = columnsOf(items, states, tags, ["phase"], now, 20);
  const selected = itemLine(project, states, tags, columns, now, 20, true);
  expect(text(selected).trimEnd()).toBe(" ›   1/4 …");
  expect(selected.parts.slice(3, 6)).toEqual([{ text: "  " }, { text: "1/4", color: "muted" }, { text: " …", color: "faint" }]);
});

test("the preview shows the Repo and count of a Project and the full facts of an Issue or request", () => {
  const preview = (id: string) => {
    const item = itemsOf(work, { ...open, closed: true }).find((shown) => shown.id === id);
    if (item === undefined) throw new Error(`The list has no line ${id}.`);
    return previewLines(item, work, states, 120).map((line) => text(line).trim());
  };
  expect(preview("project:1:3")[1]).toBe("lander · 1/4");
  expect(preview("issue:38")).toEqual(["#38  Search by owner", "lander · Search · https://github.com/acme/data/issues/38", "◔ Planned · Todo · estimate 3 · blocked by #41, #42 · no agent"]);
  expect(preview("issue:41")[2]).toBe("◑ Started · In review · CI failed · ● working · check `test` failed");
  expect(preview("issue:42")[2]).toBe("◑ Started · In progress · PR can merge · ■ needs you · stuck · approved by alice");
  expect(preview("issue:30")[2]).toBe("✓ Completed · Done · no agent");
  // A closed Issue shows no blocker, so the reason of its stage names it.
  const gone: Work = { ...work, issues: [{ ...issue(38, "Search by owner", { kind: "blocked", blockers: ["#41"], reason: "blocked by #41" }), state: "closed", phase: "cancelled", status: "Not planned", blockers: [] }] };
  const [closed] = itemsOf(gone, { ...open, closed: true }).filter((item) => item.kind === "issue" && item.issue.stage !== null);
  if (closed === undefined) throw new Error("The list has no closed Issue with a stage.");
  expect(previewLines(closed, gone, states, 120).map((line) => text(line).trim())[2]).toBe("⊘ Cancelled · Not planned · no agent · blocked by #41");
  // A request has no phase and no status.
  expect(preview("request:9")).toEqual(["Bump the lockfile", "lander · No Project · a request of agent 9", "agent 9 · the agent has opened no PR"]);
});

test("the PR column names what the PR of each stage says, and is empty with no open PR", () => {
  const stages: [Stage, string][] = [
    [{ kind: "conflict", pull_request_id: 1, base: "main", reason: "" }, "conflict"],
    [{ kind: "behind", pull_request_id: 1, base: "main", reason: "" }, "open"],
    [{ kind: "ci", failed: false, reason: "" }, "open"],
    [{ kind: "ci", failed: true, reason: "" }, "CI failed"],
    [{ kind: "in-review", reason: "" }, "open"],
    [{ kind: "mergeable", pull_request_id: 1, reason: "" }, "can merge"],
    [{ kind: "merge-ci", failed: false, reason: "" }, ""],
    [{ kind: "merge-ci", failed: true, reason: "" }, "CI failed"],
    [{ kind: "qa-failed", rung: "dev", reason: "" }, ""],
    [{ kind: "started", reason: "" }, ""],
  ];
  const shown: Work = { ...work, issues: stages.map(([stage], at) => ({ ...issue(at + 1, "Step", stage), changed_at: null })), closed: [], requests: [] };
  const [, head = "", , ...lines] = rows(shown, 120);
  expect(lines.map((row) => row.slice(head.indexOf("PR")))).toEqual(stages.map(([, cell]) => cell));
  // An older PR is open while the newest one closed with no merge.
  const older: Work = { ...shown, issues: [{ ...issue(1, "Step", { kind: "started", reason: "PR 12 closed with no merge" }), older_open: true, changed_at: null }] };
  expect(rows(older, 120)[3]).toEndWith("  open");
});

test("the header counts the Issues of each phase with its symbol in its color, closed Issues too, and leaves out the last counts that do not fit", () => {
  const phases: Phase[] = ["duplicate", "cancelled", "completed", "started", "planned", "backlog", "triage"];
  const counted: Work = { ...work, issues: phases.slice(3).map((phase, at) => ({ ...issue(at + 1, "Step", ready), phase })), closed: phases.slice(0, 3).map((phase, at) => ({ ...closedIssue(at + 11, "Step"), phase })) };
  const header = (width: number) => headerLines(counted, { kind: "waiting" }, "/home", { at: now, now }, { width, height: 24 })[1];
  const line = header(120);
  if (line === undefined) throw new Error("The header has no counts.");
  expect(text(line).trimEnd()).toBe(" 7 Issues  ◇ 1 Triage  ○ 1 Backlog  ◔ 1 Planned  ◑ 1 Started  ✓ 1 Completed  ⊘ 1 Cancelled  = 1 Duplicate");
  expect(line.parts.flatMap((part) => (/^[◇○◔◑✓⊘=]$/.test(part.text) ? [`${part.text} ${part.color}`] : []))).toEqual(["◇ purple", "○ muted", "◔ accent", "◑ orange", "✓ good", "⊘ muted", "= muted"]);
  expect(text(header(60) ?? line).trimEnd()).toBe(" 7 Issues  ◇ 1 Triage  ○ 1 Backlog  ◔ 1 Planned");
});
