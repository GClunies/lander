import { expect, test } from "bun:test";
import { readWrites } from "../../../../src/core/sync/write.ts";
import { board, click, github, linear, select } from "../scene.tsx";

/** The Issue has a merged PR in a Repo with no QA rungs, and its agent ended. */
async function done(at: number, closed = false) {
  const shown = await board();
  const id = at === github ? 1 : 3;
  shown.db.exec(`
    INSERT INTO agent (id, repo_id, harness) VALUES (1, 1, 'fake');
    INSERT INTO work (id, agent_id, issue_id) VALUES (1, 1, ${id});
    INSERT INTO pull_request (github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state, merge_sha, push_runs_read)
      VALUES ('acme/data', 12, 'change', 1, 0, 'h1', 0, 'merged', 'm1', 1);
    INSERT INTO signal (source_id, step, observed_at, pull_request_id, origin, fact, url) VALUES ('pull_request:acme/data#12:merged:m1', 'merged', 1, 1, 'GitHub', 'PR 12 merged', 'https://github.com/acme/data/pull/12');
    INSERT INTO agent_end (agent_id, ended_at, reason, report) VALUES (1, 3, 'done', 'Done');
  `);
  if (closed) {
    shown.db.run("UPDATE issue SET state = 'closed', phase = 'completed' WHERE id = ?", [id]);
    shown.setup.mockInput.pressKey("d");
  }
  shown.setup.mockInput.pressKey("R");
  select(shown, at);
  shown.setup.mockInput.pressEnter();
  return shown;
}

test("after the agent ends, tab reaches Close the Issue, escape cancels and enter confirms one GitHub close", async () => {
  using shown = await done(github);
  const { db, setup, waitFor } = shown;
  db.exec("INSERT INTO follow_up (issue_id, agent_id, title, body) VALUES (1, 1, 'Retry the export', 'The export does not retry.')");
  await waitFor((lines) => lines.some((line) => line.includes("Needs you: close the Issue.")));
  for (let step = 0; step < 8; step += 1) setup.mockInput.pressTab();
  const selected = await waitFor((lines) => lines.at(-1)?.includes("enter Close the Issue") === true);
  expect(selected.at(-1)).not.toContain("other actions");
  setup.mockInput.pressEnter();
  const popup = await waitFor((lines) => lines.some((line) => line.includes("Close #14")));
  expect(popup.join("\n")).toContain("as Completed in acme/data.");
  setup.mockInput.pressEscape();
  await waitFor((lines) => !lines.some((line) => line.includes("Close #14")));
  expect(readWrites(db, "pending")).toEqual([]);
  setup.mockInput.pressEnter();
  setup.mockInput.pressEnter();
  const pending = await waitFor((lines) => lines.some((line) => line.includes("Lander closes the Issue.")));
  expect(pending.join("\n")).toContain("◌ pending");
  expect(pending.join("\n")).not.toContain("Close the Issue");
  expect(readWrites(db, "pending")).toMatchObject([{ issue_id: 1, field: "state", value: "closed" }]);
  expect(pending.join("\n")).toContain("› ▸ Lifecycle");
  setup.mockInput.pressTab();
  await waitFor((lines) => lines.includes("› · The export does not retry."));
});

test("a click on Close the Issue for Linear lets the user cancel or confirm the first completed status", async () => {
  using shown = await done(linear);
  await click(shown, "Close the Issue");
  const popup = await shown.waitFor((lines) => lines.some((line) => line.includes("Close DATA-1")));
  expect(popup.join("\n")).toContain("first completed status");
  await click(shown, "esc Cancel");
  await shown.waitFor((lines) => !lines.some((line) => line.includes("Close DATA-1")));
  expect(readWrites(shown.db, "pending")).toEqual([]);
  await click(shown, "Close the Issue");
  await click(shown, "enter Close ");
  const pending = await shown.waitFor((lines) => lines.some((line) => line.includes("◌ pending")));
  expect(pending.join("\n")).not.toContain("Close the Issue");
  expect(readWrites(shown.db, "pending")).toMatchObject([{ issue_id: 3, field: "status", value: { project: null, name: null } }]);
});

test("an Issue that GitHub closed at merge has Done and no close action", async () => {
  using shown = await done(github, true);
  const pane = await shown.waitFor((lines) => lines.some((line) => line.includes("✓ Done")));
  expect(pane.join("\n")).not.toMatch(/Needs you:|! Done|Close the Issue/);
});
