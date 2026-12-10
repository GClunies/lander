import { rungNames, type PayloadRows, type PullRequestRow, type ReviewRow, type RungName, type RungRow, type UnstartedRows } from "./rows.ts";

export type Stage =
  | { kind: "planned" | "working" | "ci" | "in-review" | "merged" | "landed" | "no-qa-rungs"; reason: string }
  | { kind: "qa" | "qa-failed" | "live"; rung: RungName; reason: string };

/** A payload in a final stage has no more work: it is landed, or it merged in a Repo with no QA rungs. */
export function isFinal({ kind }: Stage): boolean {
  return kind === "landed" || kind === "no-qa-rungs";
}

/** The newest change PR or fix PR decides where the payload is, so a new fix PR starts the climb again. An Issue that no mission has is planned. */
export function stage(rows: PayloadRows | UnstartedRows): Stage {
  if (!("pullRequests" in rows)) return blocked(rows) ?? { kind: "planned", reason: "no mission yet" };
  const pullRequest = rows.pullRequests.toSorted((a, b) => a.opened_at - b.opened_at || a.id - b.id).at(-1);
  if (pullRequest === undefined) return blocked(rows) ?? { kind: "working", reason: "no PR yet" };
  switch (pullRequest.state) {
    case "open":
      return beforeTheMerge(rows, pullRequest);
    case "closed":
      return { kind: "working", reason: `PR ${pullRequest.number} closed with no merge` };
    case "merged":
      return climb(rows, pullRequest.merge_sha);
  }
}

/** Whether an open Issue with no merged PR blocks the Issue of the rows. */
export function isBlocked(rows: UnstartedRows): boolean {
  return blocked(rows) !== undefined;
}

function blocked({ blockers }: UnstartedRows): Stage | undefined {
  const open = blockers
    .filter(({ issue, pullRequests }) => issue.state === "open" && !pullRequests.some((p) => p.state === "merged"))
    .map(({ issue }) => issue)
    .toSorted((a, b) => a.id - b.id);
  return open.length === 0 ? undefined : { kind: "planned", reason: `blocked by ${open.map((issue) => issue.key).join(", ")}` };
}

function beforeTheMerge({ checkRuns, reviews }: PayloadRows, pullRequest: PullRequestRow): Stage {
  const checks = checkRuns.filter((c) => c.pull_request_id === pullRequest.id && c.commit_sha === pullRequest.head_sha);
  const failed = checks.filter((c) => c.state === "failed").map((c) => `check \`${c.name}\` failed`);
  if (failed.length > 0) return { kind: "ci", reason: failed.toSorted().join(", ") };
  const waiting = checks.filter((c) => c.state === "queued" || c.state === "running").map((c) => `check \`${c.name}\` is ${c.state}`);
  if (waiting.length > 0) return { kind: "ci", reason: `waiting for CI: ${waiting.toSorted().join(", ")}` };

  const verdicts = new Map<string, ReviewRow["state"]>();
  for (const review of reviews
    .filter((r) => r.pull_request_id === pullRequest.id && r.state !== "commented")
    .toSorted((a, b) => a.submitted_at - b.submitted_at || a.id - b.id)) {
    verdicts.set(review.author, review.state);
  }
  const authors = (state: ReviewRow["state"]) =>
    [...verdicts]
      .filter(([, verdict]) => verdict === state)
      .map(([author]) => author)
      .toSorted()
      .join(", ");
  const requested = authors("changes_requested");
  if (requested !== "") return { kind: "in-review", reason: `changes requested by ${requested}` };
  const approved = authors("approved");
  if (approved !== "") return { kind: "in-review", reason: `approved by ${approved}` };
  return { kind: "in-review", reason: "waiting for a review" };
}

function climb({ rungs, deployments, qaRuns }: PayloadRows, commit: string): Stage {
  let passed: RungRow | undefined;
  for (const rung of rungs.toSorted((a, b) => rungNames.indexOf(a.name) - rungNames.indexOf(b.name))) {
    if (!deployments.some((d) => d.rung_id === rung.id && d.commit_sha === commit)) {
      if (passed === undefined) return { kind: "merged", reason: `waiting for ${rung.name}` };
      return { kind: "live", rung: passed.name, reason: `QA passed on ${passed.name}, waiting for ${rung.name}` };
    }
    const qa = qaRuns.find((q) => q.rung_id === rung.id && q.commit_sha === commit);
    if (qa === undefined) return { kind: "qa", rung: rung.name, reason: `live on ${rung.name}, waiting for the QA report` };
    if (qa.result === "fail") return { kind: "qa-failed", rung: rung.name, reason: `QA failed on ${rung.name}, waiting for a fix PR` };
    passed = rung;
  }
  if (passed === undefined) return { kind: "no-qa-rungs", reason: "merged, and the Repo has no QA rungs" };
  return { kind: "landed", reason: `QA passed on ${passed.name}` };
}
