import { expect, test } from "bun:test";
import { type Line, needsMarks } from "../../src/board/lines.ts";
import { lifecycleLines, type LifecycleRows } from "../../src/board/pane/lifecycle.ts";
import type { StoredIssue } from "../../src/core/sync/values.ts";
import type { IssueDetail } from "../../src/core/work.ts";

const minute = 60_000;
/** A time on 30 December 2026 in the time zone of the test, and a day later. */
const at = (hour: number, minutes: number, day = 30) => new Date(2026, 11, day, hour, minutes).getTime();
const now = at(12, 0, 31);

const values: StoredIssue["values"] = {
  title: "Add invoice export",
  body: "",
  state: "open",
  status: [{ project: null, option: null }],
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
};
const newest: NonNullable<IssueDetail["newest"]> = { number: 52, head_sha: "aaaaaaa111", merge_sha: null, base_branch: "main", ci: [], merge_runs: [], rungs: [], threads: 0, qa_at: null };
const merged: typeof newest = { ...newest, merge_sha: "ccccccc333" };
/** An Issue that agent 7 has since 30 December, 13:00. */
const detail: IssueDetail = {
  repo: "data",
  url: "https://github.com/acme/data/issues/14",
  stage: { kind: "started", reason: "the agent has opened no PR" },
  older_open: false,
  merge: null,
  agent_id: 7,
  pullRequests: [],
  blockers: [],
  newest: null,
  signals: [],
  started_at: at(13, 0),
  done_at: null,
  ended: undefined,
};
const climb = { pull_request_id: 1, commit: "ccccccc333", rung: { id: 3, name: "prod" } } as const;

type Given = { detail?: Partial<IssueDetail>; agent?: LifecycleRows["agent"] | null; state?: "open" | "closed" };
const works: LifecycleRows["agent"] = { state: { kind: "working" }, session: true, allDone: false };
const rowsOf = ({ detail: more = {}, agent = works, state = "open" }: Given): LifecycleRows => ({
  stored: { tracker: "github", source: "acme/data", values: { ...values, state } },
  detail: { ...detail, ...more },
  agent: agent ?? undefined,
});
const text = (lines: Line[]) => lines.map(({ parts }) => parts.map((part) => part.text).join("").trimEnd());
const unstarted: Given = { agent: null };
const noAgent = { agent_id: null, started_at: null } as const;

