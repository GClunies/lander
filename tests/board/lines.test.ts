import { expect, test } from "bun:test";
import { agentInputsOf, agentStatesOf, type AgentNow, itemText, type Line } from "../../src/board/lines.ts";
import { columnsOf, itemLine, previewLines } from "../../src/board/list.ts";
import { type Item, itemsOf } from "../../src/board/tree.ts";
import type { AgentRow } from "../../src/core/agent.ts";
import type { AbsolutePath } from "../../src/core/config/user-file.ts";
import type { Stage } from "../../src/core/stage.ts";
import type { Work } from "../../src/core/work.ts";
import type { AgentState, Contact } from "../../src/telemetry/agent.ts";
import { defaultColumns, issue, now } from "./issue.ts";

const text = (lines: Line[]) => lines.map((line) => line.parts.map((part) => part.text).join("").trimEnd());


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
  const columns = columnsOf(lines, states, new Map(), defaultColumns, now, size);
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
  closed: [],
  undelivered: new Set(),
};
const items = itemsOf(work, { folded: new Set(), filter: "", closed: true });

test("the preview and the status text of a line keep the reason of its stage, and name each open blocker", () => {
  const [, , , first, , fourth, third] = items;
  if (first === undefined || third === undefined || fourth === undefined) throw new Error("The list has no Issue lines.");
  expect(text(previewLines(first, work, new Map(), 100))[2]).toBe("   ◔ Planned · Todo · no agent");
  expect(text(previewLines(third, work, new Map(), 100))[2]).toBe("   ✓ Completed · Done · no agent · merged, and the Repo has no QA rungs");
  expect(text(previewLines(fourth, work, new Map(), 100))[2]).toBe("   ◔ Planned · Todo · blocked by #1000, #1001, #1002 · no agent");
  expect(itemText(first, undefined)).toBe("    #1 Add invoice export · Todo · ready · no agent yet");
  expect(itemText(fourth, undefined)).toBe("    #4 Show the currency · Todo · blocked · blocked by #1000, #1001, #1002");
});

test("a row whose newest write is pending shows the mark in a column of its own after the title, and the status text names it", () => {
  const writing: Work = {
    ...work,
    issues: [
      { ...issue(1, "Add invoice export", ready), write_pending: true },
      issue(2, "Backfill invoice totals", ready),
    ],
  };
  const lines = itemsOf(writing, { folded: new Set(), filter: "", closed: true });
  const columns = columnsOf(lines, new Map(), new Map(), defaultColumns, now, 80);
  expect(text(lines.map((item) => itemLine(item, new Map(), new Map(), columns, now, 80, false))).slice(3)).toEqual([
    "       #1  Add invoice export           ◌ write pending    ◔    Todo        now",
    "       #2  Backfill invoice totals                         ◔    Todo        now",
  ]);
  expect(lines.slice(3).map((item) => itemText(item, undefined))).toEqual([
    "    #1 Add invoice export · Todo · ready · no agent yet · write pending",
    "    #2 Backfill invoice totals · Todo · ready · no agent yet",
  ]);
  // The tag of a draft stays in the title column, also when the title has less room than the tag, so each column keeps its place.
  const tags = new Map([["issue:2", "warn" as const]]);
  for (const size of [40, 44, 46, 50, 80]) {
    const [pending = "", drafted = ""] = text(lines.map((item) => itemLine(item, new Map(), tags, columnsOf(lines, new Map(), tags, defaultColumns, now, size), now, size, false))).slice(3);
    expect(drafted.indexOf("◔")).toBe(pending.indexOf("◔"));
  }
  const [, wide = ""] = text(lines.map((item) => itemLine(item, new Map(), tags, columnsOf(lines, new Map(), tags, defaultColumns, now, 80), now, 80, false))).slice(3);
  expect(wide).toBe("       #2  Backfill invoice to…  draft                     ◔    Todo        now");
});

