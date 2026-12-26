import { describe, expect, test } from "bun:test";
import * as fc from "fast-check";
import { type MergeVerdict, type WorkRows, type PullRequestRow, type QaRunRow, type UnstartedRows } from "../../src/core/rows.ts";
import { olderPullRequestOpen, stage, type Stage } from "../../src/core/stage.ts";
import { workRows } from "./fixtures.ts";

const stages = ["ready", "blocked", "started", "conflict", "behind", "ci", "in-review", "mergeable", "merged", "qa-passed", "qa", "qa-check", "qa-failed", "landed", "no-qa-rungs"];
const afterTheMerge = ["merged", "qa-passed", "qa", "qa-check", "qa-failed", "landed", "no-qa-rungs"];

const none: WorkRows = {
  rungs: [],
  pullRequests: [],
  checkRuns: [],
  requiredChecks: [],
  workflowRuns: [],
  reviews: [],
  threads: [],
  threadComments: [],
  deployments: [],
  qaRuns: [],
  blockers: [],
};
const dev = { id: 1, name: "dev" } as const;
const prod = { id: 2, name: "prod" } as const;
const open = { id: 1, number: 12, opened_at: 1, head_sha: "h1", head_committed_at: 10, state: "open", merge_sha: null, base_branch: "main", merge_verdict: null } satisfies PullRequestRow;
const mergeable = (reason: string, pull_request_id = 1): Stage => ({ kind: "mergeable", pull_request_id, reason });
const passed = (name: string) => ({ pull_request_id: 1, commit_sha: "h1", name, state: "passed" as const });
/** An open thread of Greptile on PR 12, with a comment at the time 20, and the comments of the agent at the given times. */
const botThread = (...agent: number[]): Pick<WorkRows, "threads" | "threadComments"> => ({
  threads: [{ id: 1, pull_request_id: 1, resolved: 0 }],
  threadComments: [
    { thread_id: 1, author: "greptile-apps[bot]", agent_id: null, posted_at: 20 },
    ...agent.map((posted_at) => ({ thread_id: 1, author: "GClunies", agent_id: 1, posted_at })),
  ],
});
const merged: PullRequestRow = { ...open, state: "merged", merge_sha: "m1" };
const climbing: WorkRows = { ...none, rungs: [dev, prod], pullRequests: [merged] };
const liveOnDev: WorkRows = { ...climbing, deployments: [{ rung_id: 1, commit_sha: "m1" }] };
/** The QA report of the merge commit m1 on the rung, with no QA check unless `more` gives one. Its ID is the ID of the rung. */
const report = (rung_id: number, result: QaRunRow["result"], more: Partial<QaRunRow> = {}): QaRunRow => ({ id: rung_id, rung_id, commit_sha: "m1", result, qa_check: null, check: null, ...more });
/** A passing report on dev whose QA check ended so. */
const checkedOnDev = (check: QaRunRow["check"]): WorkRows => ({ ...liveOnDev, qaRuns: [report(1, "pass", { qa_check: "./check.sh", check })] });
const passedOnDev: WorkRows = { ...liveOnDev, qaRuns: [report(1, "pass")] };
const liveOnProd: WorkRows = { ...passedOnDev, deployments: [...passedOnDev.deployments, { rung_id: 2, commit_sha: "m1" }] };
/** The merge commit of PR 12 climbs to the rung next. */
const toDev = { pull_request_id: 1, commit: "m1", rung: dev };
const toProd = { pull_request_id: 1, commit: "m1", rung: prod };