const goTo = "    t go to the agent tab";
const cases: [name: string, given: Given, line: string, sentence: string[]][] = [
  [
    "blocked",
    { ...unstarted, detail: { ...noAgent, blockers: ["#12", "#13"], stage: { kind: "blocked", blockers: ["#12", "#13"], reason: "blocked by #12, #13" } } },
    "  · Agent › · PR › · CI › · Review › · Merged › · QA › · Done  blocked",
    ["  ○ Blocked by #12 and #13. An agent can start when each one merges or closes."],
  ],
  [
    "blocked with an agent",
    { detail: { blockers: ["#12"], stage: { kind: "blocked", blockers: ["#12"], reason: "blocked by #12" } } },
    "  ✓ Agent › · PR › · CI › · Review › · Merged › · QA › · Done  blocked",
    ["  ○ Blocked by #12. No PR yet. Its agent runs.                t go to the agent tab"],
  ],
  [
    "ready",
    { ...unstarted, detail: { ...noAgent, stage: { kind: "ready", reason: "no agent yet" } } },
    "  · Agent › · PR › · CI › · Review › · Merged › · QA › · Done",
    ["  ◔ Ready. Nothing blocks it.                                 ⇧enter start an agent"],
  ],
  ["agent works", {}, "  ● Agent › · PR › · CI › · Review › · Merged › · QA › · Done", ["  ● No PR yet. The agent works.                               t go to the agent tab"]],
  [
    "conflict",
    { detail: { newest, stage: { kind: "conflict", pull_request_id: 1, base: "main", reason: "conflicts with main" } } },
    "  ✓ Agent › ✕ PR 52 › · CI › · Review › · Merged › · QA › · Done",
    ["  ✕ PR 52 conflicts with main. The agent updates the branch.  t go to the agent tab"],
  ],
  [
    "CI failed",
    { detail: { newest, stage: { kind: "ci", failed: true, reason: "check `test` failed" } } },
    "  ✓ Agent › ✓ PR 52 › ✕ CI › · Review › · Merged › · QA › · Done",
    ["  ✕ CI failed on PR 52: check `test` failed. The agent works on it.", goTo],
  ],
  [
    "in review",
    { detail: { newest, stage: { kind: "in-review", reason: "waiting for an answer to alice" } } },
    "  ✓ Agent › ✓ PR 52 › ✓ CI › ● Review › · Merged › · QA › · Done",
    ["  ● PR 52 is in review, waiting for an answer to alice. The agent answers.", goTo],
  ],
  [
    "needs you, stuck in review",
    { agent: { ...works, state: { kind: "needs_you", reason: "stuck" } }, detail: { newest, stage: { kind: "in-review", reason: "waiting for an answer to alice" } } },
    "  ✓ Agent › ✓ PR 52 › ✓ CI › ■ Review › · Merged › · QA › · Done",
    ["  ■ Needs you: the agent stopped. PR 52 is in review, waiting for an answer to", "    alice.                                                    t go to the agent tab"],
  ],
  [
    "needs you, a question about a failed run",
    { agent: { ...works, state: { kind: "needs_you", reason: "question" } }, detail: { newest, stage: { kind: "ci", failed: true, reason: "check `test` failed" } } },
    "  ✓ Agent › ✓ PR 52 › ? CI › · Review › · Merged › · QA › · Done",
    ["  ? Needs you: the agent asks a question. CI failed on PR 52: check `test` failed.", "    t answer in the agent tab"],
  ],
  [
    "mergeable",
    { detail: { newest, merge: "auto", stage: { kind: "mergeable", pull_request_id: 1, reason: "approved by alice" } } },
    "  ✓ Agent › ✓ PR 52 › ✓ CI › ✓ Review › ● Merged › · QA › · Done",
    ["  ● PR 52 is mergeable, approved by alice. The agent turns on auto-merge, and then", "    GitHub decides the merge.                                 t go to the agent tab"],
  ],
  [
    "mergeable, and the user merges",
    { detail: { newest, merge: "leave", stage: { kind: "mergeable", pull_request_id: 1, reason: "approved by alice" } } },
    "  ✓ Agent › ✓ PR 52 › ✓ CI › ✓ Review › ! Merged › · QA › · Done",
    ["  ! Needs you: merge PR 52 on GitHub. PR 52 is mergeable, approved by alice.", goTo],
  ],
  [
    "a run after the merge failed",
    {
      detail: {
        newest: { ...merged, merge_runs: [{ kind: "workflow", name: ".github/workflows/checks.yml", state: "passed" }, { kind: "workflow", name: ".github/workflows/release.yml", state: "failed" }] },
        stage: { kind: "merge-ci", failed: true, reason: "workflow `.github/workflows/release.yml` failed on the merge commit" },
      },
    },
    "  ✓ Agent › ✓ PR 52 › ✓ CI › ✓ Review › ✓ Merged › ✕ QA › · Done",
    ["  ✕ The release job failed on main after the merge. The agent works on it.", goTo],
  ],
  [
    "a promotion that waits for the yes",
    { detail: { newest: merged, stage: { kind: "qa-passed", rung: "staging", next: climb, waits: { kind: "yes" }, reason: "press y to allow the promotion to prod" } } },
    "  ✓ Agent › ✓ PR 52 › ✓ CI › ✓ Review › ✓ Merged › ! QA › · Done",
    ["  ! Needs you: press y on its line in the list to allow the promotion to prod. QA", "    passed on staging.                                        t go to the agent tab"],
  ],
  [
    "done",
    { ...unstarted, detail: { newest: merged, done_at: now - 3 * 60 * minute, stage: { kind: "no-qa-rungs", reason: "merged, and the Repo has no QA rungs" } } },
    "  ✓ Agent › ✓ PR 52 › ✓ CI › ✓ Review › ✓ Merged › ✓ QA › ✓ Done",
    ["  ✓ Done 3h ago. PR 52 merged, and the Repo has no QA rungs."],
  ],
  [
    "done, and the agent asks to end",
    { agent: { session: true, allDone: true, state: { kind: "needs_you", reason: "question" } }, detail: { newest: merged, done_at: now, stage: { kind: "landed", reason: "QA passed on prod" } } },
    "  ✓ Agent › ✓ PR 52 › ✓ CI › ✓ Review › ✓ Merged › ✓ QA › ✓ Done",
    ["  ? Needs you: the agent asks a question. Done now. PR 52 merged, and QA passed on", "    prod.                                                 t answer in the agent tab"],
  ],
  [
    "closed with no agent",
    { ...unstarted, detail: { ...noAgent, stage: null, merge: null, older_open: false } },
    "  · Agent › · PR › · CI › · Review › · Merged › · QA › · Done",
    ["  ⊘ Closed in GitHub with no agent."],
  ],
  [
    "closed after its agent ended",
    { ...unstarted, detail: { ...noAgent, stage: null, merge: null, older_open: false, ended: { reason: "closed", ended_at: now } } },
    "  · Agent › · PR › · CI › · Review › · Merged › · QA › · Done",
    ["  ⊘ Closed in GitHub. Its agent ended."],
  ],
  [
    "closed while its agent runs with no PR",
    { state: "closed" },
    "  ● Agent › · PR › · CI › · Review › · Merged › · QA › · Done",
    ["  ⊘ Closed in GitHub with no PR.                              t go to the agent tab"],
  ],
  [
    "in CI with an open blocker",
    { detail: { newest, blockers: ["#12"], stage: { kind: "ci", failed: false, reason: "waiting for CI: check `test` is running" } } },
    "  ✓ Agent › ✓ PR 52 › ● CI › · Review › · Merged › · QA › · Done  blocked",
    ["  ● CI runs on PR 52. The agent waits for it.                 t go to the agent tab"],
  ],
  [
    "behind a closed PR while an older PR is open",
    { detail: { newest, older_open: true, stage: { kind: "started", reason: "PR 52 closed with no merge" } } },
    "  ● Agent › · PR 52 › · CI › · Review › · Merged › · QA › · Done",
    ["  ● PR 52 closed with no merge. An older PR is still open.    t go to the agent tab"],
  ],
  [
    "of an agent with no tab",
    { ...unstarted },
    "  ○ Agent › · PR › · CI › · Review › · Merged › · QA › · Done",
    ["  ○ No PR yet. No agent runs on it."],
  ],
  [
    "of a lost agent with no session",
    { agent: { session: false, allDone: false, state: { kind: "needs_you", reason: "lost" } } },
    "  ■ Agent › · PR › · CI › · Review › · Merged › · QA › · Done".replace("■", needsMarks.lost.glyph),
    [`  ${needsMarks.lost.glyph} Needs you: Lander lost contact with the agent. No PR yet.`, "    t remove the agent, which has no session"],
  ],
  [
    "merged and can go to dev",
    { detail: { newest: merged, stage: { kind: "merged", next: { ...climb, rung: { id: 1, name: "dev" } }, waits: { kind: "agent" }, reason: "waiting for dev" } } },
    "  ✓ Agent › ✓ PR 52 › ✓ CI › ✓ Review › ✓ Merged › ● QA › · Done",
    ["  ● PR 52 merged, waiting for dev. The agent promotes it, and Lander tells it when", "    it is live.                                               t go to the agent tab"],
  ],
  [
    "waiting for the approval of its promotion PR",
    { detail: { newest: merged, stage: { kind: "merged", next: climb, waits: { kind: "approval", number: 60 }, reason: "waiting for an approval of promotion PR 60" } } },
    "  ✓ Agent › ✓ PR 52 › ✓ CI › ✓ Review › ✓ Merged › ! QA › · Done",
    ["  ! Needs you: approve promotion PR 60 to prod on GitHub. PR 52 merged.", goTo],
  ],
  [
    "done while its Project agent has other Issues",
    { detail: { newest: merged, done_at: now, stage: { kind: "landed", reason: "QA passed on prod" } } },
    "  ✓ Agent › ✓ PR 52 › ✓ CI › ✓ Review › ✓ Merged › ✓ QA › ✓ Done",
    ["  ✓ Done now. PR 52 merged, and QA passed on prod. The agent works on its other", "    Issues.                                                   t go to the agent tab"],
  ],
];

