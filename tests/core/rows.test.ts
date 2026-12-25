import type { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import * as fc from "fast-check";
import { openDatabase } from "../../src/core/database.ts";
import { readIssueRows, readWorkRows } from "../../src/core/rows.ts";
import { stage } from "../../src/core/stage.ts";
import { seed, workRows } from "./fixtures.ts";

/** Runs one property run in a transaction that rolls back, so each run starts from the empty database and the migrations run one time. */
function inEmptyDatabase(db: Database, run: () => void): void {
  db.exec("BEGIN");
  try {
    run();
  } finally {
    db.exec("ROLLBACK");
  }
}

describe("readWorkRows", () => {
  test("the rows that SQLite holds for a work row give the same stage as the rows themselves", () => {
    const db = openDatabase(":memory:");
    fc.assert(
      fc.property(workRows, (rows) =>
        inEmptyDatabase(db, () => {
          seed(db, rows);
          expect(stage(readWorkRows(db, 1))).toEqual(stage(rows));
        }),
      ),
      { numRuns: 300 },
    );
  });

  test("a request has a stage", () => {
    const db = openDatabase(":memory:");
    db.run("INSERT INTO repo (id, name) VALUES (1, 'lander')");
    db.run("INSERT INTO agent (id, repo_id, harness) VALUES (1, 1, 'fake')");
    db.run("INSERT INTO work (id, agent_id, request) VALUES (1, 1, 'Fix the typo in the README')");
    expect(stage(readWorkRows(db, 1))).toEqual({ kind: "started", reason: "the agent has opened no PR" });
  });
});

describe("readIssueRows", () => {
  test("the rows of an Issue that has an agent give the stage of its work row", () => {
    const db = openDatabase(":memory:");
    fc.assert(
      fc.property(workRows, (rows) =>
        inEmptyDatabase(db, () => {
          seed(db, rows);
          expect(stage(readIssueRows(db, 1))).toEqual(stage(rows));
        }),
      ),
      { numRuns: 300 },
    );
  });

  test("an Issue that no agent has is blocked by its open blockers, or ready with none", () => {
    const db = openDatabase(":memory:");
    db.run("INSERT INTO repo (id, name) VALUES (1, 'lander')");
    db.run(
      "INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES (1, 1, 'github', 'acme/data', '1', '#1', '', '', '', 'open'), (2, 1, 'github', 'acme/data', '2', '#2', '', '', '', 'open')",
    );
    db.run("INSERT INTO blocked_by (issue_id, blocker_id) VALUES (1, 2)");
    expect(stage(readIssueRows(db, 1))).toEqual({ kind: "blocked", blockers: ["#2"], reason: "blocked by #2" });
    expect(stage(readIssueRows(db, 2))).toEqual({ kind: "ready", reason: "no agent yet" });
  });
});
