import type { Database } from "bun:sqlite";
import * as fc from "fast-check";
import {
  rungNames,
  type CheckRunRow,
  type CommandEnd,
  type DeploymentRow,
  type WorkRows,
  type PullRequestRow,
  type QaRunRow,
  type RequiredCheckRow,
  type ReviewRow,
  type ThreadCommentRow,
  type ThreadRow,
} from "../../src/core/rows.ts";

const none = <T>() => fc.constant<T[]>([]);
const sha = fc.constantFrom("a1", "b2", "c3");
const time = fc.integer({ min: 0, max: 3 });
const ciState = fc.constantFrom("queued", "running", "passed", "failed");
/** How the QA check of a report ended, or null before its run. */
const checkEnd = fc.constantFrom<CommandEnd | null>(null, { exit_code: 0, failure: null }, { exit_code: 2, failure: null }, { exit_code: null, failure: "timeout" }, { exit_code: null, failure: "launch" });

const pullRequestState = fc.oneof(
  fc.record({ state: fc.constantFrom("open", "closed"), merge_sha: fc.constant(null) }),
  fc.record({ state: fc.constantFrom("merged"), merge_sha: sha, push_runs_read: fc.constantFrom(0, 1, null) }),
);
/** The last verdict of GitHub on the merge with the base branch. A row from before migration 29 has no base branch and no verdict. */
const mergeVerdict = fc.oneof(
  fc.record({ base_branch: fc.constant("main"), merge_verdict: fc.constantFrom("conflict", "behind", "clear") }),
  fc.record({ base_branch: fc.constantFrom("main", null), merge_verdict: fc.constant(null) }),
);

function pullRequests(firstId: number, maxLength: number): fc.Arbitrary<PullRequestRow[]> {
  return fc
    .array(fc.tuple(time, sha, time, pullRequestState, mergeVerdict), { maxLength })
    .map((list) =>
      list.map(([opened_at, head_sha, head_committed_at, state, verdict], index) => ({ id: firstId + index, number: firstId + index, opened_at, head_sha, head_committed_at, ...state, ...verdict })),
    );
}

const blocker = (id: number) =>
  fc.record({
    issue: fc.record({ id: fc.constant(id), key: fc.constant(`#${id}`), state: fc.constantFrom("open", "closed") }),
    pullRequests: pullRequests(id * 10, 2),
  });

/**
 * A workflow run of a commit, with no event for a row from before migration 35. The rows of an Issue give it to each PR whose head is that
 * commit, and a run of the event `push` to each PR that merged as that commit after the migration.
 */
type CommitRun = { commit_sha: string; workflow: string; event: string | null; state: CheckRunRow["state"] };

/** Random rows of one Issue, with the workflow runs of their commits. The small pools of commits and times make rows meet often, so each stage comes up. */
export const workRows: fc.Arbitrary<WorkRows & { commitRuns: CommitRun[] }> = fc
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
                state: ciState,
              }),
              { selector: (c) => `${c.pull_request_id} ${c.commit_sha} ${c.name}`, maxLength: 6 },
            )
          : none<CheckRunRow>(),
        requiredChecks: ofPullRequests
          ? fc.uniqueArray(fc.record({ pull_request_id: pullRequestId(), name: fc.constantFrom("lint", "test") }), {
              selector: (r) => `${r.pull_request_id} ${r.name}`,
              maxLength: 3,
            })
          : none<RequiredCheckRow>(),
        commitRuns: fc.array(fc.record({ commit_sha: sha, workflow: fc.constantFrom("ci.yml", "deploy.yml"), event: fc.constantFrom("push", "push", "schedule", "workflow_run", null), state: ciState }), { maxLength: 4 }),
        threads: ofPullRequests
          ? fc
              .array(fc.record({ pull_request_id: pullRequestId(), resolved: fc.constantFrom<0 | 1>(0, 1) }), { maxLength: 3 })
              .map((list) => list.map((thread, index) => ({ id: index + 1, ...thread })))
          : none<ThreadRow>(),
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
          ? fc
              .uniqueArray(
                fc.record({ rung_id: rungId(), commit_sha: sha, result: fc.constantFrom("pass", "fail"), qa_check: fc.constantFrom(null, "./check.sh"), check: checkEnd }),
                { selector: (q) => `${q.rung_id} ${q.commit_sha}`, maxLength: 9 },
              )
              // Only a report that names a QA check has a run of it.
              .map((list) => list.map((q, index): QaRunRow => ({ id: index + 1, ...q, check: q.qa_check === null ? null : q.check })))
          : none<QaRunRow>(),
      })
      .chain(({ commitRuns, threads, ...rest }) =>
        fc
          .array(
            fc.record({
              thread_id: threads.length > 0 ? fc.constantFrom(...threads.map((t) => t.id)) : fc.constant(0),
              author: fc.constantFrom("alice", "greptile-apps[bot]", "GClunies"),
              agent_id: fc.constantFrom(null, 1),
              posted_at: time,
            }),
            { maxLength: threads.length > 0 ? 5 : 0 },
          )
          .map((threadComments: ThreadCommentRow[]) => ({
            rungs,
            pullRequests,
            blockers,
            ...rest,
            // A workflow run belongs to a commit, so it is a run of each PR whose head is that commit.
            workflowRuns: pullRequests.flatMap((p) => commitRuns.filter((w) => w.commit_sha === p.head_sha).map(({ workflow, state }) => ({ pull_request_id: p.id, workflow, state }))),
            mergeRuns: pullRequests.flatMap((p) =>
              p.state === "merged" && p.push_runs_read !== null
                ? commitRuns.filter((w) => w.commit_sha === p.merge_sha && w.event === "push").map(({ workflow, state }) => ({ pull_request_id: p.id, workflow, state }))
                : [],
            ),
            commitRuns,
            threads,
            threadComments,
          })),
      );
  });

