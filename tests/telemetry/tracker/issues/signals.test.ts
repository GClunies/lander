import { expect, test } from "bun:test";
import { undeliveredSignals } from "../../../../src/core/agent.ts";
import { openDatabase } from "../../../../src/core/database.ts";
import { signalMessage } from "../../../../src/telemetry/prompt.ts";
import { recordIssue } from "../../../../src/telemetry/tracker/issue-rows.ts";
import type { TrackerIssue } from "../../../../src/telemetry/tracker/tracker.ts";
import { trackerIssue } from "../model.ts";

function linear() {
  const db = openDatabase(":memory:");
  db.run("INSERT INTO repo (id, name) VALUES (1, 'data')");
  const poll = { db, now: () => 10 };
  const write = (number: number, fields: Partial<TrackerIssue> = {}) =>
    recordIssue(poll, "linear", trackerIssue("linear", { source_id: `i${number}`, key: `DATA-${number}`, ...fields }), 1, [1]);
  write(1);
  db.exec(`
    INSERT INTO agent (id, repo_id, harness, block, folder, started_at) VALUES (1, 1, 'fake', 'block', '/agent', 1);
    INSERT INTO work (id, agent_id, issue_id) VALUES (1, 1, 1);
  `);
  const merge = () => db.run("INSERT INTO pull_request (github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state, merge_sha) VALUES ('acme/data', 31, 'change', 1, 1, ?, 1, 'merged', ?)", ["a".repeat(40), "b".repeat(40)]);
  return { db, write, merge, pending: () => undeliveredSignals(db, 1) };
}

test.each([
  [{ title: "Export" }, "title"],
  [{ body: "Export all invoices." }, "body"],
  [{ title: "Export", body: "Export all invoices." }, "title and body"],
] as const)("a Linear edit of %j names the changed text", (fields, text) => {
  const { write, pending } = linear();
  write(1, fields);
  expect(signalMessage(pending())).toBe(`[Lander] Automatic message, not from the user.

Signal 2 from Linear, for DATA-1: the ${text} of DATA-1 changed.
Do: Read the Issue again, and check that the change still meets it.
Link: https://example.com/DATA-1`);
});

test.each([{ state: "closed" }, { source: "OPS", key: "OPS-5" }] as const)("a text edit survives a simultaneous transition after merge: %j", (fields) => {
  const { write, merge, pending } = linear();
  merge();
  write(1, { ...fields, title: "Export" });
  expect(pending().map(({ fact }) => fact)).toEqual([`the title of ${"key" in fields ? fields.key : "DATA-1"} changed`]);
});

test("closing and reopening an Issue without a merge each ask the user", () => {
  const { write, pending } = linear();
  write(1, { state: "closed" });
  write(1);
  expect(signalMessage(pending())).toBe(`[Lander] Automatic message, not from the user.

Signal 2 from Linear, for DATA-1: DATA-1 is closed.
Do: Ask the user how to go on.
Link: https://example.com/DATA-1

Signal 3 from Linear, for DATA-1: DATA-1 opened again.
Do: Ask the user how to go on.
Link: https://example.com/DATA-1`);
});

test("an Issue that moved between configured teams gives its old and new key", () => {
  const { write, pending } = linear();
  write(1, { key: "OPS-5", source: "OPS", url: "https://example.com/OPS-5" });
  expect(signalMessage(pending())).toBe(`[Lander] Automatic message, not from the user.

Signal 2 from Linear, for OPS-5: DATA-1 moved to OPS as OPS-5.
Do: Ask the user how to go on.
Link: https://example.com/OPS-5`);
});

test.each(["before", "after"])("a merge seen %s the close in the same poll keeps the close on the board only", (when) => {
  const { db, write, pending, merge } = linear();
  if (when === "before") merge();
  write(1, { state: "closed" });
  if (when === "after") {
    expect(pending()).toHaveLength(1);
    merge();
  } else {
    expect(db.query("SELECT action FROM signal WHERE fact = 'DATA-1 is closed'").get()).toEqual({ action: null });
  }
  expect(pending()).toEqual([]);
});

test("only an open blocker asks the agent to wait, and removing its link gives one ready signal", () => {
  const { write, pending } = linear();
  write(2);
  write(3, { state: "closed" });
  write(1, { blockers: ["i2", "i3"] });
  expect(signalMessage(pending())).toBe(`[Lander] Automatic message, not from the user.

Signal 4 from Linear, for DATA-1: DATA-2 blocks DATA-1.
Do: Do not start it before its blocker is done, and ask the user if you started it already.
Link: https://example.com/DATA-1`);
  write(1, { blockers: ["i3"] });
  write(1, { blockers: ["i3"] });
  expect(signalMessage(pending())).toBe(`[Lander] Automatic message, not from the user.

Signal 7 from Lander, for DATA-1: DATA-1 is ready, because no Issue blocks it now.
Do: Start it.
Link: https://example.com/DATA-1`);
});

test("removing one of two links gives no ready signal until the last blocker closes", () => {
  const { write, pending } = linear();
  write(2);
  write(3);
  write(1, { blockers: ["i2", "i3"] });
  write(1, { blockers: ["i3"] });
  expect(pending().map(({ origin }) => origin)).toEqual(["Linear"]);
  write(3, { state: "closed" });
  expect(pending().map(({ origin }) => origin)).toEqual(["Lander"]);
  write(3);
  expect(pending().map(({ id, fact }) => ({ id, fact }))).toEqual([{ id: 10, fact: "DATA-3 blocks DATA-1" }]);
});
