import { expect, test } from "bun:test";
import { endAgent } from "../../../../src/core/agent.ts";
import { openUserDatabase } from "../../../../src/core/database.ts";
import { readWrites } from "../../../../src/core/sync/write.ts";
import { board, github, inside, keys, select, type Shown } from "../scene.tsx";

const workflow = ".github/workflows/checks.yml";
const sha = "abcdef0123456789abcdef0123456789abcdef01";
const url = "https://github.com/acme/data/actions/runs/416";
const rule = keys("enter Re-run the failed jobs  a other actions  tab next  esc close");
const buttons = "       enter Re-run the failed jobs    a Other actions";

/** Selects the failure on #14 after its agent ends. */
async function selectFailure(shown: Shown) {
  const { db, setup, waitFor } = shown;
  db.exec(`
    INSERT INTO agent (id, repo_id, harness, block, folder, started_at) VALUES (1, 1, 'fake', 'block-14', '${shown.home}', 1);
    INSERT INTO work (id, agent_id, issue_id) VALUES (1, 1, 1);
    INSERT INTO pull_request (github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state, base_branch, merge_sha, push_runs_read)
      VALUES ('acme/data', 12, 'change', 1, 1, 'h1', 1, 'merged', 'main', '${sha}', 1);
    INSERT INTO signal (source_id, step, observed_at, pull_request_id, fact, url)
      VALUES ('pull_request:acme/data#12:merged:${sha}', 'merged', 2, 1, 'PR 12 merged', 'https://github.com/acme/data/pull/12');
    INSERT INTO workflow_run (id, source_id, github_repo, workflow, branch, commit_sha, event, state, url)
      VALUES (7, '416', 'acme/data', '${workflow}', 'main', '${sha}', 'push', 'failed', '${url}');
  `);
  const input = setup.mockInput;
  input.pressKey("R");
  select(shown, github);
  input.pressEnter();
  const running = await waitFor((lines) => lines.some((line) => line.includes("checks job failed on main")));
  expect(running.join("\n")).not.toContain("Re-run the failed jobs");
  expect(endAgent(db, 1, "block-14", true, 3)).toBe("ended");
  input.pressKey("R");
  for (let step = 0; step < 8; step += 1) input.pressTab();
  const pane = await waitFor((lines) => lines.at(-1) === rule);
  expect(pane).toContain(buttons);
  expect(pane).toContain("› ✕ CI failed on main at abcdef0 after the merge: the checks job.");
}

/** Clicks the first button with this label. */
async function click({ setup, waitFor }: Shown, label: string) {
  const lines = await waitFor((pane) => pane.some((line) => line.includes(label)));
  const y = lines.findIndex((line) => line.includes(label));
  await setup.mockMouse.click(Bun.stringWidth(lines[y]?.slice(0, lines[y].indexOf(label)) ?? "") + 1, y);
}

test("QA offers one re-run after the agent ends, restores it on refusal and follows the next attempt without a key", async () => {
  using shown = await board();
  await selectFailure(shown);
  const { db, setup, waitFor } = shown;
  const input = setup.mockInput;
  const reruns = db.query("SELECT workflow_run_id, attempt, outcome FROM workflow_rerun ORDER BY id");
  const pending = { workflow_run_id: 7, attempt: 1, outcome: null };
  input.pressEnter();
  await waitFor((lines) => lines.some((line) => line.includes("enter Confirm    esc Cancel")));
  input.pressEscape();
  await waitFor((lines) => lines.at(-1) === rule && lines.includes(buttons));
  expect(reruns.all()).toEqual([]);
  input.pressEnter();
  await waitFor((lines) => lines.some((line) => line.includes("enter Confirm    esc Cancel")));
  input.pressEnter();
  const queued = await waitFor((lines) => lines.some((line) => line.includes("◌ pending")));
  expect(queued.join("\n")).not.toContain("Re-run the failed jobs");
  expect(queued.join("\n")).not.toContain("Other actions");
  expect(reruns.all()).toEqual([pending]);
  input.pressEnter();
  input.pressKey("a");
  await setup.renderOnce();
  expect(reruns.all()).toEqual([pending]);

  using other = openUserDatabase(shown.home);
  const reason = "GitHub refused the re-run: too old";
  other.run("UPDATE workflow_rerun SET outcome = 'failed', settled_at = ?, reason = ?", [Date.now(), reason]);
  const refused = await waitFor((lines) => lines.includes(buttons) && lines.slice(-3).join(" ").includes("Failed: re-run"));
  expect(refused).toContain(`    ✕ failed  ${reason}`);
  expect(refused.slice(-3).join(" ")).toContain(reason);
  await click(shown, "Re-run the failed jobs");
  await click(shown, "enter Confirm");
  await waitFor((lines) => lines.some((line) => line.includes("◌ pending")));
  expect(reruns.all()).toEqual([{ ...pending, outcome: "failed" }, pending]);
  other.transaction(() => {
    other.run("UPDATE workflow_run SET attempt = 2, state = 'running' WHERE id = 7");
    other.run("UPDATE workflow_rerun SET outcome = 'done', settled_at = ? WHERE outcome IS NULL", [Date.now()]);
  })();
  await waitFor((lines) => lines.some((line) => line.includes("◑ QA")));
  other.run("UPDATE workflow_run SET state = 'passed' WHERE id = 7");
  const done = await waitFor((lines) => lines.some((line) => line.includes("✓ QA") && line.includes("✓ Done")));
  expect(done.join("\n")).toContain("› ▸ Lifecycle");
  input.pressEnter();
  await waitFor((lines) => lines.some((line) => line.startsWith("› ▾ Lifecycle")));
  input.pressTab();
  await waitFor((lines) => lines.includes("› Description"));
  input.pressTab({ shift: true });
  input.pressTab({ shift: true });
  await waitFor((lines) => lines.some((line) => line.includes("› Milestone")));
}, 20_000);

test("Other actions lets the user edit the title and create only an Issue with the failed run details", async () => {
  using shown = await board();
  await selectFailure(shown);
  const { db, setup, waitFor } = shown;
  const input = setup.mockInput;
  const menu = () => waitFor((lines) => lines.some((line) => line.includes("#14 › Lifecycle › QA")));
  const title = "CI on main: the checks job failed at abcdef0";
  input.pressKey("a");
  const choices = inside(await menu());
  expect(choices).toContain("› Re-run the failed jobs  proposed");
  expect(choices).toContain("  Create an Issue only");
  input.pressArrow("down");
  input.pressEnter();
  await waitFor((lines) => lines.some((line) => line.includes("enter Create    esc Back")));
  input.pressEscape();
  await menu();
  expect(readWrites(db, "pending")).toEqual([]);
  input.pressEnter();
  await waitFor((lines) => lines.some((line) => line.includes(`${title}▏`)));
  input.pressKey("!");
  input.pressEnter();
  await waitFor((lines) => lines.some((line) => line.includes("Pending:")));
  const writes = readWrites(db, "pending");
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({ kind: "create", source: "acme/data", value: { title: `${title}!`, body: expect.stringContaining(`Workflow: ${workflow}\nCommit: ${sha}\nRun: ${url}`) } });
  expect(db.query("SELECT id FROM workflow_rerun").all()).toEqual([]);
}, 20_000);
