import type { CiState, PullRequestRow, QaRunRow, UnstartedRows, WorkRows } from "../../src/core/rows.ts";
import type { Stage } from "../../src/core/stage.ts";

export const none: WorkRows = {
  rungs: [],
  pullRequests: [],
  checkRuns: [],
  requiredChecks: [],
  workflowRuns: [],
  mergeRuns: [],
  reviews: [],
  threads: [],
  threadComments: [],
  deployments: [],
  qaRuns: [],
  blockers: [],
};
const dev = { id: 1, name: "dev" } as const;
const prod = { id: 2, name: "prod" } as const;
export const open = { id: 1, number: 12, opened_at: 1, head_sha: "h1", head_committed_at: 10, state: "open", merge_sha: null, base_branch: "main", merge_verdict: null } satisfies PullRequestRow;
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
export const merged = { ...open, state: "merged", merge_sha: "m1", push_runs_read: 1 } satisfies PullRequestRow;
/** A run of the workflow file that the merge of PR 12 started. */
const mergeRun = (file: string, state: CiState) => ({ pull_request_id: 1, workflow: `.github/workflows/${file}.yml`, state });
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

/** Rows of one Issue or request, by what they show, each with the stage that they give. */
export const examples: [string, WorkRows | UnstartedRows, Stage][] = [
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
  ["a merge in a Repo with no rungs whose push runs telemetry read and that started none", { ...none, pullRequests: [merged] }, { kind: "no-qa-rungs", reason: "merged, and the Repo has no QA rungs" }],
  [
    "a merge in a Repo with no rungs whose push runs all passed",
    { ...none, pullRequests: [merged], mergeRuns: [mergeRun("checks", "passed"), mergeRun("release", "passed")] },
    { kind: "no-qa-rungs", reason: "merged, and the Repo has no QA rungs" },
  ],
  [
    "a merge whose push runs so far passed, while GitHub can still start one",
    { ...none, pullRequests: [{ ...merged, push_runs_read: 0 }], mergeRuns: [mergeRun("checks", "passed")] },
    { kind: "merge-ci", failed: false, reason: "waiting for the workflow runs that the merge starts" },
  ],
  [
    "a merge with a queued and a running push run",
    { ...none, pullRequests: [{ ...merged, push_runs_read: 0 }], mergeRuns: [mergeRun("release", "running"), mergeRun("checks", "queued")] },
    { kind: "merge-ci", failed: false, reason: "waiting for CI on the merge commit: workflow `.github/workflows/checks.yml` is queued, workflow `.github/workflows/release.yml` is running" },
  ],
  [
    "a merge with two failed push runs and a running one",
    { ...none, pullRequests: [merged], mergeRuns: [mergeRun("release", "failed"), mergeRun("checks", "failed"), mergeRun("docs", "running")] },
    { kind: "merge-ci", failed: true, reason: "workflow `.github/workflows/checks.yml` failed on the merge commit, workflow `.github/workflows/release.yml` failed on the merge commit" },
  ],
  [
    "a merge from before Lander read the event of a run",
    { ...none, pullRequests: [{ ...merged, push_runs_read: null }] },
    { kind: "no-qa-rungs", reason: "merged, and the Repo has no QA rungs" },
  ],
  [
    "a failed push run while the merge commit waits for dev",
    { ...climbing, mergeRuns: [mergeRun("release", "failed")] },
    { kind: "merge-ci", failed: true, reason: "workflow `.github/workflows/release.yml` failed on the merge commit" },
  ],
  ["a running push run while the merge commit waits for dev", { ...climbing, mergeRuns: [mergeRun("release", "running")] }, { kind: "merged", next: toDev, reason: "waiting for dev" }],
  [
    "a QA pass on each rung, and a running push run",
    { ...liveOnProd, qaRuns: [...liveOnProd.qaRuns, report(2, "pass")], mergeRuns: [mergeRun("release", "running")] },
    { kind: "merge-ci", failed: false, reason: "waiting for CI on the merge commit: workflow `.github/workflows/release.yml` is running" },
  ],
  [
    "a merged fix PR after a failed push run of the change PR, whose own push runs telemetry has not read",
    { ...none, pullRequests: [merged, { ...merged, id: 2, number: 13, opened_at: 2, merge_sha: "f1", push_runs_read: 0 }], mergeRuns: [mergeRun("release", "failed")] },
    { kind: "merge-ci", failed: false, reason: "waiting for the workflow runs that the merge starts" },
  ],
];
