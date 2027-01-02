import { expect, test } from "bun:test";
import { join } from "node:path";
import { endAgent, readAgents } from "../../../src/core/agent.ts";
import type { AbsolutePath } from "../../../src/core/config/user-file.ts";
import { dataFolder, openUserDatabase } from "../../../src/core/database.ts";
import { type FollowUp, readFollowUps } from "../../../src/core/sync/follow-up.ts";
import { readWrites } from "../../../src/core/sync/write.ts";
import { agentOf } from "../../../src/telemetry/agent.ts";
import { board, click, github, keys, select, type Shown } from "./scene.tsx";

const open = "The guide does not name the limit of an export.";
const rule = keys("enter Create the Issue  a other actions  tab next  esc close");

/** The board on the pane of #14, whose agent left two follow-ups and ended. */
async function ended(action: FollowUp["action"] = "create", options?: Parameters<typeof board>[0]): Promise<Shown> {
  const shown = await board(options);
  shown.db.exec(`
    INSERT INTO agent (id, repo_id, harness) VALUES (1, 1, 'fake');
    INSERT INTO work (id, agent_id, issue_id) VALUES (1, 1, 1);
    INSERT INTO follow_up (id, issue_id, agent_id, title, body, action) VALUES (1, 1, 1, 'Name the limit', '${open}', '${action}'), (2, 1, 1, 'Retry the export', 'The export does not retry.', 'create');
  `);
  shown.setup.mockInput.pressKey("R");
  select(shown, github);
  shown.setup.mockInput.pressEnter();
  const running = await shown.waitFor((lines) => lines.some((line) => line.startsWith("  ▸ Lifecycle")));
  expect(running).not.toContain("  Follow-up");
  shown.db.exec("INSERT INTO agent_end (agent_id, ended_at, reason, report) VALUES (1, 3, 'done', 'Done')");
  shown.setup.mockInput.pressKey("R");
  const pane = await shown.waitFor((lines) => lines.includes("  Follow-up"));
  expect(pane.join("\n")).not.toContain("Closing report");
  return shown;
}

/** The text of the lines inside the border of a popup over the pane. */
const inside = (lines: string[]) => lines.map((line) => /│ (.*?) *│/.exec(line)?.[1]);

const results = ({ db }: Shown): FollowUp["result"][] => readFollowUps(db, 1).map(({ result }) => result);
/** The title and the body of each pending create. */
const creates = ({ db }: Shown) => readWrites(db, "pending").flatMap((write) => (write.kind === "create" ? [[write.source, write.value.title, write.value.body]] : []));

test("on a ready Issue the selected follow-up replaces the start key until the user dismisses it", async () => {
  using shown = await board();
  const { db, setup, waitFor } = shown;
  db.exec(`
    INSERT INTO agent (id, repo_id, harness) VALUES (1, 1, 'fake');
    INSERT INTO work (id, agent_id, issue_id) VALUES (1, 1, 1);
    INSERT INTO follow_up (id, issue_id, agent_id, title, body, action) VALUES (1, 1, 1, 'Name the limit', '${open}', 'create');
  `);
  endAgent(db, 1, null, true, 3);
  setup.mockInput.pressKey("R");
  select(shown, github);
  setup.mockInput.pressEnter();
  const ready = await waitFor((lines) => lines.includes("  Follow-up"));
  expect(ready.at(-1)).toBe(keys("⇧enter start  tab field  enter edit  j k wheel scroll  esc close  ? all keys  q quit"));
  for (let step = 0; step < 8; step += 1) setup.mockInput.pressTab();
  const selected = await waitFor((lines) => lines.includes(`› · ${open}`));
  expect(selected.at(-1)).toBe(rule);
  setup.mockInput.pressKey("a");
  await waitFor((lines) => lines.some((line) => line.includes("Dismiss")));
  setup.mockInput.pressArrow("down");
  setup.mockInput.pressArrow("down");
  setup.mockInput.pressEnter();
  const dismissed = await waitFor((lines) => lines.includes(`› · ${open}  dismissed`));
  expect(dismissed.at(-1)).toBe(keys("⇧enter start  tab field  j k wheel scroll  esc close  ? all keys  q quit"));
}, 20_000);

