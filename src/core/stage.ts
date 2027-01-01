import {
  checkPhrase,
  ciPhrases,
  type CiState,
  rungNames,
  type WorkRows,
  type PullRequestRow,
  type ReviewRow,
  type ReviewRows,
  type RungName,
  type RungRow,
  type UnstartedRows,
} from "./rows.ts";

/** The merge commit of the newest PR, the ID of that PR, and one rung of its climb. */
export type Climb = { pull_request_id: number; commit: string; rung: RungRow };

/** What the promotion of a merge commit waits for. */
type Waits = { kind: "yes" } | { kind: "approval"; number: number } | { kind: "agent" };

export type Stage =
  /** An agent has the Issue or request, and its newest PR is not open: it has no PR, or its newest PR closed with no merge. */
  | { kind: "started" | "in-review" | "landed" | "no-qa-rungs"; reason: string }
  /** No agent has the Issue, and no open Issue blocks it. */
  | { kind: "ready"; reason: string }
  /** Open Issues block the Issue, and it has no PR. `blockers` holds their keys, oldest first. */
  | { kind: "blocked"; blockers: [string, ...string[]]; reason: string }
  /**
   * By the last verdict of GitHub, the newest PR is open and cannot merge with its base branch: it conflicts with it, or it is behind it and
   * the Repo requires an up-to-date branch. The ID is the ID of that PR, and `base` is its base branch.
   */
  | { kind: "conflict" | "behind"; pull_request_id: number; base: string; reason: string }
  /**
   * CI has not passed: a run failed, or the stage waits for a run. `ci` is CI of the open newest PR. `merge-ci` is the workflow runs of the
   * event `push` on the merge commit of the newest PR: a failed one comes before each stage of the climb, and a wait only before a final stage.
   */
  | { kind: "ci" | "merge-ci"; failed: boolean; reason: string }
  /** The newest PR is open, CI passed, and each review thread has an answer. The ID is the ID of that PR. */
  | { kind: "mergeable"; pull_request_id: number; reason: string }
  /**
   * The merge commit waits for its next rung: the first rung after the merge, or the rung after the rung where QA passed. `waits` is what the
   * promotion waits for: the yes of the user on the board, an approval of the promotion PR with the number, or its agent, which promotes the
   * commit. Without it, the rung needs no promotion.
   */
  | { kind: "merged"; next: Climb; waits?: Waits; reason: string }
  | { kind: "qa-passed"; rung: RungName; next: Climb; waits?: Waits; reason: string }
  /** The merge commit is live on the rung of `climb`, and it waits for its QA report there. */
  | { kind: "qa"; rung: RungName; climb: Climb; reason: string }
  /** QA passed on the rung of `climb`, and the report waits for telemetry to run its QA check: the command of the `qa_run` row with the ID. */
  | { kind: "qa-check"; rung: RungName; climb: Climb; check: { qa_run_id: number; command: string }; reason: string }
  | { kind: "qa-failed"; rung: RungName; reason: string };

/** A final stage: landed, or merged in a Repo with no QA rungs, and each workflow run that the merge started passed. */
export type FinalStage = { kind: "landed" | "no-qa-rungs"; reason: string };

/** An Issue or request in a final stage has no more work. */
export function isFinal(stage: Stage): stage is FinalStage {
  return stage.kind === "landed" || stage.kind === "no-qa-rungs";
}

/** The newest of the change PRs and fix PRs of one Issue or request, which decides where it is, or undefined when it has no PR. */
export function newestPullRequest(pullRequests: readonly PullRequestRow[]): PullRequestRow | undefined {
  return pullRequests.toSorted((a, b) => a.opened_at - b.opened_at || a.id - b.id).at(-1);
}

/**
 * Whether a change PR or fix PR other than the newest one is open. The stage follows only the newest PR, and an older open PR still waits
 * for an outside fact, for example its CI or its review.
 */
export function olderPullRequestOpen(pullRequests: readonly PullRequestRow[]): boolean {
  const newest = newestPullRequest(pullRequests);
  return pullRequests.some((p) => p !== newest && p.state === "open");
}

/**
 * The newest change PR or fix PR decides where the Issue or request is, so a new fix PR starts the climb again. An Issue with no PR and
 * an open blocker is blocked, and an Issue that no agent has is ready.
 */
export function stage(rows: WorkRows | UnstartedRows): Stage {
  if (!("pullRequests" in rows)) return blocked(rows) ?? { kind: "ready", reason: "no agent yet" };
  const pullRequest = newestPullRequest(rows.pullRequests);
  if (pullRequest === undefined) return blocked(rows) ?? { kind: "started", reason: "the agent has opened no PR" };
  switch (pullRequest.state) {
    case "open":
      return beforeTheMerge(rows, pullRequest);
    case "closed":
      return { kind: "started", reason: `PR ${pullRequest.number} closed with no merge` };
    case "merged":
      return afterTheMerge(rows, pullRequest);
  }
}

