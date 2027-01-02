import { expect, test } from "bun:test";
import type { Line } from "../../src/board/lines.ts";
import { emptyFollowUpLive, type FollowUpLive } from "../../src/board/form/follow-up.ts";
import { issueSections, keyLines, type Section, textsLines } from "../../src/board/pane/panes.ts";
import type { Stop } from "../../src/board/form/fields.ts";
import type { FollowUp } from "../../src/core/sync/follow-up.ts";
import type { StoredIssue } from "../../src/core/sync/values.ts";
import type { Write } from "../../src/core/sync/write.ts";
import type { IssueDetail } from "../../src/core/work.ts";

const now = 1_000_000_000;
const text = (lines: Line[]) => lines.map((line) => line.parts.map((part) => part.text).join("").trimEnd());
/** The text of each row of the sections of the detail pane, with no Markdown section. */
const paneRows = (sections: Section[]) => text(sections.flatMap((section) => (section.kind === "markdown" ? [] : section.lines)));

const stored: StoredIssue = {
  id: 1,
  repo_id: 1,
  tracker: "github",
  source: "acme/data",
  source_id: "i1",
  key: "#1",
  values: {
    title: "Add invoice export",
    body: "",
    state: "open",
    status: [{ project: null, option: { id: "s1", name: "In review" } }],
    phase: "started",
    labels: [],
    projects: [],
    blockers: [],
    parent: null,
    assignees: [],
    milestone: null,
    priority: null,
    due_date: null,
    estimate: null,
  },
};
const detail: IssueDetail = {
  close_issue: "ask",
  repo: "data",
  url: "https://github.com/acme/data/issues/1",
  stage: { kind: "ready", reason: "no agent yet" },
  older_open: false,
  merge: null,
  agent_id: null,
  pullRequests: [],
  blockers: [],
  newest: null,
  signals: [],
  started_at: null,
  done_at: null,
  ended: undefined,
};
/** The sections of the pane of #1, `width` cells wide, with the changes of its values and of its detail. */
const pane = (width: number, values: Partial<StoredIssue["values"]> = {}, more: Partial<IssueDetail> = {}, followUps: FollowUp[] = [], selected: Stop = "title", followUp: FollowUpLive = emptyFollowUpLive) =>
  issueSections(
    { stored: { ...stored, values: { ...stored.values, ...values } }, detail: { ...detail, ...more }, agent: undefined, followUps, writes: [], drafts: [] },
    { selected, open: undefined, unfolded: false, followUp },
    now,
    { width, height: 40 },
  );

const pull = (number: number, state: "open" | "merged") => ({ number, url: `https://github.com/acme/data/pull/${number}`, state });

const done: IssueDetail = {
  ...detail,
  agent_id: 7,
  done_at: now,
  stage: { kind: "no-qa-rungs", reason: "merged, and the Repo has no QA rungs" },
  ended: { reason: "done", ended_at: now },
  newest: { number: 52, head_sha: "aaaaaaa111", merge_sha: "ccccccc333", base_branch: "main", ci: [], merge_runs: [], rungs: [], threads: 0, qa_at: null },
};

test.each([84, 120])("after the agent ends, Close the Issue is a separate stop after Lifecycle and before follow-ups at %i columns", (width) => {
  const follow: FollowUp = { id: 2, action: "create", title: "Retry", body: "The export does not retry.", result: { kind: "open", failure: null } };
  const sections = pane(width, {}, done, [follow], "lifecycle:1");
  const stops = sections.flatMap((section) => section.kind === "fields" ? section.fields : []);
  expect(stops.slice(-4)).toEqual(["lifecycle", "lifecycle:1", "follow-up:2", "body"]);
  const selected = sections.flatMap((section) => section.kind === "markdown" ? [] : section.lines.filter((row) => row.band));
  expect(text(selected)[0]).toStartWith("› ! Needs you: close the Issue. Done now.");
  expect(text(selected).at(-1)).toBe("       enter Close the Issue");
  expect(selected.at(-1)?.parts.find((part) => part.chip)?.button).toEqual({ key: "return", item: "lifecycle:1" });
  expect(paneRows(pane(width, {}, done))).toContain("       Close the Issue");
});

