import { expect, test } from "bun:test";
import { agentInputsOf, agentStatesOf, type AgentNow, headerLines, itemText, type Line } from "../../src/board/lines.ts";
import { columnsOf, itemLine, previewLines } from "../../src/board/list.ts";
import { type Item, itemsOf } from "../../src/board/tree.ts";
import type { AgentRow } from "../../src/core/agent.ts";
import type { AbsolutePath } from "../../src/core/config/user-file.ts";
import type { Climb, Stage } from "../../src/core/stage.ts";
import type { IssueWork, Work } from "../../src/core/work.ts";
import type { AgentState, Contact } from "../../src/telemetry/agent.ts";

const now = 1_000_000_000;
const text = (lines: Line[]) => lines.map((line) => line.parts.map((part) => part.text).join("").trimEnd());

function issue(id: number, title: string, stage: Stage): IssueWork {
  return { id, repo_id: 1, project_id: null, key: `#${id}`, title, url: `https://github.com/acme/data/issues/${id}`, stage, older_open: false, merge: null, changed_at: now, agent_id: null, write_pending: false, status: null };
}

/** An agent that took its first prompt, so its harness gave its session. */
function agent(id: number): AgentRow {
  return { id, repo: "data", harness: "claude", session: `session-${id}`, block: `block-${id}`, folder: `/tmp/agent-${id}` as AbsolutePath, label: "", tab_name: null };
}

const ready: Stage = { kind: "ready", reason: "no agent yet" };
const blocked = (...blockers: [string, ...string[]]): Stage => ({ kind: "blocked", blockers, reason: `blocked by ${blockers.join(", ")}` });
const noPr: Stage = { kind: "started", reason: "the agent has opened no PR" };
const idle: Contact = { kind: "idle" };

/** The state of the agent of each line, as the board decides it, with telemetry that can resume a lost agent. */
function statesOf(lines: Item[], shown: Work, contacts: ReadonlyMap<number, Contact>): ReadonlyMap<string, AgentState> {
  const telemetry = { kind: "runs", failing: [], rexFound: true, resumed: [], release: null } as const;
  return agentStatesOf(lines, agentInputsOf(shown, contacts, { agent: { harness: "claude", auto_resume: true, branch_prefix: "lander/" } }, telemetry));
}

/** The text of each line of the list at the width, with the state of the agent of each line. */
function listText(lines: Item[], states: ReadonlyMap<string, AgentState>, size: number): string[] {
  const columns = columnsOf(lines, states, new Map(), size);
  return text(lines.map((item) => itemLine(item, states, new Map(), columns, now, size, false)));
}

const work: Work = {
  repos: [{ id: 1, name: "data", owner: "acme" }],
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
    `   ${"─".repeat(45)} acme  1 Repo · 4 Issues ${"─".repeat(46)}`,
    "   data  4 Issues",
    "     No Project  ━━━━━━━━━━  1/4 done",
    "       #1  Add invoice export                                                                   ○ ready             now",
    "       #2  Backfill invoice totals                                                              ○ blocked #1        now",
    "       #3  Round each line to cents                                                             ✓ no QA rungs       now",
    "       #4  Show the currency                                                                    ○ blocked #1000 +2  now",
  ]);
  const [, , , first, , third, fourth] = items;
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
  expect(text(lines.map((item) => itemLine(item, new Map(), new Map(), columns, now, 80, false))).slice(3)).toEqual([
    "       #1  Add invoice export                     ◌ write pending  ○ ready  now",
    "       #2  Backfill invoice totals                                 ○ ready  now",
  ]);
  expect(lines.slice(3).map((item) => itemText(item, undefined))).toEqual([
    "    #1 Add invoice export · ready · no agent yet · write pending",
    "    #2 Backfill invoice totals · ready · no agent yet",
  ]);
  // The tag of a draft stays in the title column, also when the title has less room than the tag, so each column keeps its place.
  const tags = new Map([["issue:2", "warn" as const]]);
  for (const size of [40, 44, 46, 50, 80]) {
    const [pending = "", drafted = ""] = text(lines.map((item) => itemLine(item, new Map(), tags, columnsOf(lines, new Map(), tags, size), now, size, false))).slice(3);
    expect(drafted.indexOf("○ ready  now")).toBe(pending.indexOf("○ ready  now"));
  }
  const [, wide = ""] = text(lines.map((item) => itemLine(item, new Map(), tags, columnsOf(lines, new Map(), tags, 80), now, 80, false))).slice(3);
  expect(wide).toBe("       #2  Backfill invoice totals  draft                          ○ ready  now");
});