test.each(cases)("the folded Lifecycle gives the line and the sentence of an Issue that is %s", (_, given, strip, sentence) => {
  const { head, steps } = lifecycleLines(rowsOf(given), false, false, now, 84);
  expect(text(head).slice(1)).toEqual([strip, ...sentence]);
  expect(steps).toEqual([]);
});

test("the line of the steps with a PR of six digits and the marker of a blocker fits in 84 columns", () => {
  const given: Given = { detail: { newest: { ...newest, number: 123456 }, blockers: ["#12"], stage: { kind: "ci", failed: true, reason: "check `test` failed" } } };
  expect(text(lifecycleLines(rowsOf(given), false, false, now, 84).head)[1]).toBe("  ✓ Agent › ✓ PR 123456 › ✕ CI › · Review › · Merged › · QA › · Done  blocked");
});

/** One signal of each step, and two more of a check, in the order that telemetry saw them. */
const signals: IssueDetail["signals"] = [
  { step: "opened", observed_at: at(9, 5), fact: "#14 is open", url: "" },
  { step: "ready", observed_at: at(9, 30), fact: "#12 blocks #14", url: "" },
  { step: "pr", observed_at: at(13, 39), fact: "PR 52 is open, with the head commit aaaaaaa", url: "" },
  { step: "ci", observed_at: at(13, 40), fact: "check `checks` is queued on PR 52", url: "" },
  { step: "review", observed_at: at(14, 10), fact: "alice commented in a review thread on PR 52", url: "" },
  { step: "ci", observed_at: at(23, 51), fact: "check `checks` passed on PR 52", url: "" },
  { step: "merged", observed_at: at(0, 2, 31), fact: "PR 52 merged as ccccccc", url: "" },
  { step: "qa", observed_at: at(0, 9, 31), fact: "check `release` failed on the merge commit ccccccc of PR 52", url: "" },
];
const failedRun: Given = {
  detail: {
    signals,
    newest: { ...merged, threads: 1, ci: [{ kind: "check", name: "checks", state: "passed" }, { kind: "check", name: "title", state: "passed" }], merge_runs: [{ kind: "workflow", name: "checks.yml", state: "passed" }, { kind: "workflow", name: "release.yml", state: "failed" }] },
    stage: { kind: "merge-ci", failed: true, reason: "workflow `release.yml` failed on the merge commit" },
  },
};