test("a pending close replaces the action and a settled automatic close leaves no promise to close again, for both Trackers", () => {
  const pending = { id: 1, source_id: "edit:1", made_at: now, sent_at: null, issue_id: 1, repo_id: 1, kind: "set", outcome: null, settled_at: null, reason: null } as const;
  const writes = [
    { ...pending, tracker: "github", source: "acme/data", field: "state", base: "open", value: "closed" },
    { ...pending, tracker: "linear", source: "DATA", field: "status", base: stored.values.status, value: { project: null, name: null } },
  ] satisfies Write[];
  for (const write of writes) {
    const issue = { ...stored, tracker: write.tracker, source: write.source };
    const render = (detail: IssueDetail, change: Write) => {
      const sections = issueSections({ stored: issue, detail, agent: undefined, writes: [change], drafts: [], followUps: [] }, { selected: "title", open: undefined, unfolded: false }, now, { width: 120, height: 40 });
      return paneRows(sections).join("\n");
    };
    const shown = render(done, write);
    expect(shown).toContain("Lander closes the Issue.  ◌ pending");
    expect(shown).not.toContain("Close the Issue");
    const auto = { ...done, close_issue: "auto" } as const;
    const settled = { ...write, outcome: "done", settled_at: now } as const;
    expect(render(auto, settled)).toContain("Lander closes the Issue.");
    expect(render(auto, { ...settled, source_id: `closed:${issue.tracker}:i1` })).not.toMatch(/Lander closes the Issue|Close the Issue/);
  }
});

test.each([84, 120])("the detail pane of an Issue shows its key with its PRs, its title, its fields, its Lifecycle, and its body, in %i columns", (width) => {
  const column = (left: string, right: string) => `${left.padEnd(width / 2)}${right}`;
  const sections = pane(width, { body: "Write it." }, { pullRequests: [pull(52, "open"), pull(50, "merged")], signals: [{ step: "pr", observed_at: now - 5 * 60_000, fact: "PR 52 opened", url: "" }] });
  expect(paneRows(sections)).toEqual([
    "  #1 · data · GitHub · PR 52 open · PR 50 merged",
    "",
    "› Add invoice export",
    `  ${"━".repeat(width - 3)}`,
    "",
    column("  Status     In review", "  Phase      ◑ Started"),
    column("  Projects   none", "  Labels     none"),
    column("  Blockers   none", "  Assignees  none"),
    column("", "  Milestone  none"),
    "",
    `  ▸ Lifecycle${"2 of 10 steps · 1 signal".padStart(width - 14)}`,
    "  · Agent › · PR › · CI › · Review › · Merged › · QA › · Done",
    `  ◔ Ready. Nothing blocks it.${"⇧enter start an agent".padStart(width - 30)}`,
    "",
    "  Description",
  ]);
  const hyperlinks = sections.flatMap((section) => (section.kind === "markdown" ? [] : section.lines)).flatMap(({ parts }) => parts.filter(({ href }) => href !== undefined));
  expect(hyperlinks.map((part) => [part.text, part.href])).toEqual([
    ["#1", "https://github.com/acme/data/issues/1"],
    ["PR 52", "https://github.com/acme/data/pull/52"],
    ["PR 50", "https://github.com/acme/data/pull/50"],
  ]);
});

test("the line of the key wraps between two PRs, and never inside the hyperlink of one", () => {
  const pullRequests = [pull(103, "open"), pull(102, "merged"), pull(101, "merged")];
  expect(paneRows(pane(40, {}, { pullRequests })).slice(0, 3)).toEqual(["  #1 · data · GitHub · PR 103 open ·", "  PR 102 merged · PR 101 merged", ""]);
});

test("the help wraps a long action under its column", () => {
  expect(text(keyLines([{ label: "⇧enter", does: "start an agent for the selected Issue or Project, or the review of the PR of the review queue" }], 60))).toEqual([
    " Keys",
    "   ⇧enter  start an agent for the selected Issue or Project,",
    "           or the review of the PR of the review queue",
  ]);
});

test("the detail pane gives the body of an Issue as Markdown with its headings in the color of the text, with each control character but a newline and a tab as a space, and an empty body as none", () => {
  const sections = pane(60, { body: "## Plan\r\n- one \x1b[31mred\x07\n\tcode" });
  expect(sections.at(-1)).toEqual({ kind: "markdown", text: "## Plan\n- one  [31mred \n\tcode", heading: "text" });
  const empty = pane(60);
  expect(empty.some((section) => section.kind === "markdown")).toBe(false);
  expect(paneRows(empty).slice(-2)).toEqual(["  Description", "  none"]);
});

