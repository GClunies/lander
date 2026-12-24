import { expect, test } from "bun:test";
import { type AgentInputs, agentStatesOf, type AgentNow, headerLines, itemText, type Line } from "../../src/board/lines.ts";
import { columnsOf, itemLine, previewLines } from "../../src/board/list.ts";
import { issueLines, keyLines } from "../../src/board/panes.ts";
import { type Item, itemsOf } from "../../src/board/tree.ts";
import type { AgentRow } from "../../src/core/agent.ts";
import type { AbsolutePath } from "../../src/core/config/user-file.ts";
import type { Climb, Stage } from "../../src/core/stage.ts";
import type { IssueWork, Work } from "../../src/core/work.ts";
import type { AgentState, Contact } from "../../src/telemetry/agent.ts";
import type { TelemetryState } from "../../src/telemetry/process/background.ts";

const now = 1_000_000_000;
const text = (lines: Line[]) => lines.map((line) => line.parts.map((part) => part.text).join("").trimEnd());

function issue(id: number, title: string, stage: Stage): IssueWork {
  return { id, repo_id: 1, project_id: null, key: `#${id}`, title, body: "", url: `https://github.com/acme/data/issues/${id}`, stage, older_open: false, changed_at: now, agent_id: null, write_pending: false };
}

/** An agent that took its first prompt, so its harness gave its session. */
function agent(id: number): AgentRow {
  return { id, repo: "data", harness: "claude", session: `session-${id}`, block: `block-${id}`, folder: `/tmp/agent-${id}` as AbsolutePath, label: "", tab_name: null };
}

const ready: Stage = { kind: "ready", reason: "no agent yet" };
const blocked = (...blockers: [string, ...string[]]): Stage => ({ kind: "blocked", blockers, reason: `blocked by ${blockers.join(", ")}` });
const noPr: Stage = { kind: "started", reason: "the agent has opened no PR" };
const idle: Contact = { kind: "idle" };

/**
 * The state of the agent of each line, as the board decides it, with telemetry that can resume a lost agent, and a config with no Repo,
 * so the merge gate of each agent is the gate `merge` of each Repo.
 */
function statesOf(lines: Item[], shown: Work, contacts: ReadonlyMap<number, Contact>, merge: "ask" | "auto" = "ask"): ReadonlyMap<string, AgentState> {
  const config: AgentInputs["config"] = { repos: [], gates: { each: { merge, promote_prod: "ask", start_project: "ask", post_review: "ask" }, tables: new Map() } };
  return agentStatesOf(lines, { contacts, agents: shown.agents, undelivered: shown.undelivered, resume: { autoResume: true, rexFound: true, resumed: [] }, config });
}

/** The text of each line of the list at the width, with the state of the agent of each line. */
function listText(lines: Item[], states: ReadonlyMap<string, AgentState>, size: number): string[] {
  const columns = columnsOf(lines, states, new Map(), size);
  return text(lines.map((item) => itemLine(item, states, new Map(), columns, now, size, false)));
}

const work: Work = {
  repos: [{ id: 1, name: "data" }],
  projects: [],
  issues: [
    issue(1, "Add invoice export", ready),
    issue(2, "Backfill invoice totals", blocked("#1")),
    issue(3, "Round each line to cents", { kind: "no-qa-rungs", reason: "merged, and the Repo has no QA rungs" }),
    issue(4, "Show the currency", blocked("#1000", "#1001", "#1002")),
  ],
  requests: [],
  agents: [],
  creates: [],
  undelivered: new Set(),
};
const items = itemsOf(work, { closed: new Set(), filter: "", done: true });
const rows = (size: number) => listText(items, new Map(), size);

