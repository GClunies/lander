import { expect, test } from "bun:test";
import { type FollowUp, readFollowUps } from "../../../src/core/sync/follow-up.ts";
import { readWrites } from "../../../src/core/sync/write.ts";
import { board, github, keys, select, type Shown } from "./scene.tsx";

const open = "The guide does not name the limit of an export.";
const rule = keys("enter Create the Issue  a other actions  tab next  esc close");

/** The board on the pane of #14, whose agent left two follow-ups and ended. */
async function ended(): Promise<Shown> {
  const shown = await board();
  shown.db.exec(`
    INSERT INTO agent (id, repo_id, harness) VALUES (1, 1, 'fake');
    INSERT INTO work (id, agent_id, issue_id) VALUES (1, 1, 1);
    INSERT INTO follow_up (id, issue_id, agent_id, title, body) VALUES (1, 1, 1, 'Name the limit', '${open}'), (2, 1, 1, 'Retry the export', 'The export does not retry.');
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

/** Clicks the button whose label is `label`, the first one from the top. */
async function click({ setup, waitFor }: Shown, label: string) {
  const lines = await waitFor((shown) => shown.some((line) => line.includes(label)));
  const y = lines.findIndex((line) => line.includes(label));
  await setup.mockMouse.click(Bun.stringWidth(lines[y]?.slice(0, lines[y].indexOf(label)) ?? "") + 1, y);
}

/** The text of the lines inside the border of a popup over the pane. */
const inside = (lines: string[]) => lines.map((line) => /│ (.*?) *│/.exec(line)?.[1]);

const results = ({ db }: Shown): FollowUp["result"][] => readFollowUps(db, 1).map(({ result }) => result);
/** The title and the body of each pending create. */
const creates = ({ db }: Shown) => readWrites(db, "pending").flatMap((write) => (write.kind === "create" ? [[write.source, write.value.title, write.value.body]] : []));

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
  expect(inside(popup.slice(top + 1, top + 5))).toEqual([open, "", "› Create the Issue  proposed", "  Dismiss"]);
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines.some((line) => line.includes("enter Create    esc Back")));
  setup.mockInput.pressEscape();
  await waitFor((lines) => lines.some((line) => line.includes("#14 › Follow-up")));
  setup.mockInput.pressArrow("down");
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines.includes(`› · ${open}  dismissed`));
  expect(results(shown)).toEqual([{ kind: "dismissed" }, { kind: "open", failure: null }]);
  expect(readWrites(shown.db, "pending")).toEqual([]);
}, 20_000);