test("the texts pane of an agent shows the closing report of a done end with its age, and an end at the upgrade shows none", () => {
  const report = "Done\nLanded: PR 12 merged, and QA passed on prod.";
  const end = { reason: "done", report, ended_at: now - 2 * 60_000, cleaned_at: now } as const;
  expect(text(textsLines(7, end, [], now, 60)).slice(2, 6)).toEqual([" Closing report", "  2m", "  Done", "  Landed: PR 12 merged, and QA passed on prod."]);
  const upgrade = { reason: "upgrade", report: null, ended_at: now, cleaned_at: null } as const;
  expect(text(textsLines(7, upgrade, [], now, 60))).not.toContain(" Closing report");
});

test("the detail pane of an Issue shows its follow-ups between its Lifecycle and its description, with the keys on the buttons of the selected one, the reason of a failed create, and one line with its result for a used one", () => {
  const open = (id: number, failure: string | null): FollowUp => ({ id, action: "create", title: "Name the export limit", body: "The guide does not name the limit of an export.", result: { kind: "open", failure } });
  const used = (id: number, result: FollowUp["result"]): FollowUp => ({ id, action: "create", title: "Retry", body: "The export does not retry after a timeout of the network, and it shows no reason.", result });
  const followUps = [open(1, "HTTP 403: no access"), open(2, null), used(3, { kind: "created", key: "#57", url: "https://github.com/acme/data/issues/57", startAgent: false, hasAgent: false }), used(4, { kind: "pending" }), used(5, { kind: "dismissed" })];
  const sections = pane(84, {}, {}, followUps, "follow-up:1");
  const rows = paneRows(sections);
  const proposed = '    → Proposed: create an Issue, "Name the export limit"';
  expect(rows.slice(rows.indexOf("  Follow-up") - 2, rows.indexOf("  Description"))).toEqual([
    `  ◔ Ready. Nothing blocks it.${"⇧enter start an agent".padStart(54)}`,
    "",
    "  Follow-up",
    "› · The guide does not name the limit of an export.",
    "    ✕ failed  HTTP 403: no access",
    proposed,
    "       enter Create the Issue    a Other actions",
    "",
    "  · The guide does not name the limit of an export.",
    proposed,
    "       Create the Issue    Other actions",
    "",
    "  · The export does not retry after a timeout of the network, and it shows …  → #57",
    "",
    "  · The export does not retry after a timeout of the network, and it sh…  ◌ pending",
    "",
    "  · The export does not retry after a timeout of the network, and it sh…  dismissed",
    "",
  ]);
  expect(paneRows(pane(84))).not.toContain("  Follow-up");
});

test("a follow-up in 84 columns shows its proposed start, progress, and failure under the link until an agent starts", () => {
  const show = (result: FollowUp["result"], live?: FollowUpLive) => {
    const followUp: FollowUp = { id: 1, action: "start", title: "Retry", body: "The export stops.", result };
    const rows = paneRows(pane(84, {}, {}, [followUp], "follow-up:1", live));
    return rows.slice(rows.indexOf("  Follow-up") + 1, rows.indexOf("  Description") - 1);
  };
  expect(show({ kind: "open", failure: null })).toEqual(["› · The export stops.", '    → Proposed: start an agent on a new Issue, "Retry"', "       enter Start an agent    a Other actions"]);
  const pending = { kind: "pending" } as const;
  expect(show(pending, { ...emptyFollowUpLive, waiting: new Set([1]) })).toEqual(["› · The export stops.  ◌ pending, agent starts"]);
  expect(show(pending)).toEqual(["› · The export stops.  ◌ pending"]);
  const created = { kind: "created", key: "#57", url: "https://github.com/acme/data/issues/57", startAgent: true, hasAgent: false } as const;
  const link = "› · The export stops.  → #57";
  expect(show(created, { ...emptyFollowUpLive, starting: new Set([1]) })).toEqual([`${link}  ◌ starting`]);
  expect(show(created)).toEqual([`${link}  no agent`]);
  const failed = { ...emptyFollowUpLive, failures: new Map([[1, "The agent did not start. Rex does not run. Repair: rex server start and try again."]]) };
  expect(show(created, failed)).toEqual([link, "    ✕ failed  The agent did not start. Rex does not run. Repair: rex server start", "    and try again."]);
  expect(show({ ...created, hasAgent: true }, failed)).toEqual([link]);
});