test("a row with no agent reads ready, or blocked with its first open blocker and the count of the others, with no reason column, and the preview and the status text keep each reason", () => {
  expect(rows(120)).toEqual([
    "   data  4 Issues  ────────────────────────────────────────────────────────────────────────────────────────────────────",
    "     No Project  ━━━━━━━━━━  1/4 done",
    "       #1  Add invoice export                                                                   ○ ready             now",
    "       #2  Backfill invoice totals                                                              ○ blocked #1        now",
    "       #3  Round each line to cents                                                             ✓ no QA rungs       now",
    "       #4  Show the currency                                                                    ○ blocked #1000 +2  now",
  ]);
  const [, , first, , third, fourth] = items;
  if (first === undefined || third === undefined || fourth === undefined) throw new Error("The list has no Issue lines.");
  expect(text(previewLines(first, work, new Map(), 100))[1]).toBe("   data · No Project · ○ ready · no agent yet");
  expect(text(previewLines(third, work, new Map(), 100))[1]).toBe("   data · No Project · ✓ no QA rungs · merged, and the Repo has no QA rungs");
  expect(text(previewLines(fourth, work, new Map(), 100))[1]).toBe("   data · No Project · ○ blocked · blocked by #1000, #1001, #1002");
  expect(itemText(first, undefined)).toBe("    #1 Add invoice export · ready · no agent yet");
  expect(itemText(fourth, undefined)).toBe("    #4 Show the currency · blocked · blocked by #1000, #1001, #1002");
});

test("a row whose newest write is pending shows the mark in a column of its own after the title, and the status text names it", () => {
  const writing: Work = {
    ...work,
    issues: [
      { ...issue(1, "Add invoice export", ready), write_pending: true },
      issue(2, "Backfill invoice totals", ready),
    ],
  };
  const lines = itemsOf(writing, { closed: new Set(), filter: "", done: true });
  const columns = columnsOf(lines, new Map(), new Map(), 80);
  expect(text(lines.map((item) => itemLine(item, new Map(), new Map(), columns, now, 80, false))).slice(2)).toEqual([
    "       #1  Add invoice export                     ◌ write pending  ○ ready  now",
    "       #2  Backfill invoice totals                                 ○ ready  now",
  ]);
  expect(lines.slice(2).map((item) => itemText(item, undefined))).toEqual([
    "    #1 Add invoice export · ready · no agent yet · write pending",
    "    #2 Backfill invoice totals · ready · no agent yet",
  ]);
  // The tag of a draft stays in the title column, also when the title has less room than the tag, so each column keeps its place.
  const tags = new Map([["issue:2", "warn" as const]]);
  for (const size of [40, 44, 46, 50, 80]) {
    const [pending = "", drafted = ""] = text(lines.map((item) => itemLine(item, new Map(), tags, columnsOf(lines, new Map(), tags, size), now, size, false))).slice(2);
    expect(drafted.indexOf("○ ready  now")).toBe(pending.indexOf("○ ready  now"));
  }
  const [, wide = ""] = text(lines.map((item) => itemLine(item, new Map(), tags, columnsOf(lines, new Map(), tags, 80), now, 80, false))).slice(2);
  expect(wide).toBe("       #2  Backfill invoice totals  draft                          ○ ready  now");
});

test("the list hides each Issue and request in a final stage until d, and the Repo and the Project count both final stages as done", () => {
  const finished: Work = {
    ...work,
    projects: [{ id: 3, title: "Billing", url: "https://github.com/orgs/acme/projects/3" }],
    issues: [
      { ...issue(1, "Add invoice export", { kind: "landed", reason: "QA passed on prod" }), project_id: 3 },
      { ...issue(2, "Backfill invoice totals", { kind: "no-qa-rungs", reason: "merged, and the Repo has no QA rungs" }), project_id: 3 },
      { ...issue(3, "Show the currency", noPr), project_id: 3 },
    ],
    requests: [{ id: 9, repo_id: 1, request: "Bump the lockfile", stage: { kind: "no-qa-rungs", reason: "merged, and the Repo has no QA rungs" }, older_open: false, changed_at: now, agent_id: 1 }],
  };
  const shown = (done: boolean) => itemsOf(finished, { closed: new Set(), filter: "", done }).map((item) => itemText(item, undefined));
  expect(shown(false)).toEqual(["data · 3 Issues", "  Billing · 2/3 done", "    #3 Show the currency · started · the agent has opened no PR"]);
  expect(shown(true)).toEqual([
    "data · 3 Issues",
    "  Billing · 2/3 done",
    "    #1 Add invoice export · landed · QA passed on prod",
    "    #2 Backfill invoice totals · no QA rungs · merged, and the Repo has no QA rungs",
    "    #3 Show the currency · started · the agent has opened no PR",
    "  No Project · 0/0 done",
    "    Bump the lockfile · no QA rungs · merged, and the Repo has no QA rungs",
  ]);
});