test("enter on a follow-up asks with its title, esc writes nothing, and a yes creates the Issue with the edited title, which a failed create keeps", async () => {
  using shown = await ended();
  const { setup, db, waitFor } = shown;
  // The fields of a GitHub Issue come first: the title, six fields, the heading of the Lifecycle, and then the follow-ups.
  for (let step = 0; step < 8; step += 1) setup.mockInput.pressTab();
  await waitFor((lines) => lines.includes(`› · ${open}`) && lines.at(-1) === rule);
  setup.mockInput.pressEnter();
  const popup = await waitFor((lines) => lines.some((line) => line.includes("New Issue in data")));
  const top = popup.findIndex((line) => line.includes("New Issue in data"));
  expect(inside(popup.slice(top + 1, top + 5))).toEqual(["Title", "Name the limit▏", "Lander creates this Issue in acme/data.", " enter Create    esc Cancel"]);
  setup.mockInput.pressKey("!");
  await waitFor((lines) => lines.some((line) => line.includes("Name the limit!▏")));
  setup.mockInput.pressEscape();
  await waitFor((lines) => !lines.some((line) => line.includes("New Issue in data")));
  expect(creates(shown)).toEqual([]);

  setup.mockInput.pressEnter();
  await waitFor((lines) => lines.some((line) => line.includes("Name the limit▏")));
  setup.mockInput.pressKey("!");
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines.includes(`› · ${open}  ◌ pending`));
  expect(creates(shown)).toEqual([["acme/data", "Name the limit!", `${open}\n\nFound during the work on #14.`]]);
  // A used follow-up has no action, so enter and `a` open nothing and add no second create.
  setup.mockInput.pressEnter();
  setup.mockInput.pressKey("a");
  await setup.renderOnce();
  expect(creates(shown)).toHaveLength(1);

  db.exec("UPDATE write SET outcome = 'failed', reason = 'HTTP 403: no access', settled_at = 5");
  setup.mockInput.pressKey("R");
  await waitFor((lines) => lines.includes("    ✕ failed  HTTP 403: no access") && lines.includes('    → Proposed: create an Issue, "Name the limit!"'));
}, 20_000);

test("the create goes to the source that the confirm names, also when the Issue moved while the confirm was open, and backspace removes a whole emoji of the title", async () => {
  using shown = await ended();
  const { db, setup, waitFor } = shown;
  db.exec("UPDATE follow_up SET title = 'Name the limit 🍎' WHERE id = 1");
  await click(shown, "Create the Issue");
  await waitFor((lines) => lines.some((line) => line.includes("in acme/data.")));
  db.exec("UPDATE issue SET source = 'acme/other' WHERE id = 1");
  setup.mockInput.pressBackspace();
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines.some((line) => line.includes("◌ pending")));
  expect(creates(shown).map(([source, title]) => [source, title])).toEqual([["acme/data", "Name the limit"]]);
}, 20_000);

test("tab scrolls to the buttons of a follow-up whose text is higher than the pane", async () => {
  using shown = await ended();
  const { db, setup, waitFor } = shown;
  db.run("UPDATE follow_up SET body = ? WHERE id = 1", [Array.from({ length: 60 }, (_, at) => `Step ${at + 1}.`).join("\n")]);
  for (let step = 0; step < 8; step += 1) setup.mockInput.pressTab();
  const lines = await waitFor((pane) => pane.includes("       enter Create the Issue    a Other actions"));
  expect(lines).toContain("    Step 60.");
}, 20_000);

test("a click on the button of a follow-up that is not selected and a click on the button of its confirm create its Issue, and a click on Cancel writes nothing", async () => {
  using shown = await ended();
  const { waitFor } = shown;
  await click(shown, "Create the Issue");
  await click(shown, "Cancel");
  await waitFor((lines) => !lines.some((line) => line.includes("Cancel")) && lines.includes(`› · ${open}`));
  expect(creates(shown)).toEqual([]);
  await click(shown, "Create the Issue");
  await click(shown, "enter Create ");
  await waitFor((lines) => lines.includes(`› · ${open}  ◌ pending`));
  expect(creates(shown).map(([, title]) => title)).toEqual(["Name the limit"]);
}, 20_000);

test("the other actions of a follow-up go back from the confirm of the create with esc, and dismiss hides its actions with no question and no write", async () => {
  using shown = await ended();
  const { setup, waitFor } = shown;
  await click(shown, "Other actions");
  const popup = await waitFor((lines) => lines.some((line) => line.includes("#14 › Follow-up")));
  const top = popup.findIndex((line) => line.includes("#14 › Follow-up"));
  expect(inside(popup.slice(top + 1, top + 6))).toEqual([open, "", "› Create an Issue only  proposed", "  Create an Issue and start an agent", "  Dismiss"]);
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines.some((line) => line.includes("enter Create    esc Back")));
  setup.mockInput.pressEscape();
  await waitFor((lines) => lines.some((line) => line.includes("#14 › Follow-up")));
  setup.mockInput.pressArrow("down");
  setup.mockInput.pressArrow("down");
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines.includes(`› · ${open}  dismissed`));
  expect(results(shown)).toEqual([{ kind: "dismissed" }, { kind: "open", failure: null }]);
  expect(readWrites(shown.db, "pending")).toEqual([]);
}, 20_000);