test("the open Lifecycle gives each step with its time and its summary, and each signal one time under its step, oldest first, with the date where the day changes", () => {
  const { head, steps } = lifecycleLines(rowsOf(failedRun), true, true, now, 84);
  expect(text(head)[0]).toBe("› ▾ Lifecycle                                             8 of 10 steps · 8 signals");
  expect(text(steps)).toEqual([
    "",
    "  ✓ Opened      Dec 30 09:05  in GitHub, acme/data",
    "                       09:05  #14 is open",
    "  ✓ Ready              09:30  nothing blocks it",
    "                       09:30  #12 blocks #14",
    "  ✓ Agent              13:00  the agent started",
    "  ✓ PR 52              13:39  head commit aaaaaaa",
    "                       13:39  PR 52 is open, with the head commit aaaaaaa",
    "  ✓ CI                 23:51  checks and title passed",
    "                       13:40  check `checks` is queued on PR 52",
    "                       23:51  check `checks` passed on PR 52",
    "  ✓ Review             14:10  1 review thread",
    "                       14:10  alice commented in a review thread on PR 52",
    "  ✓ Merged      Dec 31 00:02  ccccccc is on main",
    "                       00:02  PR 52 merged as ccccccc",
    "  ✕ QA                 00:09  checks ✓ · release ✕",
    "                       00:09  check `release` failed on the merge commit ccccccc of",
    "                              PR 52",
    "  ○ Done",
    "  ○ Agent ended",
  ]);
});

test("the signals of a step that a fix PR has not reached again still show under it, with no time and no summary of the step", () => {
  const { steps } = lifecycleLines(rowsOf({ detail: { signals, newest: { ...newest, number: 60 }, stage: { kind: "ci", failed: false, reason: "waiting for CI: check `checks` is running" } } }), true, false, now, 84);
  const shown = text(steps);
  expect(shown.slice(shown.indexOf("  ○ Merged"), shown.indexOf("  ○ Done"))).toEqual([
    "  ○ Merged",
    "                Dec 31 00:02  PR 52 merged as ccccccc",
    "  ○ QA",
    "                       00:09  check `release` failed on the merge commit ccccccc of",
    "                              PR 52",
  ]);
  for (const { fact } of signals) expect(shown.join(" ").replace(/\s+/g, " ").split(fact)).toHaveLength(2);
});

/** The line of a step of the open Lifecycle, with one space between its parts. */
const stepLine = (given: Given, name: string) =>
  text(lifecycleLines(rowsOf(given), true, false, now, 120).steps)
    .map((line) => line.replace(/ +/g, " ").trim())
    .find((line) => line.slice(2).startsWith(name));

test("CI names each required check that has not started, QA shows each rung with the time of its newest QA report, and an end by hand shows under Agent ended", () => {
  const ci: Given = { detail: { newest: { ...newest, ci: [{ kind: "check", name: "title", state: "missing" }, { kind: "check", name: "test", state: "passed" }] }, stage: { kind: "ci", failed: false, reason: "waiting for CI: check `title` has not started" } } };
  expect(stepLine(ci, "CI")).toBe("● CI title not started, test passed");
  const rungs: NonNullable<IssueDetail["newest"]>["rungs"] = [{ kind: "rung", name: "dev", state: "passed" }, { kind: "rung", name: "prod", state: "running" }];
  const qa: Given = {
    detail: {
      newest: { ...merged, merge_runs: [{ kind: "workflow", name: "release.yml", state: "passed" }], rungs, qa_at: at(9, 30, 31) },
      signals: [{ step: "qa", observed_at: at(9, 0, 31), fact: "ccccccc is live on dev", url: "" }],
      stage: { kind: "qa", rung: "prod", climb, reason: "live on prod, waiting for the QA report" },
    },
  };
  expect(stepLine(qa, "QA")).toBe("● QA Dec 31 09:30 release ✓ · dev ✓ · prod ◑");
  expect(stepLine({ agent: null, detail: { ...noAgent, stage: { kind: "ready", reason: "no agent yet" }, ended: { reason: "by_hand", ended_at: at(11, 0, 31) } } }, "Agent ended")).toBe("✓ Agent ended Dec 31 11:00 you ended it");
});