/** The keys of the open blockers of the Issue of the rows, oldest first: each blocker that is open and has no merged PR. */
export function openBlockers({ blockers }: UnstartedRows): string[] {
  return blockers
    .filter(({ issue, pullRequests }) => issue.state === "open" && !pullRequests.some((p) => p.state === "merged"))
    .toSorted((a, b) => a.issue.id - b.issue.id)
    .map(({ issue }) => issue.key);
}

function blocked(rows: UnstartedRows): Stage | undefined {
  const [first, ...more] = openBlockers(rows);
  return first === undefined ? undefined : { kind: "blocked", blockers: [first, ...more], reason: `blocked by ${[first, ...more].join(", ")}` };
}

type CiStage = Extract<Stage, { failed: boolean }>;

/** A check or a workflow run that decides whether CI passed. A required check that has no run on the head commit yet is missing. */
export type Counted = { kind: "check" | "workflow"; name: string; state: CiState | "missing" };

const waitingWords = { queued: ciPhrases.queued, running: ciPhrases.running, missing: "has not started" } as const;

/**
 * The runs that decide whether CI passed on the head commit. `gh pr merge --auto` merges at once when GitHub requires no check,
 * so with no required check, each check run and each workflow run of the head commit counts. Else the required checks count.
 */
export function ciOf({ checkRuns, requiredChecks, workflowRuns }: ReviewRows, pullRequest: PullRequestRow): Counted[] {
  const runs = checkRuns.filter((c) => c.pull_request_id === pullRequest.id && c.commit_sha === pullRequest.head_sha);
  const required = requiredChecks.filter((r) => r.pull_request_id === pullRequest.id);
  if (required.length > 0) return required.map(({ name }) => ({ kind: "check", name, state: runs.find((c) => c.name === name)?.state ?? "missing" }));
  return [
    ...runs.map(({ name, state }): Counted => ({ kind: "check", name, state })),
    ...countedWorkflows(workflowRuns, pullRequest),
  ];
}

/** The workflow runs of the PR, as runs that decide whether CI passed. */
export function countedWorkflows(runs: WorkRows["workflowRuns"], pullRequest: PullRequestRow): Counted[] {
  return runs.filter((w) => w.pull_request_id === pullRequest.id).map(({ workflow, state }) => ({ kind: "workflow", name: workflow, state }));
}

/** The CI stage that the runs give, with each failed run, or else each run that waits, in its reason. Undefined when each run passed. */
function notPassed(kind: CiStage["kind"], runs: Counted[]): CiStage | undefined {
  const place = kind === "merge-ci" ? " on the merge commit" : "";
  const failed = runs.filter((c) => c.state === "failed").map((c) => `${c.kind} \`${c.name}\` failed${place}`);
  if (failed.length > 0) return { kind, failed: true, reason: failed.toSorted().join(", ") };
  const waiting = runs.flatMap((c) => (c.state === "passed" || c.state === "failed" ? [] : [`${c.kind} \`${c.name}\` ${waitingWords[c.state]}`]));
  if (waiting.length > 0) return { kind, failed: false, reason: `waiting for CI${place}: ${waiting.toSorted().join(", ")}` };
  return undefined;
}

/**
 * The authors of the open review threads that wait for an answer. A thread has an answer when the agent pushed a commit after
 * the last comment of another author, replied after it, or both. A resolved thread waits for nothing.
 */
function unanswered({ threads, threadComments }: ReviewRows, pullRequest: PullRequestRow): string[] {
  const authors = threads
    .filter((t) => t.pull_request_id === pullRequest.id && t.resolved === 0)
    .flatMap((thread) => {
      const comments = threadComments.filter((c) => c.thread_id === thread.id);
      const asked = comments.filter((c) => c.agent_id === null).toSorted((a, b) => b.posted_at - a.posted_at || a.author.localeCompare(b.author))[0];
      if (asked === undefined) return [];
      const answered = pullRequest.head_committed_at > asked.posted_at || comments.some((c) => c.agent_id !== null && c.posted_at > asked.posted_at);
      return answered ? [] : [asked.author];
    });
  return [...new Set(authors)].toSorted();
}

/** The last verdict of each reviewer of the PR: approved, changes requested, or dismissed. A review that only comments gives no verdict. */
function lastVerdicts(reviews: ReviewRow[], pullRequest: PullRequestRow): Map<string, ReviewRow["state"]> {
  const last = new Map<string, ReviewRow["state"]>();
  for (const review of reviews
    .filter((r) => r.pull_request_id === pullRequest.id && r.state !== "commented")
    .toSorted((a, b) => a.submitted_at - b.submitted_at || a.id - b.id)) {
    last.set(review.author, review.state);
  }
  return last;
}

/** Whether the last verdict of a reviewer of the PR is an approval, as GitHub counts approvals. */
export function isApproved(reviews: ReviewRow[], pullRequest: PullRequestRow): boolean {
  return [...lastVerdicts(reviews, pullRequest).values()].includes("approved");
}