test("the list hides each closed Issue and each request in a final stage whose agent does not run until d, the owner and the Repo count the shown Issues, and the Project counts all of them", () => {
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
  const shown = (closed: boolean) => itemsOf(finished, { folded: new Set(), filter: "", closed }).map((item) => itemText(item, undefined));
  expect(shown(false)).toEqual(["acme · 1 Repo · 1 Issue", "data · 1 Issue", "  Billing · 2/3 done", "    #3 Show the currency · Todo · started · the agent has opened no PR"]);
  expect(shown(true)).toEqual([
    "acme · 1 Repo · 3 Issues",
    "data · 3 Issues",
    "  Billing · 2/3 done",
    "    #3 Show the currency · Todo · started · the agent has opened no PR",
    "    #1 Add invoice export · Done · landed · QA passed on prod",
    "    #2 Backfill invoice totals · Done · no QA rungs · merged, and the Repo has no QA rungs",
    "  No Project · 0/0 done",
    "    Bump the lockfile · no QA rungs · merged, and the Repo has no QA rungs",
  ]);
  // A line in a final stage whose agent runs, for example while it asks the user to end, stays until the agent ends.
  const asking: Work = { ...finished, agents: [{ id: 1, repo: "data", harness: "flywheel", session: "s1", block: "block:1", folder: "/tmp/data-r" as AbsolutePath, label: "Bump the lockfile", tab_name: null }] };
  expect(itemsOf(asking, { folded: new Set(), filter: "", closed: false }).map((item) => itemText(item, undefined))).toEqual([
    "acme · 1 Repo · 1 Issue",
    "data · 1 Issue",
    "  Billing · 2/3 done",
    "    #3 Show the currency · Todo · started · the agent has opened no PR",
    "  No Project · 0/0 done",
    "    Bump the lockfile · no QA rungs · merged, and the Repo has no QA rungs",
  ]);
  // The owner and the Repo count a done Issue while it shows because its agent runs.
  const ending: Work = { ...asking, issues: finished.issues.map((row) => (row.id === 1 ? { ...row, agent_id: 1 } : row)), requests: [] };
  expect(itemsOf(ending, { folded: new Set(), filter: "", closed: false }).map((item) => itemText(item, undefined))).toEqual([
    "acme · 1 Repo · 2 Issues",
    "data · 2 Issues",
    "  Billing · 2/3 done",
    "    #3 Show the currency · Todo · started · the agent has opened no PR",
    "    #1 Add invoice export · Done · landed · QA passed on prod",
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

test("no row shows the reason of its stage or the word idle at any width, and the preview of an Issue with an agent keeps the whole reason", () => {
  const lines = itemsOf(busy, { folded: new Set(), filter: "", closed: true });
  const states = statesOf(lines, busy, busyContacts);
  const whole = (rows: string[]) => rows.map((row) => row.trim()).join(" ");
  for (const size of [60, 100, 160]) {
    for (const row of listText(lines, states, size)) {
      expect(row).not.toContain("idle");
      for (const { stage } of busy.issues) expect(row).not.toContain(stage.reason);
    }
    for (const item of lines.slice(3)) {
      if (item.kind !== "issue" || item.issue.agent_id === null) continue;
      expect(whole(text(previewLines(item, busy, states, size)))).toContain(item.issue.stage?.reason ?? "no stage");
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
    const lines = itemsOf(now, { folded: new Set(), filter: "", closed: true });
    return listText(lines, statesOf(lines, now, new Map([[7, idle]])), 80).slice(3);
  };
  expect(shown(project)).toEqual([
    "       #11  Export                     ◔    Todo                    ■ needs you",
    "       #12  Totals                     ◔    Todo    #10             ● working",
    "       #13  Currency                   ◔    Todo              open  ● working",
  ]);
  const cleared: Work = { ...project, issues: issues.map((shownIssue) => (shownIssue.id === 12 ? { ...shownIssue, blockers: [], stage: noPr } : shownIssue)) };
  expect(shown(cleared)).toEqual([
    "       #11  Export                      ◔    Todo          ■ needs you      now",
    "       #12  Totals                      ◔    Todo          ■ needs you      now",
    "       #13  Currency                    ◔    Todo    open  ● working        now",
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
    const lines = itemsOf(now, { folded: new Set(), filter: "", closed: true });
    return listText(lines, statesOf(lines, now, new Map([[7, idle]])), 80).slice(3);
  };
  expect(shown(project)).toEqual([
    "       #12  Totals                        ◔    Todo    open  ● working      now",
    "       #11  Export                        ✓    Done          ● working      now",
  ]);
  // Only the end of the agent moves it now, for example after the yes of the user under end_agent = "ask".
  const done: Work = { ...project, issues: issues.map((shownIssue) => ({ ...shownIssue, stage: landed, state: "closed", status: "Done", phase: "completed" })) };
  expect(shown(done)).toEqual([
    "       #11  Export                            ✓    Done    ■ needs you      now",
    "       #12  Totals                            ✓    Done    ■ needs you      now",
  ]);
});

test("a started Issue whose newest PR closed with no merge works while an older PR of it is open, and needs the user when none is", () => {
  const closed = { ...issue(14, "Export", { kind: "started", reason: "PR 12 closed with no merge" }), agent_id: 7 };
  const cell = (older_open: boolean) => {
    const now: Work = { ...work, issues: [{ ...closed, older_open }], agents: [agent(7)] };
    const lines = itemsOf(now, { folded: new Set(), filter: "", closed: true });
    return listText(lines, statesOf(lines, now, new Map([[7, idle]])), 80)[3];
  };
  expect(cell(true)).toEndWith("open  ● working      now");
  expect(cell(false)).toEndWith("Todo    ■ needs you      now");
});

test("an idle agent with each fact on a mergeable Issue needs the user when the merge action of its PR asks, and works when it turns on auto-merge or leaves the merge to the user", () => {
  const cell = (merge: "ask" | "auto" | "leave") => {
    const now: Work = { ...work, issues: [{ ...issue(14, "Export", { kind: "mergeable", pull_request_id: 1, reason: "approved by alice" }), agent_id: 7, merge }], agents: [agent(7)] };
    const lines = itemsOf(now, { folded: new Set(), filter: "", closed: true });
    return listText(lines, statesOf(lines, now, new Map([[7, idle]])), 80)[3];
  };
  expect(cell("ask")).toEndWith("can merge  ■ needs you  now");
  expect(cell("auto")).toEndWith("can merge  ● working      now");
  expect(cell("leave")).toEndWith("can merge  ● working      now");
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

test("a PR that conflicts with its base branch reads conflict in the color bad, a PR behind it reads open, and the preview and the status text give the reason with the base branch", () => {
  const base: Work = {
    ...work,
    issues: [
      issue(1, "Add invoice export", { kind: "conflict", pull_request_id: 1, base: "develop", reason: "conflicts with develop" }),
      issue(2, "Backfill invoice totals", { kind: "behind", pull_request_id: 2, base: "develop", reason: "behind develop, and the Repo requires an up-to-date branch" }),
    ],
  };
  const lines = itemsOf(base, { folded: new Set(), filter: "", closed: true });
  const columns = columnsOf(lines, new Map(), new Map(), defaultColumns, now, 100);
  const shown = lines.map((item) => itemLine(item, new Map(), new Map(), columns, now, 100, false));
  expect(shown.slice(3).map(({ parts }) => parts.filter(({ text: cell }) => cell === "conflict" || cell === "open").map(({ text: cell, color }) => `${cell} ${color}`))).toEqual([["conflict bad"], ["open muted"]]);
  const [, , , first, second] = lines;
  if (first === undefined || second === undefined) throw new Error("The list has no Issue lines.");
  expect(text(previewLines(first, base, new Map(), 100))[2]).toBe("   ◔ Planned · Todo · merge conflict · no agent · conflicts with develop");
  expect(lines.slice(3).map((item) => itemText(item, undefined))).toEqual([
    "    #1 Add invoice export · Todo · conflict · conflicts with develop",
    "    #2 Backfill invoice totals · Todo · behind · behind develop, and the Repo requires an up-to-date branch",
  ]);
});

test("a failed workflow run that the merge started reads CI failed in its row, and the preview and the line of lander status name the workflow", () => {
  const failed: Work = { ...work, issues: [issue(1, "Add invoice export", { kind: "merge-ci", failed: true, reason: "workflow `.github/workflows/release.yml` failed on the merge commit" })] };
  const lines = itemsOf(failed, { folded: new Set(), filter: "", closed: true });
  const item = lines.at(-1);
  if (item === undefined) throw new Error("The list has no line.");
  expect(text([itemLine(item, new Map(), new Map(), columnsOf(lines, new Map(), new Map(), defaultColumns, now, 100), now, 100, false)])).toEqual(["       #1  Add invoice export                                       ◔    Todo    CI failed      now"]);
  expect(text(previewLines(item, failed, new Map(), 160))[2]).toBe("   ◔ Planned · Todo · CI failed after the merge · no agent · workflow `.github/workflows/release.yml` failed on the merge commit");
  expect(itemText(item, undefined)).toBe("    #1 Add invoice export · Todo · CI failed · workflow `.github/workflows/release.yml` failed on the merge commit");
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
  const [, , , selected] = itemsOf(long, { folded: new Set(), filter: "", closed: true });
  if (selected === undefined) throw new Error("The list has no Issue line.");
  expect(text(previewLines(selected, long, needsYou, 80))).toEqual([
    "   #1  Add invoice export",
    "   data · Move every invoice of the old billing system to the new ledger ·",
    "   https://github.com/acme/data/issues/1",
    "   ◔ Planned · Todo · CI failed · ! needs you · permission · check `test`",
    "   failed, check `lint` failed, check `build` failed, check `e2e` waits",
  ]);
});

test("the status text of a line names the whole reason, the state of its agent with its reason in words, and the ID of its tab, or no status yet", () => {
  const [, , , selected] = itemsOf(long, { folded: new Set(), filter: "", closed: true });
  if (selected === undefined) throw new Error("The list has no Issue line.");
  const line = (now: AgentNow) => itemText(selected, now);
  expect(line({ tab: "block-7", state: needsYou.get("issue:1") })).toEndWith(" · agent ! needs you · permission · tab block-7");
  expect(line({ tab: "block-7", state: undefined })).toEndWith(" · agent no status yet · tab block-7");
  const stuck: Work = { ...work, issues: [{ ...issue(14, "Export", noPr), agent_id: 7, status: "In Progress" }], agents: [agent(7)] };
  const [, , , export14] = itemsOf(stuck, { folded: new Set(), filter: "", closed: true });
  if (export14 === undefined) throw new Error("The list has no Issue line.");
  const state = statesOf([export14], stuck, new Map([[7, idle]])).get(export14.id);
  expect(itemText(export14, { tab: "block-7", state })).toBe("    #14 Export · In Progress · started · the agent has opened no PR · agent ■ needs you · stuck · tab block-7");
});