/** Agents 7 and 8 run: agent 7 is idle with each fact, and the turn of agent 8 runs. */
const busy: Work = {
  ...work,
  issues: [
    { ...issue(5, "Start the export agent", noPr), agent_id: 7 },
    { ...issue(6, "Retry the failed batch", { kind: "ci", failed: true, reason: "check `test` failed, check `lint` failed, check `build` failed, check `e2e` waits" }), agent_id: 8 },
    issue(1, "Add invoice export", ready),
    issue(2, "Backfill invoice totals", blocked("#1")),
  ],
  agents: [agent(7), agent(8)],
};
const busyContacts = new Map<number, Contact>([
  [7, idle],
  [8, { kind: "working" }],
]);

test("the row of an Issue with an agent and no PR reads started with the state of its agent, and names no PR", () => {
  const lines = itemsOf(busy, { closed: new Set(), filter: "", done: true });
  expect(listText(lines, statesOf(lines, busy, busyContacts), 100).slice(2)).toEqual([
    "       #1  Add invoice export                                        ○ ready                    now",
    "       #2  Backfill invoice totals                                   ○ blocked #1               now",
    "       #5  Start the export agent                                    ◐ started     ■ needs you  now",
    "       #6  Retry the failed batch                                    ◑ CI failed   ● working    now",
  ]);
});

test("no row shows a reason or the word idle at any width, and the preview and the detail pane keep the whole reason", () => {
  const lines = itemsOf(busy, { closed: new Set(), filter: "", done: true });
  const states = statesOf(lines, busy, busyContacts);
  const whole = (shown: Line[]) => text(shown).map((row) => row.trim()).join(" ");
  for (const size of [60, 100, 160]) {
    for (const row of listText(lines, states, size)) {
      expect(row).not.toContain("idle");
      for (const { stage } of busy.issues) expect(row).not.toContain(stage.reason);
    }
    for (const item of lines.slice(2)) {
      if (item.kind !== "issue") throw new Error("The list has a line that is no Issue.");
      expect(whole(previewLines(item, busy, states, size))).toContain(item.issue.stage.reason);
      expect(whole(issueLines(item.issue, busy, { pullRequests: [], signals: [], status: [], approach: null }, [], [], states.get(item.id), now, size))).toContain(item.issue.stage.reason);
    }
  }
});

test("each line of an idle Project agent with each fact gets the state of its own stage, and a line whose blocker clears needs the user too", () => {
  const issues = [
    { ...issue(11, "Export", noPr), project_id: 3, agent_id: 7 },
    { ...issue(12, "Totals", blocked("#10")), project_id: 3, agent_id: 7 },
    { ...issue(13, "Currency", { kind: "ci", failed: false, reason: "waiting for CI: check test is running" }), project_id: 3, agent_id: 7 },
  ];
  const project: Work = { ...work, projects: [{ id: 3, title: "Billing", url: "https://github.com/orgs/acme/projects/3" }], issues, agents: [agent(7)] };
  const shown = (now: Work) => {
    const lines = itemsOf(now, { closed: new Set(), filter: "", done: true });
    return listText(lines, statesOf(lines, now, new Map([[7, idle]])), 80).slice(2);
  };
  expect(shown(project)).toEqual([
    "       #11  Export                              ◐ started      ■ needs you  now",
    "       #12  Totals                              ○ blocked #10  ● working    now",
    "       #13  Currency                            ◑ CI           ● working    now",
  ]);
  const cleared: Work = { ...project, issues: issues.map((shownIssue) => (shownIssue.id === 12 ? { ...shownIssue, stage: noPr } : shownIssue)) };
  expect(shown(cleared)).toEqual([
    "       #11  Export                                  ◐ started  ■ needs you  now",
    "       #12  Totals                                  ◐ started  ■ needs you  now",
    "       #13  Currency                                ◑ CI       ● working    now",
  ]);
});

