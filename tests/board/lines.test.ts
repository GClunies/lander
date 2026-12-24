import { expect, test } from "bun:test";
import { bottomLines, bottomOf } from "../../src/board/keys.ts";
import { headerLines, itemText, type Line, type AgentNow, type Upgrade } from "../../src/board/lines.ts";
import { columnsOf, itemLine, previewLines } from "../../src/board/list.ts";
import { issueLines, keyLines } from "../../src/board/panes.ts";
import { itemsOf } from "../../src/board/tree.ts";
import type { AbsolutePath } from "../../src/core/config/user-file.ts";
import type { Stage } from "../../src/core/stage.ts";
import type { IssueWork, Work } from "../../src/core/work.ts";
import type { TelemetryState } from "../../src/telemetry/process/background.ts";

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
    issue(4, "Show the currency", { kind: "planned", waits: "blockers", reason: "blocked by #1000, #1001, #1002" }),
  ],
  requests: [],
  blockedBy: [],
  agents: [],
  creates: [],
};
const items = itemsOf(work, { closed: new Set(), filter: "", done: true });
const rows = (size: number) => {
  const columns = columnsOf(items, new Map(), new Map(), size);
  return text(items.map((item) => itemLine(item, new Map(), new Map(), columns, now, size, false)));
};

test("a row leaves out the reason that only repeats its stage, and the preview and the status text keep each reason", () => {
  expect(rows(120)).toEqual([
    "   data  4 Issues  ────────────────────────────────────────────────────────────────────────────────────────────────────",
    "     No Project  ━━━━━━━━━━  1/4 done",
    "       #1  Add invoice export                                        ○ planned                                      now",
    "       #2  Backfill invoice totals                                   ○ planned      blocked by #1                   now",
    "       #3  Round each line to cents                                  ✓ no QA rungs                                  now",
    "       #4  Show the currency                                         ○ planned      blocked by #1000, #1001, #1002  now",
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
  const columns = columnsOf(lines, new Map(), new Map(), 80);
  expect(text(lines.map((item) => itemLine(item, new Map(), new Map(), columns, now, 80, false))).slice(2)).toEqual([
    "       #1  Add invoice export                   ◌ write pending  ○ planned  now",
    "       #2  Backfill invoice totals                               ○ planned  now",
  ]);
  expect(lines.slice(2).map((item) => itemText(item, new Map()))).toEqual([
    "    #1 Add invoice export · planned · no agent yet · write pending",
    "    #2 Backfill invoice totals · planned · no agent yet",
  ]);
  // The tag of a draft stays in the title column, also when the title has less room than the tag, so each column keeps its place.
  const tags = new Map([["issue:2", "warn" as const]]);
  for (const size of [40, 44, 46, 50, 80]) {
    const [pending = "", drafted = ""] = text(lines.map((item) => itemLine(item, new Map(), tags, columnsOf(lines, new Map(), tags, size), now, size, false))).slice(2);
    expect(drafted.indexOf("○ planned  now")).toBe(pending.indexOf("○ planned  now"));
  }
  const [, wide = ""] = text(lines.map((item) => itemLine(item, new Map(), tags, columnsOf(lines, new Map(), tags, 80), now, 80, false))).slice(2);
  expect(wide).toBe("       #2  Backfill invoice totals  draft                        ○ planned  now");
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
  const columns = columnsOf(lines, new Map(), new Map(), 100);
  expect(text(lines.map((item) => itemLine(item, new Map(), new Map(), columns, now, 100, false)))[2]).toContain("◐ working  no PR yet");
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
  const telemetry = { kind: "runs", failing: [], rexFound: true, release: null } as const;
  const read = { at: now, now };
  expect(text(headerLines(work, telemetry, "/home", read, { width: 60, height: 24 })).slice(0, 2)).toEqual([" ◆ Lander                        ● telemetry live  read now", " 4 Issues  ○ 3 planned  ✓ 1 no QA rungs"]);
  expect(text(headerLines(work, telemetry, "/home", read, { width: 30, height: 24 }))[1]).toBe(" 4 Issues  ○ 3 planned");
});

const failing = {
  kind: "runs",
  failing: [
    { tracker: "linear", source: "PD", read: "options", problem: "Authentication required, not authenticated.", kind: "signIn", since: now - 12 * 60_000 },
    { tracker: "github", source: "GClunies/lander", read: "review queue", problem: "GitHub answered 401.", kind: "signIn", since: now - 3 * 60 * 60_000 },
    { tracker: "github", source: "acme/web", read: "PRs", problem: "the request failed: TypeError: Unable to connect. Is the computer able to access the url?", kind: "unavailable", since: now - 50_000 },
  ],
  rexFound: true,
  release: null,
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
  expect(text(headerLines(work, { kind: "runs", failing: [], rexFound: true, release: null }, "/home", { at: now, now }, { width: 80, height: 24 })).slice(2)).toEqual([""]);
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
  const one = { kind: "runs", failing: [failing.failing[2]], rexFound: true, release: null } as const;
  expect(summary(one, 6)).toEqual([" 1 read keeps failing. Run lander doctor to see each one."]);
  expect(summary(one, 9)).toHaveLength(3);
});

const noRex = " Telemetry cannot find rex, so it cannot start or resume agents.";

test("while telemetry runs and found no rex, the header shows that notice in the color bad first, before the reads that keep failing, and a telemetry that found rex shows none", () => {
  const header = (telemetry: TelemetryState, width = 80) => headerLines(work, telemetry, "/home", { at: now, now }, { width, height: 24 });
  const alone = header({ kind: "runs", failing: [], rexFound: false, release: null });
  expect(text(alone).slice(2)).toEqual([noRex, ""]);
  expect(alone[2]?.parts[1]?.color).toBe("bad");
  expect(text(header({ kind: "runs", failing: [], rexFound: false, release: null }, 40)).slice(2)).toEqual([" Telemetry cannot find rex, so it", " cannot start or resume agents.", ""]);
  const both = header({ ...failing, rexFound: false, release: null });
  expect(text(both).slice(2, -1)).toEqual([noRex, ...text(header(failing)).slice(2, -1)]);
  expect(both.slice(2, -1).map((shown) => shown.parts[1]?.color)).toEqual(Array(8).fill("bad"));
  expect(text(header({ kind: "runs", failing: [], rexFound: true, release: null })).slice(2)).toEqual([""]);
});

test("a newer release gives one line in the color accent after the notice of rex, with its version, its merged PRs, and the key u, wrapped to the width, and no release gives none", () => {
  const release = { version: "0.3.0", pullRequests: 4, binary: "https://example.invalid/b", checksum: "https://example.invalid/c" };
  const header = (telemetry: TelemetryState, width = 80) => headerLines(work, telemetry, "/home", { at: now, now }, { width, height: 24 });
  const offered = header({ kind: "runs", failing: [], rexFound: false, release });
  expect(text(offered).slice(2)).toEqual([noRex, " Lander 0.3.0 is out, with 4 merged PRs. Press u to upgrade.", ""]);
  expect(offered[3]?.parts[1]?.color).toBe("accent");
  expect(text(header({ kind: "runs", failing: [], rexFound: true, release: { ...release, pullRequests: 1 } }, 40)).slice(2)).toEqual([" Lander 0.3.0 is out, with 1 merged PR.", " Press u to upgrade.", ""]);
  expect(text(header({ kind: "runs", failing: [], rexFound: true, release: null })).slice(2)).toEqual([""]);
});

test("while u installs the release, its line says that Lander downloads it, and after a failure of that release it shows the failure on one line in the color bad", () => {
  const release = { version: "0.3.0", pullRequests: 4, binary: "https://example.invalid/b", checksum: "https://example.invalid/c" };
  const telemetry = { kind: "runs", failing: [], rexFound: true, release } as const;
  const header = (upgrade: Upgrade, width = 80) => headerLines(work, telemetry, "/home", { at: now, now }, { width, height: 24 }, upgrade);
  expect(text(header({ kind: "downloading", version: "0.3.0" })).slice(2)).toEqual([" Downloading Lander 0.3.0…", ""]);
  const failure = "Lander 0.3.0 did not install: its checksum does not match. The installed binary did not change.";
  const failed = header({ kind: "failed", version: "0.3.0", failure });
  expect(text(failed).slice(2)).toEqual([" Lander 0.3.0 did not install: its checksum does not match. The installed binar…", ""]);
  expect(failed[2]?.parts[1]?.color).toBe("bad");
  expect(text(header({ kind: "failed", version: "0.2.9", failure })).slice(2)).toEqual([" Lander 0.3.0 is out, with 4 merged PRs. Press u to upgrade.", ""]);
});

test("the notice of rex takes its lines of the third of the rows first, and the reads that keep failing take the rest, with at least one line", () => {
  const notices = (height: number) => text(headerLines(work, { ...failing, rexFound: false, release: null }, "/home", { at: now, now }, { width: 80, height })).slice(2, -1);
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
    "       #1  Add invoice export                            ◑ CI         waiting for check `test`  now",
    "       #2  Backfill invoice totals                       ◑ CI failed  check `test` failed       now",
  ]);
  expect(shown[3]?.parts.filter((part) => part.text.includes("◑") || part.text.includes("CI")).map((part) => part.color)).toEqual(["bad", "bad"]);
  expect(text(headerLines(ci, { kind: "runs", failing: [], rexFound: true, release: null }, "/home", { at: now, now }, { width: 100, height: 24 }))[1]).toBe(" 2 Issues  ◑ 1 CI  ◑ 1 CI failed");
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
  const detail = text(issueLines(first, long, { pullRequests: [], signals: [], status, approach: null }, [], [], needsYou.get(7), now, 60));
  expect(detail.slice(4, 10)).toEqual([
    " stage    ◑ CI failed",
    " reason   check `test` failed, check `lint` failed, check",
    "          `build` failed, check `e2e` waits",
    " status   Billing: In progress",
    "          Roadmap: no status",
    " agent    ◆ needs you · permission",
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
    const lines = text(issueLines(first, pane, { ...empty, approach: given }, [], [], needsYou.get(7), now, size));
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

test("a long Project title is cut so that the bar and the count fit, and a narrow board narrows the status before the title", () => {
  const lines = itemsOf(long, { closed: new Set(), filter: "", done: true });
  const at = (size: number) => text(lines.map((item) => itemLine(item, needsYou, new Map(), columnsOf(lines, needsYou, new Map(), size), now, size, false)));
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

const list = { mode: { kind: "list" }, notice: undefined, filter: "", done: false, selected: items.find((item) => item.kind === "issue") } as const;
/** The rule `size` wide with `keys` set into it at the right. */
const rule = (keys: string, size: number) => ` ${"─".repeat(size - 6 - keys.length)} ${keys} ──`;

test("the last line is a rule with the keys at the right, and keys that do not fit shrink to the help and the quit", () => {
  expect(text(bottomLines(bottomOf(list), 72))).toEqual([" ───────────── enter open  / filter  d show done  ? all keys  q quit ──"]);
  expect(text(bottomLines(bottomOf(list), 40))).toEqual([" ──────────────── ? all keys  q quit ──"]);
});

test("the keys of a Repo line name what enter does on it, the keys of the detail pane and the help name the wheel, and a narrow board shrinks the keys of each line and of the detail pane", () => {
  const repo = { kind: "repo", id: "repo:1", repo: "data", count: 4, done: 1, open: true } as const;
  const project = { kind: "project", id: "project:1:1", projectId: 1, repo: "data", title: "Billing", done: 0, total: 3, plan: null, open: true } as const;
  const detail = { ...list, mode: { kind: "detail", target: { kind: "issue", id: 1 }, offset: 0 } } as const;
  const help = { ...list, mode: { kind: "help", under: { kind: "list" }, offset: 0 } } as const;
  const views = [{ ...list, selected: repo }, { ...list, selected: { ...repo, open: false } }, { ...list, selected: project }, list, detail];
  expect(views.map((view) => text(bottomLines(bottomOf(view), 80)))).toEqual([
    [rule("enter close Repo  / filter  d show done  ? all keys  q quit", 80)],
    [rule("enter open Repo  / filter  d show done  ? all keys  q quit", 80)],
    [rule("enter open  / filter  d show done  ? all keys  q quit", 80)],
    [rule("enter open  / filter  d show done  ? all keys  q quit", 80)],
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