const examples: [string, WorkRows | UnstartedRows, Stage][] = [
  ["an Issue that no agent has", { blockers: [] }, { kind: "ready", reason: "no agent yet" }],
  [
    "an Issue that no agent has, with an open blocker",
    { blockers: [{ issue: { id: 2, key: "#2", state: "open" }, pullRequests: [] }] },
    { kind: "blocked", blockers: ["#2"], reason: "blocked by #2" },
  ],
  [
    "an Issue that no agent has, with open blockers, which come oldest first, and a closed blocker",
    {
      blockers: [
        { issue: { id: 4, key: "#4", state: "open" }, pullRequests: [] },
        { issue: { id: 3, key: "#3", state: "closed" }, pullRequests: [] },
        { issue: { id: 2, key: "#2", state: "open" }, pullRequests: [open] },
      ],
    },
    { kind: "blocked", blockers: ["#2", "#4"], reason: "blocked by #2, #4" },
  ],
  [
    "an open blocker with no merged PR",
    { ...none, blockers: [{ issue: { id: 2, key: "#2", state: "open" }, pullRequests: [open] }] },
    { kind: "blocked", blockers: ["#2"], reason: "blocked by #2" },
  ],
  ["no PR", none, { kind: "started", reason: "the agent has opened no PR" }],
  [
    "a blocker with a merged PR",
    { ...none, blockers: [{ issue: { id: 2, key: "#2", state: "open" }, pullRequests: [merged] }] },
    { kind: "started", reason: "the agent has opened no PR" },
  ],
  [
    "a closed blocker",
    { ...none, blockers: [{ issue: { id: 2, key: "#2", state: "closed" }, pullRequests: [] }] },
    { kind: "started", reason: "the agent has opened no PR" },
  ],
  [
    "a PR closed with no merge",
    { ...none, pullRequests: [{ ...open, state: "closed" }] },
    { kind: "started", reason: "PR 12 closed with no merge" },
  ],
  [
    "a newest PR closed with no merge, and an older PR that is open",
    { ...none, pullRequests: [open, { ...open, id: 2, number: 13, opened_at: 2, state: "closed" }] },
    { kind: "started", reason: "PR 13 closed with no merge" },
  ],
  [
    "a running check on the head commit",
    { ...none, pullRequests: [open], checkRuns: [{ pull_request_id: 1, commit_sha: "h1", name: "test", state: "running" }] },
    { kind: "ci", failed: false, reason: "waiting for CI: check `test` is running" },
  ],
  [
    "a failed check and a running check",
    {
      ...none,
      pullRequests: [open],
      checkRuns: [
        { pull_request_id: 1, commit_sha: "h1", name: "test", state: "running" },
        { pull_request_id: 1, commit_sha: "h1", name: "lint", state: "failed" },
      ],
    },
    { kind: "ci", failed: true, reason: "check `lint` failed" },
  ],
  [
    "a failed check on an earlier commit only",
    { ...none, pullRequests: [open], checkRuns: [{ pull_request_id: 1, commit_sha: "h0", name: "test", state: "failed" }] },
    mergeable("waiting for a review"),
  ],
  [
    "a required check with no run on the head commit, and a thread of a bot that the agent replied to",
    { ...none, pullRequests: [open], requiredChecks: [{ pull_request_id: 1, name: "test" }], checkRuns: [passed("lint")], ...botThread(21) },
    { kind: "ci", failed: false, reason: "waiting for CI: check `test` has not started" },
  ],
  [
    "a passed required check and a failed check that GitHub does not require",
    {
      ...none,
      pullRequests: [open],
      requiredChecks: [{ pull_request_id: 1, name: "test" }],
      checkRuns: [passed("test"), { pull_request_id: 1, commit_sha: "h1", name: "size", state: "failed" }],
    },
    mergeable("waiting for a review"),
  ],
  ["no required check, and no run on the head commit", { ...none, pullRequests: [open] }, mergeable("waiting for a review")],
  [
    "no required check, and a workflow run of the head commit that is queued",
    { ...none, pullRequests: [open], checkRuns: [passed("lint")], workflowRuns: [{ pull_request_id: 1, workflow: ".github/workflows/ci.yml", state: "queued" }] },
    { kind: "ci", failed: false, reason: "waiting for CI: workflow `.github/workflows/ci.yml` is queued" },
  ],
  ["a thread of a bot with no answer", { ...none, pullRequests: [open], ...botThread() }, { kind: "in-review", reason: "waiting for an answer to greptile-apps[bot]" }],
  ["a thread of a bot that the agent replied to", { ...none, pullRequests: [open], ...botThread(21) }, mergeable("waiting for a review")],
  ["a thread of a bot with a push after it", { ...none, pullRequests: [{ ...open, head_committed_at: 30 }], ...botThread() }, mergeable("waiting for a review")],
  [
    "a thread of a bot with a reply of the agent before its last comment",
    { ...none, pullRequests: [open], ...botThread(15) },
    { kind: "in-review", reason: "waiting for an answer to greptile-apps[bot]" },
  ],
  ["a resolved thread with no answer", { ...none, pullRequests: [open], threads: [{ id: 1, pull_request_id: 1, resolved: 1 }], threadComments: botThread().threadComments }, mergeable("waiting for a review")],
  [
    "a change request and an approval",
    {
      ...none,
      pullRequests: [open],
      reviews: [
        { id: 1, pull_request_id: 1, author: "alice", state: "approved", submitted_at: 1 },
        { id: 2, pull_request_id: 1, author: "bob", state: "changes_requested", submitted_at: 2 },
      ],
    },
    mergeable("changes requested by bob"),
  ],
  [
    "a change request that its author then approved",
    {
      ...none,
      pullRequests: [open],
      reviews: [
        { id: 1, pull_request_id: 1, author: "bob", state: "changes_requested", submitted_at: 1 },
        { id: 2, pull_request_id: 1, author: "bob", state: "commented", submitted_at: 2 },
        { id: 3, pull_request_id: 1, author: "bob", state: "approved", submitted_at: 3 },
      ],
    },
    mergeable("approved by bob"),
  ],
  [
    "a dismissed approval",
    {
      ...none,
      pullRequests: [open],
      reviews: [
        { id: 1, pull_request_id: 1, author: "alice", state: "approved", submitted_at: 1 },
        { id: 2, pull_request_id: 1, author: "alice", state: "dismissed", submitted_at: 2 },
      ],
    },
    mergeable("waiting for a review"),
  ],
  [
    "a PR that conflicts with its base branch, also when CI passed and each thread has an answer",
    { ...none, pullRequests: [{ ...open, base_branch: "develop", merge_verdict: "conflict" }], checkRuns: [passed("test")], ...botThread(21) },
    { kind: "conflict", pull_request_id: 1, base: "develop", reason: "conflicts with develop" },
  ],
  [
    "a PR behind its base branch in a Repo that requires an up-to-date branch, also when CI passed and each thread has an answer",
    { ...none, pullRequests: [{ ...open, base_branch: "develop", merge_verdict: "behind" }], checkRuns: [passed("test")], ...botThread(21) },
    { kind: "behind", pull_request_id: 1, base: "develop", reason: "behind develop, and the Repo requires an up-to-date branch" },
  ],
  [
    "a PR with a conflict and a failed check",
    { ...none, pullRequests: [{ ...open, merge_verdict: "conflict" }], checkRuns: [{ pull_request_id: 1, commit_sha: "h1", name: "test", state: "failed" }] },
    { kind: "conflict", pull_request_id: 1, base: "main", reason: "conflicts with main" },
  ],
  ["a PR that GitHub can merge with its base branch", { ...none, pullRequests: [{ ...open, merge_verdict: "clear" }], checkRuns: [passed("test")] }, mergeable("waiting for a review")],
  [
    "a PR that GitHub can merge with its base branch, with a running check",
    { ...none, pullRequests: [{ ...open, merge_verdict: "clear" }], checkRuns: [{ pull_request_id: 1, commit_sha: "h1", name: "test", state: "running" }] },
    { kind: "ci", failed: false, reason: "waiting for CI: check `test` is running" },
  ],
  [
    "an older open PR that conflicts, and a newest PR that is open",
    { ...none, pullRequests: [{ ...open, merge_verdict: "conflict" }, { ...open, id: 2, number: 13, opened_at: 2 }] },
    mergeable("waiting for a review", 2),
  ],
  [
    "a merged PR whose last verdict was a conflict",
    { ...none, pullRequests: [{ ...merged, base_branch: "main", merge_verdict: "conflict" }] },
    { kind: "no-qa-rungs", reason: "merged, and the Repo has no QA rungs" },
  ],
  ["a merge that is on no rung", climbing, { kind: "merged", next: toDev, reason: "waiting for dev" }],
  [
    "a deployment of an earlier commit",
    { ...climbing, deployments: [{ rung_id: 1, commit_sha: "m0" }] },
    { kind: "merged", next: toDev, reason: "waiting for dev" },
  ],
  ["a merge commit live on dev", liveOnDev, { kind: "qa", rung: "dev", climb: toDev, reason: "live on dev, waiting for the QA report" }],
  [
    "a QA failure on dev",
    { ...liveOnDev, qaRuns: [report(1, "fail")] },
    { kind: "qa-failed", rung: "dev", reason: "QA failed on dev, waiting for a fix PR" },
  ],
  [
    "a QA pass on dev whose QA check has not run",
    checkedOnDev(null),
    { kind: "qa-check", rung: "dev", climb: toDev, check: { qa_run_id: 1, command: "./check.sh" }, reason: "QA passed on dev, waiting for the QA check" },
  ],
  ["a QA pass on dev whose QA check exited with 0", checkedOnDev({ exit_code: 0, failure: null }), { kind: "qa-passed", rung: "dev", next: toProd, reason: "QA passed on dev, waiting for prod" }],
  [
    "a QA pass on dev whose QA check exited with 2",
    checkedOnDev({ exit_code: 2, failure: null }),
    { kind: "qa-failed", rung: "dev", reason: "the QA check failed on dev with exit code 2, waiting for a fix PR" },
  ],
  ["a QA pass on dev whose QA check timed out", checkedOnDev({ exit_code: null, failure: "timeout" }), { kind: "qa-failed", rung: "dev", reason: "the QA check timed out on dev, waiting for a fix PR" }],
  [
    "a QA pass on dev whose QA check could not start",
    checkedOnDev({ exit_code: null, failure: "launch" }),
    { kind: "qa-failed", rung: "dev", reason: "the QA check could not start on dev, waiting for a fix PR" },
  ],
  [
    "a QA failure on dev whose QA check exited with 0",
    { ...liveOnDev, qaRuns: [report(1, "fail", { qa_check: "./check.sh", check: { exit_code: 0, failure: null } })] },
    { kind: "qa-failed", rung: "dev", reason: "QA failed on dev, waiting for a fix PR" },
  ],
  [
    "a QA check that exited with 0 for an earlier commit on dev",
    { ...liveOnDev, qaRuns: [report(1, "pass", { id: 7, commit_sha: "m0", qa_check: "./check.sh", check: { exit_code: 0, failure: null } }), report(1, "pass", { qa_check: "./check.sh" })] },
    { kind: "qa-check", rung: "dev", climb: toDev, check: { qa_run_id: 1, command: "./check.sh" }, reason: "QA passed on dev, waiting for the QA check" },
  ],
  [
    "a QA check that exited with 0 on dev, and a QA pass on prod whose QA check has not run",
    { ...liveOnProd, qaRuns: [report(1, "pass", { qa_check: "./check.sh", check: { exit_code: 0, failure: null } }), report(2, "pass", { qa_check: "./check-prod.sh" })] },
    { kind: "qa-check", rung: "prod", climb: toProd, check: { qa_run_id: 2, command: "./check-prod.sh" }, reason: "QA passed on prod, waiting for the QA check" },
  ],
  [
    "a merged fix PR after a failed QA check",
    { ...checkedOnDev({ exit_code: 2, failure: null }), pullRequests: [merged, { ...merged, id: 2, number: 13, opened_at: 2, merge_sha: "f1" }] },
    { kind: "merged", next: { pull_request_id: 2, commit: "f1", rung: dev }, reason: "waiting for dev" },
  ],
  ["a QA pass on dev", passedOnDev, { kind: "qa-passed", rung: "dev", next: toProd, reason: "QA passed on dev, waiting for prod" }],
  ["a merge commit live on prod", liveOnProd, { kind: "qa", rung: "prod", climb: toProd, reason: "live on prod, waiting for the QA report" }],
  [
    "a QA pass on each rung",
    { ...liveOnProd, qaRuns: [...liveOnProd.qaRuns, report(2, "pass")] },
    { kind: "landed", reason: "QA passed on prod" },
  ],
  [
    "a QA pass on each rung, and a failed check of the merge commit",
    {
      ...liveOnProd,
      qaRuns: [...liveOnProd.qaRuns, report(2, "pass")],
      checkRuns: [{ pull_request_id: 1, commit_sha: "m1", name: "test", state: "failed" }],
    },
    { kind: "landed", reason: "QA passed on prod" },
  ],
  [
    "a QA pass on prod only",
    {
      ...climbing,
      deployments: [{ rung_id: 2, commit_sha: "m1" }],
      qaRuns: [report(2, "pass")],
    },
    { kind: "merged", next: toDev, reason: "waiting for dev" },
  ],
  [
    "a fix PR after a QA failure",
    {
      ...liveOnDev,
      pullRequests: [merged, { ...open, id: 2, number: 13, opened_at: 2 }],
      qaRuns: [report(1, "fail")],
    },
    mergeable("waiting for a review", 2),
  ],
  ["a merge in a Repo with no rungs", { ...none, pullRequests: [merged] }, { kind: "no-qa-rungs", reason: "merged, and the Repo has no QA rungs" }],
];