test("a started Issue whose newest PR closed with no merge works while an older PR of it is open, and needs the user when none is", () => {
  const closed = { ...issue(14, "Export", { kind: "started", reason: "PR 12 closed with no merge" }), agent_id: 7 };
  const cell = (older_open: boolean) => {
    const now: Work = { ...work, issues: [{ ...closed, older_open }], agents: [agent(7)] };
    const lines = itemsOf(now, { closed: new Set(), filter: "", done: true });
    return listText(lines, statesOf(lines, now, new Map([[7, idle]])), 80)[2];
  };
  expect(cell(true)).toEndWith("◐ started  ● working  now");
  expect(cell(false)).toEndWith("◐ started  ■ needs you  now");
});

test("an idle agent with each fact on a mergeable Issue needs the user under the merge gate ask of its Repo, and works under auto", () => {
  const now: Work = { ...work, issues: [{ ...issue(14, "Export", { kind: "mergeable", pull_request_id: 1, reason: "approved by alice" }), agent_id: 7 }], agents: [agent(7)] };
  const lines = itemsOf(now, { closed: new Set(), filter: "", done: true });
  const cell = (merge: "ask" | "auto") => listText(lines, statesOf(lines, now, new Map([[7, idle]]), merge), 80)[2];
  expect(cell("ask")).toEndWith("● mergeable  ■ needs you  now");
  expect(cell("auto")).toEndWith("● mergeable  ● working  now");
});

test("on a narrow board a row with a pending write and a blocked row keep the stage cell and the agent cell whole", () => {
  const narrow: Work = {
    ...work,
    issues: [
      { ...issue(14, "Export the invoices", noPr), agent_id: 7, write_pending: true },
      issue(169, "Backfill invoice totals", blocked("#1000", "#1001", "#1002")),
    ],
    agents: [agent(7)],
  };
  const lines = itemsOf(narrow, { closed: new Set(), filter: "", done: true });
  const at = (size: number) => listText(lines, statesOf(lines, narrow, new Map([[7, idle]])), size).slice(2);
  expect(at(80)).toEqual([
    "        #14  Export the…  ◌ write pending  ◐ started           ■ needs you  now",
    "       #169  Backfill i…                   ○ blocked #1000 +2               now",
  ]);
  // The title gives up its width first, then the mark of the write keeps its glyph, then the age leaves.
  expect(at(64)).toEqual(["        #14  Export t…  ◌  ◐ started           ■ needs you  now", "       #169  Backfill…     ○ blocked #1000 +2               now"]);
  expect(at(54)).toEqual(["        #14  Exp…  ◌  ◐ started           ■ needs you", "       #169  Bac…     ○ blocked #1000 +2"]);
  // Then a blocked row names only its first open blocker, and then none.
  expect(at(50)).toEqual(["        #14  Ex…  ◌  ◐ started        ■ needs you", "       #169  Ba…     ○ blocked #1000"]);
  expect(at(46)).toEqual(["        #14  Expo…  ◌  ◐ started  ■ needs you", "       #169  Back…     ○ blocked"]);
});