/** Confirm the proposed start once, leaving the create for telemetry. */
async function confirmStart(shown: Shown) {
  const { setup, waitFor } = shown;
  for (let step = 0; step < 8; step += 1) setup.mockInput.pressTab();
  const pane = await waitFor((lines) => lines.includes(`› · ${open}`));
  expect(pane).toContain("       enter Start an agent    a Other actions");
  setup.mockInput.pressEnter();
  const popup = await waitFor((lines) => lines.some((line) => line.includes("New Issue in data")));
  const top = popup.findIndex((line) => line.includes("New Issue in data"));
  expect(inside(popup.slice(top + 1, top + 5))).toEqual(["Title", "Name the limit▏", "Lander creates this Issue in acme/data, then starts an agent on it.", " enter Create and start    esc Cancel"]);
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines.includes(`› · ${open}  ◌ pending, agent starts`));
  expect(creates(shown)).toEqual([["acme/data", "Name the limit", `${open}\n\nFound during the work on #14.`]]);
  expect(shown.starts).toHaveLength(0);
}

/** Telemetry links the create to #57. The older #15 has the same title. */
function settle({ db }: Pick<Shown, "db">) {
  db.exec(`
    UPDATE issue SET title = 'Name the limit' WHERE id = 2;
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state, phase)
      VALUES (5, 1, 'github', 'acme/data', 'i57', '#57', 'Name the limit', '${open}', 'https://github.com/acme/data/issues/57', 'open', 'backlog');
    UPDATE write SET issue_id = 5, outcome = 'done', settled_at = 5 WHERE kind = 'create';
  `);
}

test("one confirm starts one agent on the Issue of the create, not another Issue with the same title", async () => {
  using shown = await ended("start");
  await confirmStart(shown);
  settle(shown);
  shown.setup.mockInput.pressKey("R");
  await shown.waitFor((lines) => lines.includes(`› · ${open}  → #57`));
  shown.setup.mockInput.pressKey("R");
  await shown.setup.renderOnce();
  expect(shown.starts).toHaveLength(1);
  expect(shown.openTabs()).toHaveLength(1);
  expect(readAgents(shown.db, shown.control.config)).toHaveLength(1);
  expect(shown.db.query("SELECT issue_id FROM work WHERE agent_id <> 1").all()).toEqual([{ issue_id: 5 }]);
}, 20_000);

test("a failed create starts no agent and offers the proposal again with the reason", async () => {
  using shown = await ended("start");
  await confirmStart(shown);
  shown.db.exec("UPDATE write SET outcome = 'failed', reason = 'HTTP 403: no access', settled_at = 5");
  shown.setup.mockInput.pressKey("R");
  const lines = await shown.waitFor((pane) => pane.includes("    ✕ failed  HTTP 403: no access"));
  expect(lines).toContain("       enter Start an agent    a Other actions");
  expect(shown.starts).toHaveLength(0);
}, 20_000);

test("a closed Issue stays with its link and the reason no agent started", async () => {
  using shown = await ended("start");
  await confirmStart(shown);
  settle(shown);
  shown.db.exec("UPDATE issue SET state = 'closed', phase = 'completed' WHERE id = 5");
  shown.setup.mockInput.pressKey("R");
  const lines = await shown.waitFor((pane) => pane.includes("    ✕ failed  The Issue #57 is closed, so Lander started no agent."));
  expect(lines).toContain(`› · ${open}  → #57`);
  expect(shown.db.query("SELECT key, state FROM issue WHERE id = 5").get()).toEqual({ key: "#57", state: "closed" });
  expect(shown.starts).toHaveLength(0);
}, 20_000);

test("a doctor fault leaves the new Issue and shows the failure under its link", async () => {
  using shown = await ended("start", { faultsOf: async () => [{ fault: "Rex does not run.", repair: "rex server start" }] });
  await confirmStart(shown);
  settle(shown);
  shown.setup.mockInput.pressKey("R");
  const lines = await shown.waitFor((pane) => pane.includes("    ✕ failed  The agent did not start. Rex does not run. Repair: rex server start"));
  expect(lines).toContain(`› · ${open}  → #57`);
  expect(shown.starts).toHaveLength(0);
  expect(shown.openTabs()).toHaveLength(0);
}, 20_000);

