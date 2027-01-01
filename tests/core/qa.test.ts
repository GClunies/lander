import type { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import * as fc from "fast-check";
import { openDatabase } from "../../src/core/database.ts";
import { recordQaReport } from "../../src/core/rungs/qa.ts";
import { readWorkRows, type RungName, rungNames } from "../../src/core/rows.ts";
import { stage } from "../../src/core/stage.ts";
import { workRows, seed } from "./fixtures.ts";

/** The Repos of the config: the Repo of the seed, whose staging rung names a QA check. */
const repos = [{ name: "lander", rungs: [{ name: "staging" as const, qa_check: "./check-staging.sh" }] }];

/** Runs one property run in a transaction that rolls back, so each run starts from the empty database. */
function inEmptyDatabase(db: Database, run: () => void): void {
  db.exec("BEGIN");
  try {
    run();
  } finally {
    db.exec("ROLLBACK");
  }
}

test("Lander writes a QA report only while the merge commit is live on the rung and waits for it, the report keeps the QA check of the rung, and the report moves the Issue on", () => {
  const db = openDatabase(":memory:");
  let taken = 0;
  fc.assert(
    fc.property(workRows, fc.constantFrom(...rungNames), fc.constantFrom("pass" as const, "fail" as const), (rows, rung, result) =>
      inEmptyDatabase(db, () => {
        seed(db, rows);
        const before = stage(readWorkRows(db, 1));
        const report = () => recordQaReport(db, { reference: "#1", rung, result, evidence: [{ command: "make qa", output: "ok" }] }, repos, 7_000);
        if (before.kind !== "qa" || before.rung !== rung) {
          expect(report).toThrow(`Lander takes a QA report for ${rung} only while the merge commit of #1 is live there and has no report.`);
          expect(stage(readWorkRows(db, 1))).toEqual(before);
          return;
        }
        taken++;
        expect(report()).toEqual({ key: "#1", commit: before.climb.commit });
        const qaCheck = rung === "staging" ? "./check-staging.sh" : null;
        expect(db.query("SELECT command, output, reported_at, qa_check FROM evidence JOIN qa_run ON qa_run.id = evidence.qa_run_id WHERE qa_run.rung_id = ? AND qa_run.commit_sha = ?").all(before.climb.rung.id, before.climb.commit)).toEqual([
          { command: "make qa", output: "ok", reported_at: 7_000, qa_check: qaCheck },
        ]);
        const after = stage(readWorkRows(db, 1));
        const { climb } = before;
        const order = (name: RungName) => rungNames.indexOf(name);
        const next = rows.rungs.filter((r) => order(r.name) > order(rung)).toSorted((a, b) => order(a.name) - order(b.name))[0];
        // No run of the merge failed, because a failed run comes before the stage QA.
        const mergeCiWaits =
          rows.pullRequests.some((p) => p.id === climb.pull_request_id && p.state === "merged" && p.push_runs_read === 0) || rows.mergeRuns.some((run) => run.pull_request_id === climb.pull_request_id && run.state !== "passed");
        if (result === "fail") expect(after).toEqual({ kind: "qa-failed", rung, reason: `QA failed on ${rung}, waiting for a fix PR` });
        else if (qaCheck !== null) expect(after).toMatchObject({ kind: "qa-check", rung, climb, check: { command: qaCheck }, reason: `QA passed on ${rung}, waiting for the QA check` });
        else if (next === undefined && mergeCiWaits) expect(after).toMatchObject({ kind: "merge-ci", failed: false });
        else if (next === undefined) expect(after).toEqual({ kind: "landed", reason: `QA passed on ${rung}` });
        else if (!rows.deployments.some((d) => d.rung_id === next.id && d.commit_sha === climb.commit)) {
          expect(after).toEqual({ kind: "qa-passed", rung, next: { ...climb, rung: next }, reason: `QA passed on ${rung}, waiting for ${next.name}` });
        } else {
          // The commit is live on the next rung already, so the rungs after this one give the stage, for example a QA pass there from before.
          expect(["qa-passed", "qa", "qa-check", "qa-failed", "merge-ci", "landed"]).toContain(after.kind);
          if ("rung" in after) expect(order(after.rung)).toBeGreaterThan(order(rung));
        }
      }),
    ),
    {
      numRuns: 1000,
      // Seed -930641862: the merge commit b2 is live on dev and staging and passed QA on staging. A pass on dev moves it to QA passed on staging.
      examples: [
        [
          {
            rungs: [
              { id: 1, name: "dev" },
              { id: 2, name: "staging" },
              { id: 3, name: "prod" },
            ],
            pullRequests: [
              { id: 1, number: 1, opened_at: 3, head_sha: "a1", head_committed_at: 3, state: "merged", merge_sha: "c3", push_runs_read: 1, base_branch: "main", merge_verdict: null },
              { id: 2, number: 2, opened_at: 3, head_sha: "c3", head_committed_at: 0, state: "merged", merge_sha: "b2", push_runs_read: 1, base_branch: "main", merge_verdict: null },
            ],
            blockers: [],
            checkRuns: [],
            requiredChecks: [],
            reviews: [],
            deployments: [
              { rung_id: 2, commit_sha: "b2" },
              { rung_id: 1, commit_sha: "b2" },
            ],
            qaRuns: [{ id: 1, rung_id: 2, commit_sha: "b2", result: "pass", qa_check: null, check: null }],
            workflowRuns: [],
            mergeRuns: [],
            commitRuns: [],
            threads: [],
            threadComments: [],
          },
          "dev",
          "pass",
        ],
      ],
    },
  );
  expect(taken).toBeGreaterThan(0);
});