test("the lines of the review queue and of a Project review show the same agent cell as a row", () => {
  const pr = { id: 1, repo: "data", github_repo: "acme/data", number: 12, title: "Fix the totals", author: "mona", url: "https://github.com/acme/data/pull/12", opened_at: now, mine: false, of_agent: false, requested: true, reviewed_at: null, teams: [], paths: [], skipped_at: null };
  const review = { project: { id: 3, title: "Billing", url: "https://github.com/orgs/acme/projects/3" }, repo: "data", issues: [], agent: agent(6) };
  const lines: Item[] = [
    { kind: "review", id: "review", repo: "data", count: 2, pr, agent: agent(5) },
    { kind: "project-review", id: "project-review:6", repo: "data", review, agent: agent(6) },
  ];
  const reviewing: Work = { ...work, agents: [agent(5), agent(6)] };
  const shown = (contacts: Map<number, Contact>) => listText(lines, statesOf(lines, reviewing, contacts), 80);
  // An idle review agent waits for no outside fact, so it is stuck.
  expect(shown(new Map([[5, idle], [6, idle]]))).toEqual([
    "   ◇ Review queue 2  acme/data#12  Fix the totals  mona  ■ needs you",
    "   ◇ Project review  Billing  data · 0 Issues · 0 PRs  ■ needs you",
  ]);
  expect(shown(new Map<number, Contact>([[5, { kind: "working" }], [6, { kind: "needs_user", reason: "question" }]]))).toEqual([
    "   ◇ Review queue 2  acme/data#12  Fix the totals  mona  ● working",
    "   ◇ Project review  Billing  data · 0 Issues · 0 PRs  ? needs you",
  ]);
});

test("the header leaves out the last counts of the stages that do not fit in the width", () => {
  const telemetry = { kind: "runs", failing: [], rexFound: true, resumed: [] } as const;
  const read = { at: now, now };
  expect(text(headerLines(work, telemetry, "/home", read, { width: 60, height: 24 })).slice(0, 2)).toEqual([" ◆ Lander                        ● telemetry live  read now", " 4 Issues  ○ 2 blocked  ○ 1 ready  ✓ 1 no QA rungs"]);
  expect(text(headerLines(work, telemetry, "/home", read, { width: 30, height: 24 }))[1]).toBe(" 4 Issues  ○ 2 blocked");
});

test("the header counts the Issues of each stage in the order of the climb", () => {
  const climb: Climb = { pull_request_id: 1, commit: "abc123", rung: { id: 1, name: "prod" } };
  const stages: Stage[] = [
    { kind: "no-qa-rungs", reason: "merged, and the Repo has no QA rungs" },
    { kind: "landed", reason: "QA passed on prod" },
    { kind: "qa-passed", rung: "dev", next: climb, reason: "QA passed on dev, waiting for prod" },
    { kind: "qa-failed", rung: "dev", reason: "QA failed on dev, waiting for a fix PR" },
    { kind: "qa", rung: "dev", climb, reason: "live on dev, waiting for the QA report" },
    { kind: "merged", next: climb, reason: "waiting for dev" },
    { kind: "mergeable", pull_request_id: 1, reason: "approved by alice" },
    { kind: "in-review", reason: "waiting for an answer to alice" },
    { kind: "ci", failed: true, reason: "check `test` failed" },
    { kind: "ci", failed: false, reason: "waiting for CI: check `test` is running" },
    noPr,
    ready,
    blocked("#1"),
  ];
  const climbing: Work = { ...work, issues: stages.map((stage, at) => issue(at + 1, "Step", stage)) };
  expect(text(headerLines(climbing, { kind: "runs", failing: [], rexFound: true, resumed: [] }, "/home", { at: now, now }, { width: 240, height: 24 }))[1]).toBe(
    " 13 Issues  ○ 1 blocked  ○ 1 ready  ◐ 1 started  ◑ 1 CI  ◑ 1 CI failed  ◑ 1 in review  ● 1 mergeable  ◆ 1 merged  ◆ 1 QA  ✕ 1 QA failed  ◆ 1 QA passed  ✓ 1 landed  ✓ 1 no QA rungs",
  );
});