/** The last verdict of each reviewer of a mergeable PR. GitHub can wait for an approval before it merges. */
function verdicts(reviews: ReviewRow[], pullRequest: PullRequestRow): string {
  const last = lastVerdicts(reviews, pullRequest);
  const authors = (state: ReviewRow["state"]) =>
    [...last]
      .filter(([, verdict]) => verdict === state)
      .map(([author]) => author)
      .toSorted()
      .join(", ");
  const requested = authors("changes_requested");
  if (requested !== "") return `changes requested by ${requested}`;
  const approved = authors("approved");
  if (approved !== "") return `approved by ${approved}`;
  return "waiting for a review";
}

/**
 * An open PR whose last verdict from GitHub is a conflict with its base branch, or a base branch that it is behind, waits for its agent to
 * update the branch, before CI, because GitHub runs no workflow on a PR with a conflict. Else it is mergeable when CI passed and each review
 * thread has an answer. Then GitHub decides the merge.
 */
export function beforeTheMerge(rows: ReviewRows, pullRequest: PullRequestRow): Stage {
  if (pullRequest.merge_verdict === "conflict" || pullRequest.merge_verdict === "behind") {
    const { merge_verdict: kind, base_branch: base } = pullRequest;
    const reason = kind === "conflict" ? `conflicts with ${base}` : `behind ${base}, and the Repo requires an up-to-date branch`;
    return { kind, pull_request_id: pullRequest.id, base, reason };
  }
  const ci = notPassed("ci", ciOf(rows, pullRequest));
  if (ci !== undefined) return ci;
  const authors = unanswered(rows, pullRequest);
  if (authors.length > 0) return { kind: "in-review", reason: `waiting for an answer to ${authors.join(", ")}` };
  return { kind: "mergeable", pull_request_id: pullRequest.id, reason: verdicts(rows.reviews, pullRequest) };
}

/**
 * A failed workflow run that the merge started decides the stage at once, so the agent acts on it while the merge commit still climbs. A run
 * that waits holds back only a final stage, because one run can deploy to each rung and wait for an approval between them, so the climb and
 * the run would wait for each other.
 */
function afterTheMerge(rows: WorkRows, pullRequest: Extract<PullRequestRow, { state: "merged" }>): Stage {
  const ci = notPassed("merge-ci", countedWorkflows(rows.mergeRuns, pullRequest));
  if (ci?.failed === true) return ci;
  const climbed = climb(rows, pullRequest.id, pullRequest.merge_sha);
  if (!isFinal(climbed)) return climbed;
  if (ci !== undefined) return ci;
  return pullRequest.push_runs_read === 0 ? { kind: "merge-ci", failed: false, reason: "waiting for the workflow runs that the merge starts" } : climbed;
}

/**
 * The climb of the merge commit of the PR up the rungs, in order. Each rung waits for a deployment of the commit and a QA pass on the rung
 * before it. A rung passes when its QA report passed and, when the report names a QA check, the check exited with 0.
 */
function climb({ rungs, deployments, qaRuns }: WorkRows, pullRequestId: number, commit: string): Stage {
  let passed: RungRow | undefined;
  for (const rung of rungs.toSorted((a, b) => rungNames.indexOf(a.name) - rungNames.indexOf(b.name))) {
    if (!deployments.some((d) => d.rung_id === rung.id && d.commit_sha === commit)) {
      const next = { pull_request_id: pullRequestId, commit, rung };
      if (passed === undefined) return { kind: "merged", next, reason: `waiting for ${rung.name}` };
      return { kind: "qa-passed", rung: passed.name, next, reason: `QA passed on ${passed.name}, waiting for ${rung.name}` };
    }
    const qa = qaRuns.find((q) => q.rung_id === rung.id && q.commit_sha === commit);
    if (qa === undefined) return { kind: "qa", rung: rung.name, climb: { pull_request_id: pullRequestId, commit, rung }, reason: `live on ${rung.name}, waiting for the QA report` };
    if (qa.result === "fail") return { kind: "qa-failed", rung: rung.name, reason: `QA failed on ${rung.name}, waiting for a fix PR` };
    if (qa.qa_check !== null && qa.check === null) {
      const check = { qa_run_id: qa.id, command: qa.qa_check };
      return { kind: "qa-check", rung: rung.name, climb: { pull_request_id: pullRequestId, commit, rung }, check, reason: `QA passed on ${rung.name}, waiting for the QA check` };
    }
    if (qa.check !== null && qa.check.exit_code !== 0) {
      return { kind: "qa-failed", rung: rung.name, reason: `the QA check ${checkPhrase(qa.check, rung.name)}, waiting for a fix PR` };
    }
    passed = rung;
  }
  if (passed === undefined) return { kind: "no-qa-rungs", reason: "merged, and the Repo has no QA rungs" };
  return { kind: "landed", reason: `QA passed on ${passed.name}` };
}