describe("stage", () => {
  test.each(examples)("%s", (_, rows, expected) => {
    expect(stage(rows)).toEqual(expected);
  });

  test("only a merge from GitHub moves an Issue or request to merged: an open newest PR gives conflict, behind, CI, in review, or mergeable", () => {
    fc.assert(
      fc.property(workRows, (rows) => {
        const newest = rows.pullRequests.toSorted((a, b) => b.opened_at - a.opened_at || b.id - a.id)[0];
        const result = stage(rows);
        if (afterTheMerge.includes(result.kind)) expect(newest?.state).toBe("merged");
        if (newest?.state === "open") expect(["conflict", "behind", "ci", "in-review", "mergeable"]).toContain(result.kind);
      }),
      { numRuns: 1000 },
    );
  });

  test("the last verdict of GitHub on an open newest PR decides conflict and behind before CI and the threads, and the verdict clear gives the stage of a PR with no verdict", () => {
    fc.assert(
      fc.property(
        workRows.filter((rows) => rows.pullRequests.toSorted((a, b) => b.opened_at - a.opened_at || b.id - a.id)[0]?.state === "open"),
        (rows) => {
          const newest = rows.pullRequests.toSorted((a, b) => b.opened_at - a.opened_at || b.id - a.id)[0];
          if (newest === undefined) throw new Error("the filter gives only rows with an open newest PR");
          const withVerdict = (merge_verdict: MergeVerdict | null): WorkRows => ({
            ...rows,
            pullRequests: rows.pullRequests.map((p) => (p === newest ? { ...p, base_branch: "develop", merge_verdict } : p)),
          });
          expect(stage(withVerdict("conflict"))).toEqual({ kind: "conflict", pull_request_id: newest.id, base: "develop", reason: "conflicts with develop" });
          expect(stage(withVerdict("behind"))).toEqual({ kind: "behind", pull_request_id: newest.id, base: "develop", reason: "behind develop, and the Repo requires an up-to-date branch" });
          const today = stage(withVerdict(null));
          expect(["ci", "in-review", "mergeable"]).toContain(today.kind);
          expect(stage(withVerdict("clear"))).toEqual(today);
        },
      ),
      { numRuns: 1000 },
    );
  });

  test("a new comment of a bot in a thread of a mergeable PR stops the merge, and a reply of the agent or a push clears it", () => {
    fc.assert(
      fc.property(
        workRows.filter((rows) => stage(rows).kind === "mergeable"),
        (rows) => {
          const before = stage(rows);
          if (before.kind !== "mergeable") throw new Error("the filter gives only mergeable rows");
          const id = before.pull_request_id;
          const later = 1 + Math.max(...rows.pullRequests.map((p) => p.head_committed_at), ...rows.threadComments.map((c) => c.posted_at));
          const thread = { id: 99, pull_request_id: id, resolved: 0 as const };
          const bot = { thread_id: 99, author: "copilot[bot]", agent_id: null, posted_at: later };
          const commented = { ...rows, threads: [...rows.threads, thread], threadComments: [...rows.threadComments, bot] };
          expect(stage(commented)).toEqual({ kind: "in-review", reason: "waiting for an answer to copilot[bot]" });
          const reply = { thread_id: 99, author: "GClunies", agent_id: 1, posted_at: later + 1 };
          expect(stage({ ...commented, threadComments: [...commented.threadComments, reply] })).toEqual(before);
          const pushed = commented.pullRequests.map((p) => (p.id === id ? { ...p, head_committed_at: later + 1 } : p));
          expect(stage({ ...commented, pullRequests: pushed })).toEqual(before);
        },
      ),
      { numRuns: 300 },
    );
  });

  test("the examples reach each stage", () => {
    expect(new Set<string>(examples.map(([, , expected]) => expected.kind))).toEqual(new Set(stages));
  });

  test("the function is total: each set of rows gives a stage and a reason", () => {
    fc.assert(
      fc.property(workRows, (rows) => {
        const result = stage(rows);
        expect(stages).toContain(result.kind);
        expect(result.reason).not.toBe("");
      }),
      { numRuns: 1000 },
    );
  });

  test("an Issue that no agent has is ready or blocked, and its blockers block it as they block an Issue that has an agent and no PR", () => {
    fc.assert(
      fc.property(workRows, ({ blockers }) => {
        const unstarted = stage({ blockers });
        const withNoPullRequest = stage({ ...none, blockers });
        expect(unstarted).toEqual(withNoPullRequest.kind === "blocked" ? withNoPullRequest : { kind: "ready", reason: "no agent yet" });
      }),
      { numRuns: 1000 },
    );
  });

  test("the same rows, in any order, give the same stage, and the same answer to whether an older PR is open", () => {
    const permutation = <T>(list: T[]) => fc.shuffledSubarray(list, { minLength: list.length });
    const shuffled = workRows.chain((rows) =>
      fc.record({
        rows: fc.constant(rows),
        again: fc.record({
          rungs: permutation(rows.rungs),
          pullRequests: permutation(rows.pullRequests),
          checkRuns: permutation(rows.checkRuns),
          requiredChecks: permutation(rows.requiredChecks),
          workflowRuns: permutation(rows.workflowRuns),
          reviews: permutation(rows.reviews),
          threads: permutation(rows.threads),
          threadComments: permutation(rows.threadComments),
          deployments: permutation(rows.deployments),
          qaRuns: permutation(rows.qaRuns),
          blockers: permutation(rows.blockers),
        }),
      }),
    );
    fc.assert(
      fc.property(shuffled, ({ rows, again }) => {
        expect(stage(again)).toEqual(stage(rows));
        expect(olderPullRequestOpen(again.pullRequests)).toBe(olderPullRequestOpen(rows.pullRequests));
      }),
      { numRuns: 1000 },
    );
  });

  test("an Issue or request is landed only if QA passed on each rung, the last one included, for the commit that is live there, and each QA check of those reports exited with 0", () => {
    let landed = 0;
    fc.assert(
      fc.property(workRows, (rows) => {
        if (stage(rows).kind !== "landed") return;
        landed++;
        const commit = rows.pullRequests.toSorted((a, b) => b.opened_at - a.opened_at || b.id - a.id)[0]?.merge_sha;
        if (typeof commit !== "string") throw new Error("an Issue or request landed, and its newest PR has no merge commit");
        expect(rows.rungs.length).toBeGreaterThan(0);
        for (const rung of rows.rungs) {
          expect(rows.deployments).toContainEqual({ rung_id: rung.id, commit_sha: commit });
          const qa = rows.qaRuns.find((q) => q.rung_id === rung.id && q.commit_sha === commit);
          expect(qa?.result).toBe("pass");
          if (qa?.qa_check !== null) expect(qa?.check).toEqual({ exit_code: 0, failure: null });
        }
      }),
      { numRuns: 1000 },
    );
    expect(landed).toBeGreaterThan(0);
  });

  test("a new fix PR moves the Issue or request back before the first rung", () => {
    const fix = fc.oneof(
      fc.record({ state: fc.constantFrom("open", "closed"), merge_sha: fc.constant(null) }),
      fc.record({ state: fc.constantFrom("merged"), merge_sha: fc.constant("f1") }),
    );
    const beforeTheFirstRung = ["started", "conflict", "behind", "ci", "in-review", "mergeable", "merged", "no-qa-rungs"];
    fc.assert(
      fc.property(
        workRows.filter((rows) => rows.pullRequests.length > 0),
        fix,
        (rows, state) => {
          const id = Math.max(...rows.pullRequests.map((p) => p.id)) + 1;
          const openedAt = Math.max(...rows.pullRequests.map((p) => p.opened_at)) + 1;
          const fixPullRequest: PullRequestRow = { id, number: id, opened_at: openedAt, head_sha: "f0", head_committed_at: 0, base_branch: "main", merge_verdict: null, ...state };
          expect(beforeTheFirstRung).toContain(stage({ ...rows, pullRequests: [...rows.pullRequests, fixPullRequest] }).kind);
        },
      ),
      { numRuns: 1000 },
    );
  });
});

describe("olderPullRequestOpen", () => {
  const closed: PullRequestRow = { ...open, state: "closed" };
  const newer = { id: 2, number: 13, opened_at: 2 };
  test.each<[string, PullRequestRow[], boolean]>([
    ["no PR", [], false],
    ["only the newest PR open", [open], false],
    ["an older PR closed and the newest PR open", [closed, { ...open, ...newer }], false],
    ["an older PR open and the newest PR closed with no merge", [open, { ...closed, ...newer }], true],
    ["an older PR open and the newest PR merged", [open, { ...merged, ...newer }], true],
    ["an older PR merged and the newest PR open", [merged, { ...open, ...newer }], false],
  ])("%s", (_, pullRequests, expected) => {
    expect(olderPullRequestOpen(pullRequests)).toBe(expected);
  });
});