const failing = {
  kind: "runs",
  failing: [
    { tracker: "linear", source: "PD", read: "options", problem: "Authentication required, not authenticated.", kind: "signIn", since: now - 12 * 60_000 },
    { tracker: "github", source: "GClunies/lander", read: "review queue", problem: "GitHub answered 401.", kind: "signIn", since: now - 3 * 60 * 60_000 },
    { tracker: "github", source: "acme/web", read: "PRs", problem: "the request failed: TypeError: Unable to connect. Is the computer able to access the url?", kind: "unavailable", since: now - 50_000 },
  ],
  rexFound: true,
  resumed: [],
} as const;

test("each read that keeps failing gives a notice in the color bad, with its source, what it reads, since when, and its whole problem in the width, until it reads again", () => {
  const telemetry = failing;
  const header = headerLines(work, telemetry, "/home", { at: now, now }, { width: 80, height: 24 });
  expect(text(header).slice(2)).toEqual([
    " Telemetry cannot read the options of the Linear team PD since 12m ago:",
    " Authentication required, not authenticated.",
    " Telemetry cannot read the review queue of the GitHub repository",
    " GClunies/lander since 3h ago: GitHub answered 401.",
    " Telemetry cannot read the PRs of the GitHub repository acme/web since just",
    " now: the request failed: TypeError: Unable to connect. Is the computer able to",
    " access the url?",
    "",
  ]);
  expect(header.slice(2, 9).map((shown) => shown.parts[1]?.color)).toEqual(Array(7).fill("bad"));
  expect(text(headerLines(work, { kind: "runs", failing: [], rexFound: true, resumed: [] }, "/home", { at: now, now }, { width: 80, height: 24 })).slice(2)).toEqual([""]);
});

test("the notices of failing reads take at most a third of the rows, as whole notices, and a last line counts the notices left out", () => {
  const notices = (height: number) => text(headerLines(work, failing, "/home", { at: now, now }, { width: 80, height })).slice(2, -1);
  expect(notices(21)).toHaveLength(7);
  expect(notices(18)).toEqual([
    " Telemetry cannot read the options of the Linear team PD since 12m ago:",
    " Authentication required, not authenticated.",
    " Telemetry cannot read the review queue of the GitHub repository",
    " GClunies/lander since 3h ago: GitHub answered 401.",
    " and 1 more read keeps failing. Run lander doctor to see each one.",
  ]);
  expect(notices(12)).toEqual([
    " Telemetry cannot read the options of the Linear team PD since 12m ago:",
    " Authentication required, not authenticated.",
    " and 2 more reads keep failing. Run lander doctor to see each one.",
  ]);
  const header = headerLines(work, failing, "/home", { at: now, now }, { width: 80, height: 12 });
  expect(header[4]?.parts[1]?.color).toBe("bad");
});

test("a pane too short for one notice beside the summary line shows only the summary line", () => {
  const summary = (telemetry: TelemetryState, height: number) => text(headerLines(work, telemetry, "/home", { at: now, now }, { width: 80, height })).slice(2, -1);
  expect(summary(failing, 8)).toEqual([" 3 reads keep failing. Run lander doctor to see each one."]);
  expect(summary(failing, 1)).toEqual([" 3 reads keep failing. Run lander doctor to see each one."]);
  const one = { kind: "runs", failing: [failing.failing[2]], rexFound: true, resumed: [] } as const;
  expect(summary(one, 6)).toEqual([" 1 read keeps failing. Run lander doctor to see each one."]);
  expect(summary(one, 9)).toHaveLength(3);
});

const noRex = " Telemetry cannot find rex, so it cannot start or resume agents.";

