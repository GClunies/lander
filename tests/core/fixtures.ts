import type { Database } from "bun:sqlite";
import * as fc from "fast-check";
import {
  rungNames,
  type CheckRunRow,
  type DeploymentRow,
  type PayloadRows,
  type PullRequestRow,
  type QaRunRow,
  type ReviewRow,
} from "../../src/core/rows.ts";

const none = <T>() => fc.constant<T[]>([]);
const sha = fc.constantFrom("a1", "b2", "c3");
const time = fc.integer({ min: 0, max: 3 });

const pullRequestState = fc.oneof(
  fc.record({ state: fc.constantFrom("open", "closed"), merge_sha: fc.constant(null) }),
  fc.record({ state: fc.constantFrom("merged"), merge_sha: sha }),
);

function pullRequests(firstId: number, maxLength: number): fc.Arbitrary<PullRequestRow[]> {
  return fc
    .array(fc.tuple(time, sha, pullRequestState), { maxLength })
    .map((list) => list.map(([opened_at, head_sha, state], index) => ({ id: firstId + index, number: firstId + index, opened_at, head_sha, ...state })));
}

const blocker = (id: number) =>
  fc.record({
    issue: fc.record({ id: fc.constant(id), key: fc.constant(`#${id}`), state: fc.constantFrom("open", "closed") }),
    pullRequests: pullRequests(id * 10, 2),
  });

/** Random rows of payload 1. The small pools of commits and times make rows meet often, so each stage comes up. */
export const payloadRows: fc.Arbitrary<PayloadRows> = fc
  .record({
    rungs: fc.subarray([...rungNames]).map((names) => names.map((name, index) => ({ id: index + 1, name }))),
    pullRequests: pullRequests(1, 4),
    blockers: fc.subarray([2, 3]).chain((ids) => fc.tuple(...ids.map(blocker))),
  })
  .chain(({ rungs, pullRequests, blockers }) => {
    const pullRequestId = () => fc.constantFrom(...pullRequests.map((p) => p.id));
    const rungId = () => fc.constantFrom(...rungs.map((r) => r.id));
    const ofPullRequests = pullRequests.length > 0;
    const ofRungs = rungs.length > 0;
    return fc
      .record({
        checkRuns: ofPullRequests
          ? fc.uniqueArray(
              fc.record({
                pull_request_id: pullRequestId(),
                commit_sha: sha,
                name: fc.constantFrom("lint", "test"),
                state: fc.constantFrom("queued", "running", "passed", "failed"),
              }),
              { selector: (c) => `${c.pull_request_id} ${c.commit_sha} ${c.name}`, maxLength: 6 },
            )
          : none<CheckRunRow>(),
        reviews: ofPullRequests
          ? fc
              .array(
                fc.record({
                  pull_request_id: pullRequestId(),
                  author: fc.constantFrom("alice", "bob"),
                  state: fc.constantFrom("approved", "changes_requested", "commented", "dismissed"),
                  submitted_at: time,
                }),
                { maxLength: 4 },
              )
              .map((list) => list.map((review, index) => ({ id: index + 1, ...review })))
          : none<ReviewRow>(),
        deployments: ofRungs
          ? fc.uniqueArray(fc.record({ rung_id: rungId(), commit_sha: sha }), { selector: (d) => `${d.rung_id} ${d.commit_sha}`, maxLength: 9 })
          : none<DeploymentRow>(),
        qaRuns: ofRungs
          ? fc.uniqueArray(fc.record({ rung_id: rungId(), commit_sha: sha, result: fc.constantFrom("pass", "fail") }), {
              selector: (q) => `${q.rung_id} ${q.commit_sha}`,
              maxLength: 9,
            })
          : none<QaRunRow>(),
      })
      .map((rest) => ({ rungs, pullRequests, blockers, ...rest }));
  });

/** Writes the rows as payload 1 of an Issue of the Repo `lander`, with each other column that the schema needs. */
export function seed(db: Database, rows: PayloadRows): void {
  db.run("INSERT INTO repo (id, name) VALUES (1, 'lander')");
  db.run("INSERT INTO mission (id, repo_id, harness) VALUES (1, 1, 'fake')");
  const issue = db.query(
    "INSERT INTO issue (id, repo_id, tracker, source_id, key, title, body, url, state) VALUES ($id, 1, 'github', $key, $key, '', '', '', $state)",
  );
  const payload = db.query("INSERT INTO payload (id, mission_id, issue_id) VALUES ($id, 1, $issue_id)");
  const pullRequest = db.query(
    "INSERT INTO pull_request (id, github_repo, number, role, payload_id, opened_at, head_sha, head_committed_at, state, merge_sha) VALUES ($id, 'GClunies/lander', $number, 'change', $payload_id, $opened_at, $head_sha, 0, $state, $merge_sha)",
  );
  issue.run({ id: 1, key: "#1", state: "open" });
  payload.run({ id: 1, issue_id: 1 });
  for (const p of rows.pullRequests) pullRequest.run({ ...p, payload_id: 1 });
  for (const b of rows.blockers) {
    issue.run(b.issue);
    db.run("INSERT INTO blocked_by (issue_id, blocker_id) VALUES (1, ?)", [b.issue.id]);
    payload.run({ id: 100 + b.issue.id, issue_id: b.issue.id });
    for (const p of b.pullRequests) pullRequest.run({ ...p, payload_id: 100 + b.issue.id });
  }
  for (const r of rows.rungs) db.run("INSERT INTO rung (id, repo_id, name) VALUES (?, 1, ?)", [r.id, r.name]);
  for (const c of rows.checkRuns) {
    db.run("INSERT INTO check_run (pull_request_id, commit_sha, name, state) VALUES (?, ?, ?, ?)", [c.pull_request_id, c.commit_sha, c.name, c.state]);
  }
  for (const r of rows.reviews) {
    db.run("INSERT INTO review (id, source_id, pull_request_id, author, author_kind, state, submitted_at) VALUES (?, ?, ?, ?, 'person', ?, ?)", [
      r.id,
      `review-${r.id}`,
      r.pull_request_id,
      r.author,
      r.state,
      r.submitted_at,
    ]);
  }
  for (const d of rows.deployments) db.run("INSERT INTO deployment (rung_id, commit_sha) VALUES (?, ?)", [d.rung_id, d.commit_sha]);
  for (const q of rows.qaRuns) {
    db.run("INSERT INTO qa_run (payload_id, rung_id, commit_sha, result) VALUES (1, ?, ?, ?)", [q.rung_id, q.commit_sha, q.result]);
  }
}