test("a restart before the create settles leaves the new Issue with no agent, also after a second restart", async () => {
  using shown = await ended("start");
  await confirmStart(shown);
  const restarted = await shown.restart();
  // The pending create has its own line above Billing.
  select({ ...shown, ...restarted }, github + 1);
  restarted.setup.mockInput.pressEnter();
  await restarted.waitFor((lines) => lines.includes(`  · ${open}  ◌ pending`));
  settle(shown);
  restarted.setup.mockInput.pressKey("R");
  const noAgent = (lines: string[]) => lines.includes(`  · ${open}  → #57  no agent`);
  await restarted.waitFor(noAgent);
  const again = await shown.restart();
  select({ ...shown, ...again }, github);
  again.setup.mockInput.pressEnter();
  await again.waitFor(noAgent);
  expect(shown.db.query("SELECT issue_id FROM write WHERE kind = 'create'").all()).toEqual([{ issue_id: 5 }]);
  expect(shown.starts).toHaveLength(0);
}, 20_000);

test("a on a proposed start offers both actions and Dismiss, and create only starts nothing", async () => {
  using shown = await ended("start");
  const { setup, waitFor } = shown;
  for (let step = 0; step < 8; step += 1) setup.mockInput.pressTab();
  setup.mockInput.pressKey("a");
  const popup = await waitFor((lines) => lines.some((line) => line.includes("#14 › Follow-up")));
  const top = popup.findIndex((line) => line.includes("#14 › Follow-up"));
  expect(inside(popup.slice(top + 1, top + 6))).toEqual([open, "", "› Create an Issue and start an agent  proposed", "  Create an Issue only", "  Dismiss"]);
  setup.mockInput.pressArrow("down");
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines.some((line) => line.includes("enter Create    esc Back")));
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines.includes(`› · ${open}  ◌ pending`));
  settle(shown);
  setup.mockInput.pressKey("R");
  await waitFor((lines) => lines.includes(`› · ${open}  → #57`));
  expect(shown.starts).toHaveLength(0);
}, 20_000);

test("a blocker question waits for the edited confirm of another follow-up to close", async () => {
  using shown = await ended("start");
  await confirmStart(shown);
  const { setup, waitFor } = shown;
  setup.mockInput.pressTab();
  setup.mockInput.pressEnter();
  setup.mockInput.pressKey("!");
  const edited = "Retry the export!▏";
  await waitFor((lines) => inside(lines).includes(edited));
  using db = openUserDatabase(shown.home);
  db.transaction(() => {
    settle({ db });
    db.exec("INSERT INTO blocked_by (issue_id, blocker_id) VALUES (5, 2)");
  })();
  const popup = await waitFor((lines) => lines.some((line) => line.includes("→ #57  no agent")));
  expect(inside(popup)).toContain(edited);
  expect(shown.starts).toHaveLength(0);
  setup.mockInput.pressEscape();
  await waitFor((lines) => lines.join(" ").includes("#57 is blocked by #15. Start an agent for #57 anyway?"));
  setup.mockInput.pressKey("y");
  await waitFor((lines) => lines.includes(`  · ${open}  → #57`));
  expect(shown.starts).toHaveLength(1);
  expect(creates(shown)).toEqual([]);
}, 20_000);

test("an open blocker needs a yes and a tab that exits before its session leaves the failure on the item", async () => {
  using shown = await ended("start");
  const { db, setup, waitFor, fake, home, control } = shown;
  fake.distrust(join(dataFolder(home), "worktrees", "data", "57") as AbsolutePath);
  await confirmStart(shown);
  settle(shown);
  db.exec("INSERT INTO blocked_by (issue_id, blocker_id) VALUES (5, 2)");
  setup.mockInput.pressKey("R");
  await waitFor((lines) => lines.join(" ").includes("#57 is blocked by #15. Start an agent for #57 anyway?"));
  expect(shown.starts).toHaveLength(0);
  setup.mockInput.pressKey("y");
  await waitFor((lines) => lines.includes(`› · ${open}  → #57`));
  const [row] = readAgents(db, control.config);
  if (row === undefined) throw new Error("No agent runs.");
  fake.exit(agentOf(row));
  const failed = await waitFor((lines) => lines.some((line) => line.startsWith("    ✕ failed  Agent 2 did not start, because its harness gave no session.")));
  expect(failed).toContain(`› · ${open}  → #57`);
  expect(readAgents(db, control.config)).toHaveLength(0);
}, 20_000);