test("while telemetry runs and found no rex, the header shows that notice in the color bad first, before the reads that keep failing, and a telemetry that found rex shows none", () => {
  const header = (telemetry: TelemetryState, width = 80) => headerLines(work, telemetry, "/home", { at: now, now }, { width, height: 24 });
  const alone = header({ kind: "runs", failing: [], rexFound: false, resumed: [] });
  expect(text(alone).slice(2)).toEqual([noRex, ""]);
  expect(alone[2]?.parts[1]?.color).toBe("bad");
  expect(text(header({ kind: "runs", failing: [], rexFound: false, resumed: [] }, 40)).slice(2)).toEqual([" Telemetry cannot find rex, so it", " cannot start or resume agents.", ""]);
  const both = header({ ...failing, rexFound: false });
  expect(text(both).slice(2, -1)).toEqual([noRex, ...text(header(failing)).slice(2, -1)]);
  expect(both.slice(2, -1).map((shown) => shown.parts[1]?.color)).toEqual(Array(8).fill("bad"));
  expect(text(header({ kind: "runs", failing: [], rexFound: true, resumed: [] })).slice(2)).toEqual([""]);
});

test("the notice of rex takes its lines of the third of the rows first, and the reads that keep failing take the rest, with at least one line", () => {
  const notices = (height: number) => text(headerLines(work, { ...failing, rexFound: false }, "/home", { at: now, now }, { width: 80, height })).slice(2, -1);
  expect(notices(21)).toEqual([
    noRex,
    " Telemetry cannot read the options of the Linear team PD since 12m ago:",
    " Authentication required, not authenticated.",
    " Telemetry cannot read the review queue of the GitHub repository",
    " GClunies/lander since 3h ago: GitHub answered 401.",
    " and 1 more read keeps failing. Run lander doctor to see each one.",
  ]);
  expect(notices(6)).toEqual([noRex, " 3 reads keep failing. Run lander doctor to see each one."]);
  expect(notices(1)).toEqual([noRex, " 3 reads keep failing. Run lander doctor to see each one."]);
});

test("failed CI reads CI failed in its row, apart from CI that waits, and the header counts the two apart", () => {
  const ci: Work = {
    ...work,
    issues: [issue(1, "Add invoice export", { kind: "ci", failed: false, reason: "waiting for check `test`" }), issue(2, "Backfill invoice totals", { kind: "ci", failed: true, reason: "check `test` failed" })],
  };
  const lines = itemsOf(ci, { closed: new Set(), filter: "", done: true });
  const columns = columnsOf(lines, new Map(), new Map(), 100);
  const shown = lines.map((item) => itemLine(item, new Map(), new Map(), columns, now, 100, false));
  expect(text(shown).slice(2)).toEqual([
    "       #1  Add invoice export                                                      ◑ CI         now",
    "       #2  Backfill invoice totals                                                 ◑ CI failed  now",
  ]);
  expect(shown[3]?.parts.filter((part) => part.text.includes("◑") || part.text.includes("CI")).map((part) => part.color)).toEqual(["bad", "bad"]);
  expect(text(headerLines(ci, { kind: "runs", failing: [], rexFound: true, resumed: [] }, "/home", { at: now, now }, { width: 100, height: 24 }))[1]).toBe(" 2 Issues  ◑ 1 CI  ◑ 1 CI failed");
});

const needsYou = new Map([["issue:1", { kind: "needs_you", reason: "permission" } as const]]);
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