test("the list hides each Issue and request in a final stage whose agent does not run until d, the owner and the Repo count the shown Issues, and the Project counts both final stages as done", () => {
  const finished: Work = {
    ...work,
    projects: [{ id: 3, title: "Billing", url: "https://github.com/orgs/acme/projects/3" }],
    issues: [
      { ...issue(1, "Add invoice export", { kind: "landed", reason: "QA passed on prod" }), project_id: 3 },
      { ...issue(2, "Backfill invoice totals", { kind: "no-qa-rungs", reason: "merged, and the Repo has no QA rungs" }), project_id: 3 },
      { ...issue(3, "Show the currency", noPr), project_id: 3 },
    ],
    requests: [{ id: 9, repo_id: 1, request: "Bump the lockfile", stage: { kind: "no-qa-rungs", reason: "merged, and the Repo has no QA rungs" }, older_open: false, merge: null, changed_at: now, agent_id: 1 }],
  };
  const shown = (done: boolean) => itemsOf(finished, { closed: new Set(), filter: "", done }).map((item) => itemText(item, undefined));
  expect(shown(false)).toEqual(["acme · 1 Repo · 1 Issue", "data · 1 Issue", "  Billing · 2/3 done", "    #3 Show the currency · started · the agent has opened no PR"]);
  expect(shown(true)).toEqual([
    "acme · 1 Repo · 3 Issues",
    "data · 3 Issues",
    "  Billing · 2/3 done",
    "    #1 Add invoice export · landed · QA passed on prod",
    "    #2 Backfill invoice totals · no QA rungs · merged, and the Repo has no QA rungs",
    "    #3 Show the currency · started · the agent has opened no PR",
    "  No Project · 0/0 done",
    "    Bump the lockfile · no QA rungs · merged, and the Repo has no QA rungs",
  ]);
  // A line in a final stage whose agent runs, for example while it asks the user to end, stays until the agent ends.
  const asking: Work = { ...finished, agents: [{ id: 1, repo: "data", harness: "flywheel", session: "s1", block: "block:1", folder: "/tmp/data-r" as AbsolutePath, label: "Bump the lockfile", tab_name: null }] };
  expect(itemsOf(asking, { closed: new Set(), filter: "", done: false }).map((item) => itemText(item, undefined))).toEqual([
    "acme · 1 Repo · 1 Issue",
    "data · 1 Issue",
    "  Billing · 2/3 done",
    "    #3 Show the currency · started · the agent has opened no PR",
    "  No Project · 0/0 done",
    "    Bump the lockfile · no QA rungs · merged, and the Repo has no QA rungs",
  ]);
  // The owner and the Repo count a done Issue while it shows because its agent runs.
  const ending: Work = { ...asking, issues: finished.issues.map((row) => (row.id === 1 ? { ...row, agent_id: 1 } : row)), requests: [] };
  expect(itemsOf(ending, { closed: new Set(), filter: "", done: false }).map((item) => itemText(item, undefined))).toEqual([
    "acme · 1 Repo · 2 Issues",
    "data · 2 Issues",
    "  Billing · 2/3 done",
    "    #1 Add invoice export · landed · QA passed on prod",
    "    #3 Show the currency · started · the agent has opened no PR",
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
  expect(listText(lines, statesOf(lines, busy, busyContacts), 100).slice(3)).toEqual([
    "       #1  Add invoice export                                        ○ ready                    now",
    "       #2  Backfill invoice totals                                   ○ blocked #1               now",
    "       #5  Start the export agent                                    ◐ started     ■ needs you  now",
    "       #6  Retry the failed batch                                    ◑ CI failed   ● working    now",
  ]);
});

test("no row shows a reason or the word idle at any width, and the preview keeps the whole reason", () => {
  const lines = itemsOf(busy, { closed: new Set(), filter: "", done: true });
  const states = statesOf(lines, busy, busyContacts);
  const whole = (rows: string[]) => rows.map((row) => row.trim()).join(" ");
  for (const size of [60, 100, 160]) {
    for (const row of listText(lines, states, size)) {
      expect(row).not.toContain("idle");
      for (const { stage } of busy.issues) expect(row).not.toContain(stage.reason);
    }
    for (const item of lines.slice(3)) {
      if (item.kind !== "issue") throw new Error("The list has a line that is no Issue.");
      expect(whole(text(previewLines(item, busy, states, size)))).toContain(item.issue.stage.reason);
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
    return listText(lines, statesOf(lines, now, new Map([[7, idle]])), 80).slice(3);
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

test("an idle Project agent with each fact works on a done Issue while another of its Issues is not done, and needs the user on each line once each is done", () => {
  const landed: Stage = { kind: "landed", reason: "QA passed on prod" };
  const issues = [
    { ...issue(11, "Export", landed), project_id: 3, agent_id: 7 },
    { ...issue(12, "Totals", { kind: "ci", failed: false, reason: "waiting for CI: check test is running" }), project_id: 3, agent_id: 7 },
  ];
  const project: Work = { ...work, projects: [{ id: 3, title: "Billing", url: "https://github.com/orgs/acme/projects/3" }], issues, agents: [agent(7)] };
  const shown = (now: Work) => {
    const lines = itemsOf(now, { closed: new Set(), filter: "", done: true });
    return listText(lines, statesOf(lines, now, new Map([[7, idle]])), 80).slice(3);
  };
  expect(shown(project)).toEqual([
    "       #11  Export                                     ✓ landed  ● working  now",
    "       #12  Totals                                     ◑ CI      ● working  now",
  ]);
  // Only the end of the agent moves it now, for example after the yes of the user under end_agent = "ask".
  const done: Work = { ...project, issues: issues.map((shownIssue) => ({ ...shownIssue, stage: landed })) };
  expect(shown(done)).toEqual([
    "       #11  Export                                   ✓ landed  ■ needs you  now",
    "       #12  Totals                                   ✓ landed  ■ needs you  now",
  ]);
});

test("a started Issue whose newest PR closed with no merge works while an older PR of it is open, and needs the user when none is", () => {
  const closed = { ...issue(14, "Export", { kind: "started", reason: "PR 12 closed with no merge" }), agent_id: 7 };
  const cell = (older_open: boolean) => {
    const now: Work = { ...work, issues: [{ ...closed, older_open }], agents: [agent(7)] };
    const lines = itemsOf(now, { closed: new Set(), filter: "", done: true });
    return listText(lines, statesOf(lines, now, new Map([[7, idle]])), 80)[3];
  };
  expect(cell(true)).toEndWith("◐ started  ● working  now");
  expect(cell(false)).toEndWith("◐ started  ■ needs you  now");
});

test("an idle agent with each fact on a mergeable Issue needs the user when the merge action of its PR asks, and works when it turns on auto-merge or leaves the merge to the user", () => {
  const cell = (merge: "ask" | "auto" | "leave") => {
    const now: Work = { ...work, issues: [{ ...issue(14, "Export", { kind: "mergeable", pull_request_id: 1, reason: "approved by alice" }), agent_id: 7, merge }], agents: [agent(7)] };
    const lines = itemsOf(now, { closed: new Set(), filter: "", done: true });
    return listText(lines, statesOf(lines, now, new Map([[7, idle]])), 80)[3];
  };
  expect(cell("ask")).toEndWith("● mergeable  ■ needs you  now");
  expect(cell("auto")).toEndWith("● mergeable  ● working  now");
  expect(cell("leave")).toEndWith("● mergeable  ● working  now");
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
  const at = (size: number) => listText(lines, statesOf(lines, narrow, new Map([[7, idle]])), size).slice(3);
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

test("a row shows the status of its Tracker in a column of its own between the title and the stage, a narrow board cuts the title first and then the status, and the status text names the status after the title", () => {
  const tracked: Work = {
    ...work,
    issues: [
      { ...issue(14, "Export the invoices", noPr), agent_id: 7, write_pending: true, status: "In Progress" },
      { ...issue(169, "Backfill invoice totals", ready), status: "Triage" },
      issue(2, "Round each line", ready),
    ],
    agents: [agent(7)],
  };
  const lines = itemsOf(tracked, { closed: new Set(), filter: "", done: true });
  const at = (size: number) => listText(lines, statesOf(lines, tracked, new Map([[7, idle]])), size).slice(3);
  expect(at(100)).toEqual([
    "         #2  Round each line                                            ○ ready                 now",
    "        #14  Export the invoices          ◌ write pending  In Progress  ◐ started  ■ needs you  now",
    "       #169  Backfill invoice totals                       Triage       ○ ready                 now",
  ]);
  // The title gives up its width first, down to one cell, and the status keeps its width.
  expect(at(74)).toEqual([
    "         #2  …                                ○ ready                 now",
    "        #14  …  ◌ write pending  In Progress  ◐ started  ■ needs you  now",
    "       #169  …                   Triage       ○ ready                 now",
  ]);
  // Then the status gives up its width, and the stage cell and the agent cell stay whole.
  expect(at(70)).toEqual([
    "         #2  …                            ○ ready                 now",
    "        #14  …  ◌ write pending  In Pro…  ◐ started  ■ needs you  now",
    "       #169  …                   Triage   ○ ready                 now",
  ]);
  // A status column with no width left does not show, and its gap goes to the title.
  expect(at(63)).toEqual([
    "         #2  Ro…                   ○ ready                 now",
    "        #14  Ex…  ◌ write pending  ◐ started  ■ needs you  now",
    "       #169  Ba…                   ○ ready                 now",
  ]);
  expect(lines.slice(3).map((item) => itemText(item, undefined))).toEqual([
    "    #2 Round each line · ready · no agent yet",
    "    #14 Export the invoices · In Progress · started · the agent has opened no PR · write pending",
    "    #169 Backfill invoice totals · Triage · ready · no agent yet",
  ]);
});

test("the line of the review queue shows the same agent cell as a row", () => {
  const pr = { id: 1, repo: "data", github_repo: "acme/data", number: 12, title: "Fix the totals", author: "mona", url: "https://github.com/acme/data/pull/12", opened_at: now, mine: false, of_agent: false, requested: true, reviewed_at: null, teams: [], paths: [], skipped_at: null };
  const lines: Item[] = [{ kind: "review", id: "review", repo: "data", count: 2, pr, agent: agent(5) }];
  const reviewing: Work = { ...work, agents: [agent(5)] };
  const shown = (contacts: Map<number, Contact>) => listText(lines, statesOf(lines, reviewing, contacts), 80);
  // An idle review agent waits for no outside fact, so it is stuck.
  expect(shown(new Map([[5, idle]]))).toEqual(["   ◇ Review queue 2  acme/data#12  Fix the totals  mona  ■ needs you"]);
  expect(shown(new Map<number, Contact>([[5, { kind: "working" }]]))).toEqual(["   ◇ Review queue 2  acme/data#12  Fix the totals  mona  ● working"]);
});

test("the header leaves out the last counts of the stages that do not fit in the width", () => {
  const telemetry = { kind: "runs", failing: [], rexFound: true, resumed: [], release: null } as const;
  const read = { at: now, now };
  expect(text(headerLines(work, telemetry, "/home", read, { width: 60, height: 24 })).slice(0, 2)).toEqual([" ◆ Lander                        ● telemetry live  read now", " 4 Issues  ○ 2 blocked  ○ 1 ready  ✓ 1 no QA rungs"]);
  expect(text(headerLines(work, telemetry, "/home", read, { width: 30, height: 24 }))[1]).toBe(" 4 Issues  ○ 2 blocked");
});

test("the header counts the Issues of each stage in the order of the climb, with CI before and after the merge in one count", () => {
  const climb: Climb = { pull_request_id: 1, commit: "abc123", rung: { id: 1, name: "prod" } };
  const stages: Stage[] = [
    { kind: "no-qa-rungs", reason: "merged, and the Repo has no QA rungs" },
    { kind: "landed", reason: "QA passed on prod" },
    { kind: "merge-ci", failed: true, reason: "workflow `release.yml` failed on the merge commit" },
    { kind: "merge-ci", failed: false, reason: "waiting for the workflow runs that the merge starts" },
    { kind: "qa-passed", rung: "dev", next: climb, reason: "QA passed on dev, waiting for prod" },
    { kind: "qa-failed", rung: "dev", reason: "QA failed on dev, waiting for a fix PR" },
    { kind: "qa-check", rung: "dev", climb, check: { qa_run_id: 1, command: "./check.sh" }, reason: "QA passed on dev, waiting for the QA check" },
    { kind: "qa", rung: "dev", climb, reason: "live on dev, waiting for the QA report" },
    { kind: "merged", next: climb, reason: "waiting for dev" },
    { kind: "mergeable", pull_request_id: 1, reason: "approved by alice" },
    { kind: "in-review", reason: "waiting for an answer to alice" },
    { kind: "ci", failed: true, reason: "check `test` failed" },
    { kind: "ci", failed: false, reason: "waiting for CI: check `test` is running" },
    { kind: "behind", pull_request_id: 2, base: "main", reason: "behind main, and the Repo requires an up-to-date branch" },
    { kind: "conflict", pull_request_id: 3, base: "main", reason: "conflicts with main" },
    noPr,
    ready,
    blocked("#1"),
  ];
  const climbing: Work = { ...work, issues: stages.map((stage, at) => issue(at + 1, "Step", stage)) };
  expect(text(headerLines(climbing, { kind: "runs", failing: [], rexFound: true, resumed: [], release: null }, "/home", { at: now, now }, { width: 240, height: 24 }))[1]).toBe(
    " 18 Issues  ○ 1 blocked  ○ 1 ready  ◐ 1 started  ✕ 1 conflict  ◑ 1 behind  ◑ 2 CI  ◑ 2 CI failed  ◑ 1 in review  ● 1 mergeable  ◆ 1 merged  ◆ 1 QA  ◆ 1 QA check  ✕ 1 QA failed  ◆ 1 QA passed  ✓ 1 landed  ✓ 1 no QA rungs",
  );
});

test("a PR that conflicts with its base branch reads conflict in its row in the color bad, a PR behind it reads behind, and the preview and the status text give the reason with the base branch", () => {
  const base: Work = {
    ...work,
    issues: [
      issue(1, "Add invoice export", { kind: "conflict", pull_request_id: 1, base: "develop", reason: "conflicts with develop" }),
      issue(2, "Backfill invoice totals", { kind: "behind", pull_request_id: 2, base: "develop", reason: "behind develop, and the Repo requires an up-to-date branch" }),
    ],
  };
  const lines = itemsOf(base, { closed: new Set(), filter: "", done: true });
  const columns = columnsOf(lines, new Map(), new Map(), 100);
  const shown = lines.map((item) => itemLine(item, new Map(), new Map(), columns, now, 100, false));
  expect(text(shown).slice(3)).toEqual([
    "       #1  Add invoice export                                                       ✕ conflict  now",
    "       #2  Backfill invoice totals                                                  ◑ behind    now",
  ]);
  expect(shown[3]?.parts.filter((part) => part.text.includes("✕") || part.text.includes("conflict")).map((part) => part.color)).toEqual(["bad", "bad"]);
  const [, , , first, second] = lines;
  if (first === undefined || second === undefined) throw new Error("The list has no Issue lines.");
  expect(text(previewLines(first, base, new Map(), 100))[1]).toBe("   data · No Project · ✕ conflict · conflicts with develop");
  expect(lines.slice(3).map((item) => itemText(item, undefined))).toEqual([
    "    #1 Add invoice export · conflict · conflicts with develop",
    "    #2 Backfill invoice totals · behind · behind develop, and the Repo requires an up-to-date branch",
  ]);
});

test("failed CI reads CI failed in its row, apart from CI that waits, and the header counts the two apart", () => {
  const ci: Work = {
    ...work,
    issues: [issue(1, "Add invoice export", { kind: "ci", failed: false, reason: "waiting for check `test`" }), issue(2, "Backfill invoice totals", { kind: "ci", failed: true, reason: "check `test` failed" })],
  };
  const lines = itemsOf(ci, { closed: new Set(), filter: "", done: true });
  const columns = columnsOf(lines, new Map(), new Map(), 100);
  const shown = lines.map((item) => itemLine(item, new Map(), new Map(), columns, now, 100, false));
  expect(text(shown).slice(3)).toEqual([
    "       #1  Add invoice export                                                      ◑ CI         now",
    "       #2  Backfill invoice totals                                                 ◑ CI failed  now",
  ]);
  expect(shown[4]?.parts.filter((part) => part.text.includes("◑") || part.text.includes("CI")).map((part) => part.color)).toEqual(["bad", "bad"]);
  expect(text(headerLines(ci, { kind: "runs", failing: [], rexFound: true, resumed: [], release: null }, "/home", { at: now, now }, { width: 100, height: 24 }))[1]).toBe(" 2 Issues  ◑ 1 CI  ◑ 1 CI failed");
});

test("a failed workflow run that the merge started reads CI failed in its row, and the preview and the line of lander status name the workflow", () => {
  const failed: Work = { ...work, issues: [issue(1, "Add invoice export", { kind: "merge-ci", failed: true, reason: "workflow `.github/workflows/release.yml` failed on the merge commit" })] };
  const lines = itemsOf(failed, { closed: new Set(), filter: "", done: true });
  const item = lines.at(-1);
  if (item === undefined) throw new Error("The list has no line.");
  expect(text([itemLine(item, new Map(), new Map(), columnsOf(lines, new Map(), new Map(), 100), now, 100, false)])).toEqual(["       #1  Add invoice export                                                      ◑ CI failed  now"]);
  expect(text(previewLines(item, failed, new Map(), 120))[1]).toBe("   data · No Project · ◑ CI failed · workflow `.github/workflows/release.yml` failed on the merge commit");
  expect(itemText(item, undefined)).toBe("    #1 Add invoice export · CI failed · workflow `.github/workflows/release.yml` failed on the merge commit");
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
  const [, , , selected] = itemsOf(long, { closed: new Set(), filter: "", done: true });
  if (selected === undefined) throw new Error("The list has no Issue line.");
  expect(text(previewLines(selected, long, needsYou, 80))).toEqual([
    "   #1  Add invoice export",
    "   data · Move every invoice of the old billing system to the new ledger ·",
    "   ◑ CI failed · ! needs you · permission · check `test` failed, check `lint`",
    "   failed, check `build` failed, check `e2e` waits",
    "   https://github.com/acme/data/issues/1",
  ]);
});

test("a long Project title is cut so that the bar and the count fit, and a narrow board narrows the title and keeps the agent cell", () => {
  const lines = itemsOf(long, { closed: new Set(), filter: "", done: true });
  const at = (size: number) => text(lines.map((item) => itemLine(item, needsYou, new Map(), columnsOf(lines, needsYou, new Map(), size), now, size, false)));
  expect(at(80)[2]).toBe("     Move every invoice of the old billing system to th…  ━━━━━━━━━━  0/1 done");
  expect(at(60)).toEqual([
    `   ${"─".repeat(16)} acme  1 Repo · 1 Issue ${"─".repeat(16)}`,
    "   data  1 Issue",
    "     Move every invoice of the old …  ━━━━━━━━━━  0/1 done",
    "       #1  Add invoice expo…  ◑ CI failed  ! needs you  now",
  ]);
});

test("the status text of a line names the whole reason, the state of its agent with its reason in words, and the ID of its tab, or no status yet", () => {
  const [, , , selected] = itemsOf(long, { closed: new Set(), filter: "", done: true });
  if (selected === undefined) throw new Error("The list has no Issue line.");
  const line = (now: AgentNow) => itemText(selected, now);
  expect(line({ tab: "block-7", state: needsYou.get("issue:1") })).toEndWith(" · agent ! needs you · permission · tab block-7");
  expect(line({ tab: "block-7", state: undefined })).toEndWith(" · agent no status yet · tab block-7");
  const stuck: Work = { ...work, issues: [{ ...issue(14, "Export", noPr), agent_id: 7, status: "In Progress" }], agents: [agent(7)] };
  const [, , , export14] = itemsOf(stuck, { closed: new Set(), filter: "", done: true });
  if (export14 === undefined) throw new Error("The list has no Issue line.");
  const state = statesOf([export14], stuck, new Map([[7, idle]])).get(export14.id);
  expect(itemText(export14, { tab: "block-7", state })).toBe("    #14 Export · In Progress · started · the agent has opened no PR · agent ■ needs you · stuck · tab block-7");
});
