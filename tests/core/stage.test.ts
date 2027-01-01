import { describe, expect, test } from "bun:test";
import * as fc from "fast-check";
import type { MergeVerdict, PullRequestRow, WorkRows } from "../../src/core/rows.ts";
import { olderPullRequestOpen, stage } from "../../src/core/stage.ts";
import { workRows } from "./fixtures.ts";
import { examples, merged, none, open } from "./stage-examples.ts";

const stages = ["ready", "blocked", "started", "conflict", "behind", "ci", "in-review", "mergeable", "merge-ci", "merged", "qa-passed", "qa", "qa-check", "qa-failed", "landed", "no-qa-rungs"];
const afterTheMerge = ["merge-ci", "merged", "qa-passed", "qa", "qa-check", "qa-failed", "landed", "no-qa-rungs"];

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
          mergeRuns: permutation(rows.mergeRuns),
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

  test("after the merge, a failed push run of the merge commit of the newest PR decides the stage, and a push run that waits or a set of runs that telemetry has not read holds back only the final stages", () => {
    const seen = { failed: 0, held: 0, final: 0, climbing: 0 };
    fc.assert(
      fc.property(workRows, (rows) => {
        const newest = rows.pullRequests.toSorted((a, b) => b.opened_at - a.opened_at || b.id - a.id)[0];
        if (newest?.state !== "merged") return;
        const states = rows.mergeRuns.filter((run) => run.pull_request_id === newest.id).map((run) => run.state);
        const result = stage(rows);
        // The climb alone: the same rows, with each run of the merge passed and read.
        const climb = stage({ ...rows, mergeRuns: [], pullRequests: rows.pullRequests.map((p) => (p === newest ? { ...newest, push_runs_read: 1 } : p)) });
        if (states.includes("failed")) {
          seen.failed++;
          expect(result).toMatchObject({ kind: "merge-ci", failed: true });
        } else if (climb.kind !== "landed" && climb.kind !== "no-qa-rungs") {
          seen.climbing++;
          expect(result).toEqual(climb);
        } else if (newest.push_runs_read === 0 || states.some((state) => state !== "passed")) {
          seen.held++;
          expect(result).toMatchObject({ kind: "merge-ci", failed: false });
        } else {
          seen.final++;
          expect(result).toEqual(climb);
        }
      }),
      { numRuns: 2000 },
    );
    expect(Object.values(seen).every((count) => count > 0)).toBe(true);
  });

  test("a new fix PR moves the Issue or request back before the first rung", () => {
    const fix = fc.oneof(
      fc.record({ state: fc.constantFrom("open", "closed"), merge_sha: fc.constant(null) }),
      fc.record({ state: fc.constantFrom("merged"), merge_sha: fc.constant("f1"), push_runs_read: fc.constantFrom(0, 1) }),
    );
    const beforeTheFirstRung = ["started", "conflict", "behind", "ci", "in-review", "mergeable", "merged", "merge-ci", "no-qa-rungs"];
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