test("the preview shows the state of the agent with its reason in words before the reason of the stage, and wraps a long reason onto the next lines with each mark whole", () => {
  const [, , selected] = itemsOf(long, { closed: new Set(), filter: "", done: true });
  if (selected === undefined) throw new Error("The list has no Issue line.");
  expect(text(previewLines(selected, long, needsYou, 80))).toEqual([
    "   #1  Add invoice export",
    "   data · Move every invoice of the old billing system to the new ledger ·",
    "   ◑ CI failed · ! needs you · permission · check `test` failed, check `lint`",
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
  const detail = text(issueLines(first, long, { pullRequests: [], signals: [], status, approach: null }, [], [], needsYou.get("issue:1"), now, 60));
  expect(detail.slice(4, 10)).toEqual([
    " stage    ◑ CI failed",
    " reason   check `test` failed, check `lint` failed, check",
    "          `build` failed, check `e2e` waits",
    " status   Billing: In progress",
    "          Roadmap: no status",
    " agent    ! needs you · permission",
  ]);
  const linear = text(issueLines(first, long, { pullRequests: [], signals: [], status: [{ project: null, option: { id: "s1", name: "In Review" } }], approach: null }, [], [], undefined, now, 60));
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
  const running: Work = { ...long, agents: [{ id: 7, repo: "data", harness: "claude", session: null, block: "block-7", folder: "/tmp/agent-7" as AbsolutePath, label: "#1 Add invoice export", tab_name: null }] };
  const empty = { pullRequests: [], signals: [], status: [] };
  const approach = { posted_at: now - 5 * 60_000, body: "Retry only the failed batch,\nbecause a retry of the whole export sends each invoice two times." };
  const block = (pane: Work, given: typeof approach | null, size: number) => {
    const lines = text(issueLines(first, pane, { ...empty, approach: given }, [], [], needsYou.get("issue:1"), now, size));
    return lines.includes(" Approach") ? lines.slice(lines.indexOf(" Approach"), lines.indexOf(" Signals")) : [];
  };
  expect(block(running, approach, 60)).toEqual([" Approach", "  5m  t answer in the tab of the agent", "  Retry only the failed batch,", "  because a retry of the whole export sends each invoice", "  two times.", ""]);
  expect(block(running, null, 60)).toEqual([" Approach", "  no account of the approach yet", "  t answer in the tab of the agent", ""]);
  // A narrow pane wraps the key with its action whole onto its own line.
  expect(block(running, approach, 38).slice(0, 3)).toEqual([" Approach", "  5m", "  t answer in the tab of the agent"]);
  // The agent of a landed Issue no longer runs: its approach stays, with no key, and with no approach the pane shows no block.
  expect(block(long, approach, 60)).toEqual([" Approach", "  5m", "  Retry only the failed batch,", "  because a retry of the whole export sends each invoice", "  two times.", ""]);
  expect(block(long, null, 60)).toEqual([]);
  expect(text(issueLines(noAgent, work, { ...empty, approach: null }, [], [], undefined, now, 60))).not.toContain(" Approach");
});

test("a long Project title is cut so that the bar and the count fit, and a narrow board narrows the title and keeps the agent cell", () => {
  const lines = itemsOf(long, { closed: new Set(), filter: "", done: true });
  const at = (size: number) => text(lines.map((item) => itemLine(item, needsYou, new Map(), columnsOf(lines, needsYou, new Map(), size), now, size, false)));
  expect(at(80)[1]).toBe("     Move every invoice of the old billing system to th…  ━━━━━━━━━━  0/1 done");
  expect(at(60)).toEqual([
    "   data  1 Issue  ─────────────────────────────────────────",
    "     Move every invoice of the old …  ━━━━━━━━━━  0/1 done",
    "       #1  Add invoice expo…  ◑ CI failed  ! needs you  now",
  ]);
});

test("the status text of a line names the whole reason, the state of its agent with its reason in words, and the ID of its tab, or no status yet", () => {
  const [, , selected] = itemsOf(long, { closed: new Set(), filter: "", done: true });
  if (selected === undefined) throw new Error("The list has no Issue line.");
  const line = (now: AgentNow) => itemText(selected, now);
  expect(line({ tab: "block-7", state: needsYou.get("issue:1") })).toEndWith(" · agent ! needs you · permission · tab block-7");
  expect(line({ tab: "block-7", state: undefined })).toEndWith(" · agent no status yet · tab block-7");
  const stuck: Work = { ...work, issues: [{ ...issue(14, "Export", noPr), agent_id: 7 }], agents: [agent(7)] };
  const [, , export14] = itemsOf(stuck, { closed: new Set(), filter: "", done: true });
  if (export14 === undefined) throw new Error("The list has no Issue line.");
  const state = statesOf([export14], stuck, new Map([[7, idle]])).get(export14.id);
  expect(itemText(export14, { tab: "block-7", state })).toBe("    #14 Export · started · the agent has opened no PR · agent ■ needs you · stuck · tab block-7");
});
