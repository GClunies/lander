import type { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import * as fc from "fast-check";
import { openDatabase } from "../../src/core/database.ts";
import { recordQaReport } from "../../src/core/qa.ts";
import { readPayloadRows, rungNames } from "../../src/core/rows.ts";
import { stage } from "../../src/core/stage.ts";
import { payloadRows, seed } from "./fixtures.ts";

/** Runs one property run in a transaction that rolls back, so each run starts from the empty database. */
function inEmptyDatabase(db: Database, run: () => void): void {
  db.exec("BEGIN");
  try {
    run();
  } finally {
    db.exec("ROLLBACK");
  }
}

test("Lander writes a QA report only while the merge commit is live on the rung and waits for it, and the report moves the payload on", () => {
  const db = openDatabase(":memory:");
  let taken = 0;
  fc.assert(
    fc.property(payloadRows, fc.constantFrom(...rungNames), fc.constantFrom("pass" as const, "fail" as const), (rows, rung, result) =>
      inEmptyDatabase(db, () => {
        seed(db, rows);
        const before = stage(readPayloadRows(db, 1));
        const report = () => recordQaReport(db, { reference: "#1", rung, result, evidence: [{ command: "make qa", output: "ok" }] });
        if (before.kind !== "qa" || before.rung !== rung) {
          expect(report).toThrow(`Lander takes a QA report for ${rung} only while the merge commit of #1 is live there and has no report.`);
          expect(stage(readPayloadRows(db, 1))).toEqual(before);
          return;
        }
        taken++;
        expect(report()).toEqual({ key: "#1", commit: before.climb.commit });
        expect(db.query("SELECT command, output FROM evidence JOIN qa_run ON qa_run.id = evidence.qa_run_id WHERE qa_run.rung_id = ? AND qa_run.commit_sha = ?").all(before.climb.rung.id, before.climb.commit)).toEqual([
          { command: "make qa", output: "ok" },
        ]);
        const after = stage(readPayloadRows(db, 1));
        if (result === "fail") expect(after).toEqual({ kind: "qa-failed", rung, reason: `QA failed on ${rung}, waiting for a fix PR` });
        else if (after.kind === "qa-passed") expect(after.rung).toBe(rung);
        else if (after.kind === "qa" || after.kind === "qa-failed") expect(rungNames.indexOf(after.rung)).toBeGreaterThan(rungNames.indexOf(rung));
        else expect(after.kind).toBe("landed");
      }),
    ),
    { numRuns: 1000 },
  );
  expect(taken).toBeGreaterThan(0);
});