/** Writes the rows as the work row 1 of an Issue of the Repo `lander`, with each other column that the schema needs. */
export function seed(db: Database, rows: WorkRows & { commitRuns: CommitRun[] }): void {
  db.run("INSERT INTO repo (id, name) VALUES (1, 'lander')");
  db.run("INSERT INTO agent (id, repo_id, harness) VALUES (1, 1, 'fake')");
  const issue = db.query(
    "INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES ($id, 1, 'github', 'acme/data', $key, $key, '', '', '', $state)",
  );
  const work = db.query("INSERT INTO work (id, agent_id, issue_id) VALUES ($id, 1, $issue_id)");
  const pullRequest = db.query(
    `INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state, merge_sha, push_runs_read, base_branch, merge_verdict, merge_verdict_sha)
      VALUES ($id, 'GClunies/lander', $number, 'change', $work_id, $opened_at, $head_sha, $head_committed_at, $state, $merge_sha, $push_runs_read, $base_branch, $merge_verdict, CASE WHEN $merge_verdict IS NULL THEN NULL ELSE $head_sha END)`,
  );
  issue.run({ id: 1, key: "#1", state: "open" });
  work.run({ id: 1, issue_id: 1 });
  for (const p of rows.pullRequests) pullRequest.run({ push_runs_read: 0, ...p, work_id: 1 });
  for (const b of rows.blockers) {
    issue.run(b.issue);
    db.run("INSERT INTO blocked_by (issue_id, blocker_id) VALUES (1, ?)", [b.issue.id]);
    work.run({ id: 100 + b.issue.id, issue_id: b.issue.id });
    for (const p of b.pullRequests) pullRequest.run({ push_runs_read: 0, ...p, work_id: 100 + b.issue.id });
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
  for (const r of rows.requiredChecks) db.run("INSERT INTO required_check (pull_request_id, name) VALUES (?, ?)", [r.pull_request_id, r.name]);
  rows.commitRuns.forEach((w, index) => {
    db.run("INSERT INTO workflow_run (source_id, github_repo, workflow, branch, commit_sha, event, state) VALUES (?, 'GClunies/lander', ?, 'b', ?, ?, ?)", [
      String(index),
      w.workflow,
      w.commit_sha,
      w.event,
      w.state,
    ]);
  });
  for (const t of rows.threads) db.run("INSERT INTO thread (id, source_id, pull_request_id, resolved) VALUES (?, ?, ?, ?)", [t.id, `thread-${t.id}`, t.pull_request_id, t.resolved]);
  rows.threadComments.forEach((c, index) => {
    db.run("INSERT INTO comment (source_id, thread_id, agent_id, author, author_kind, body, posted_at) VALUES (?, ?, ?, ?, 'person', '', ?)", [
      `comment-${index}`,
      c.thread_id,
      c.agent_id,
      c.author,
      c.posted_at,
    ]);
  });
  for (const d of rows.deployments) db.run("INSERT INTO deployment (rung_id, commit_sha) VALUES (?, ?)", [d.rung_id, d.commit_sha]);
  for (const q of rows.qaRuns) {
    db.run("INSERT INTO qa_run (id, work_id, rung_id, commit_sha, result, qa_check, reported_at) VALUES (?, 1, ?, ?, ?, ?, 0)", [q.id, q.rung_id, q.commit_sha, q.result, q.qa_check]);
    if (q.check !== null) db.run("INSERT INTO qa_check_run (qa_run_id, exit_code, failure, ran_at) VALUES (?, ?, ?, 0)", [q.id, q.check.exit_code, q.check.failure]);
  }
}
