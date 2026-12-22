import { expect, test } from "bun:test";
import { openDatabase, userDatabaseFile } from "../../../src/core/database.ts";
import { readDrafts, saveDraft, storeDraft } from "../../../src/core/sync/draft.ts";
import { readProjectValues } from "../../../src/core/sync/values.ts";
import { addEdit, readWrites } from "../../../src/core/sync/write.ts";
import { board, github, height, inside, select, type Shown, width } from "./scene.tsx";

/** The rule on the last line of the board, with the key hints at the right. */
const keys = (hints: string) => ` ${"─".repeat(width - 6 - hints.length)} ${hints} ──`;

/** A connection of another process, as telemetry writes with its own. */
function telemetryOf({ home }: Shown) {
  return openDatabase(userDatabaseFile(home));
}

const issue = { kind: "issue", id: 1 } as const;

test("the detail pane of a Project shows its summary, its Issues, its drafts, its writes newest first, and its body as SQLite holds them", async () => {
  using shown = await board();
  const { setup, waitFor } = shown;
  const telemetry = telemetryOf(shown);
  telemetry.run("UPDATE project SET summary = ?, body = ? WHERE id = 1", ["The billing work of 2027.", "First line.\nSecond line."]);
  telemetry.run("UPDATE project SET summary = ?, body = ? WHERE id = 2", ["The payments work.", "* one\n* two"]);
  const failed = addEdit(telemetry, readProjectValues(telemetry, 1), { field: "summary", kind: "set", value: "The billing work of 2028." }, Date.now());
  telemetry.run("UPDATE write SET settled_at = ?, outcome = 'failed', reason = ? WHERE id = ?", [Date.now(), "GitHub refused the summary: Resource not accessible by integration.", failed]);
  addEdit(telemetry, readProjectValues(telemetry, 1), { field: "body", kind: "set", value: "First line.\nSecond line.\nThird line." }, Date.now());
  storeDraft(telemetry, { target: { kind: "project", id: 1 }, field: "body", base: "First line.\nSecond line.", text: "First line.\nSecond line, mine." }, Date.now());
  telemetry.close();

  select(shown, 1);
  setup.mockInput.pressEnter();
  const pane = await waitFor((lines) => lines.some((line) => line === " Drafts"));
  const top = pane.findIndex((line) => line.startsWith(" Billing"));
  expect(pane.slice(top, top + 21)).toEqual([
    " Billing  0/1 done",
    " https://github.com/orgs/acme/projects/3",
    "",
    " Summary",
    "  The billing work of 2027.",
    "",
    " Issues",
    "   #14  One agent for one Issue  ○ planned",
    "",
    " Drafts",
    " body     not saved",
    "",
    " Writes",
    "  now  ◌ pending  body",
    "  now  ✕ failed   summary",
    "                  GitHub refused the summary: Resource not accessible by integration.",
    "",
    " Body",
    "  First line.",
    "  Second line.",
    "",
  ]);

  setup.mockInput.pressEscape();
  select(shown, 3);
  setup.mockInput.pressEnter();
  const linear = await waitFor((lines) => lines.some((line) => line.startsWith(" Payments")));
  const start = linear.findIndex((line) => line.startsWith(" Payments"));
  expect(linear.slice(start, start + 13)).toEqual([
    " Payments  0/1 done",
    " https://linear.app/acme/project/payments",
    "",
    " Summary",
    "  The payments work.",
    "",
    " Issues",
    "   DATA-1  Rate limit the login  ○ planned",
    "",
    " Body",
    "  * one",
    "  * two",
    "",
  ]);
}, 20_000);

test("e on a Project line and in the detail pane of a Project opens the summary and the body of the Project with their values", async () => {
  using shown = await board();
  const { setup, waitFor } = shown;
  const telemetry = telemetryOf(shown);
  telemetry.run("UPDATE project SET summary = ?, body = ? WHERE id = 1", ["The billing work of 2027.", "First line.\nSecond line."]);
  telemetry.close();
  const form = [`› summary  The billing work of 2027.`, "  body     First line. Second line."];

  select(shown, 1);
  setup.mockInput.pressKey("e");
  const fromLine = await waitFor((lines) => lines.some((line) => line.includes('Edit the Project "Billing"')));
  expect(fromLine[3]?.trim()).toStartWith('╭─ Edit the Project "Billing" ─');
  expect(inside(fromLine.slice(4, 6))).toEqual(form);
  expect(fromLine[height - 1]).toBe(keys("j k move  enter choose  esc close"));
  setup.mockInput.pressEscape();
  await waitFor((lines) => !lines.some((line) => line.includes("Edit the Project")));

  // In the detail pane, e edits the Project of the pane, also when the selection of the list moved.
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines.some((line) => line === " Summary"));
  setup.mockInput.pressKey("e");
  const fromPane = await waitFor((lines) => lines.some((line) => line.includes('Edit the Project "Billing"')));
  expect(inside(fromPane.slice(4, 6))).toEqual(form);
  setup.mockInput.pressEscape();

  setup.mockInput.pressEscape();
  select(shown, 3);
  setup.mockInput.pressKey("e");
  const linear = await waitFor((lines) => lines.some((line) => line.includes('Edit the Project "Payments"')));
  expect(inside(linear.slice(4, 6))).toEqual(["› summary  none", "  body     none"]);
}, 20_000);

test("a draft whose base is not the stored text shows in the detail pane of the Issue, the field opens the draft step with the change, and Discard my text drops it", async () => {
  using shown = await board();
  const { setup, db, waitFor } = shown;
  // A save that telemetry skipped, because the body changed in GitHub: the draft keeps the text of the user, with the base it started from.
  const telemetry = telemetryOf(shown);
  const write = saveDraft(telemetry, { target: issue, field: "body", base: "Write one agent row.", text: "Write one agent row, with its tab." }, Date.now());
  telemetry.run("UPDATE write SET settled_at = ?, outcome = 'skipped', reason = 'The body on GitHub changed.' WHERE id = ?", [Date.now(), write]);
  telemetry.run("UPDATE issue SET body = 'Write one agent row for each Issue.' WHERE id = 1");
  telemetry.close();

  select(shown, github);
  setup.mockInput.pressEnter();
  const pane = await waitFor((lines) => lines.some((line) => line === " Drafts"));
  const drafts = pane.indexOf(" Drafts");
  expect(pane.slice(drafts, drafts + 2)).toEqual([" Drafts", " body     kept      The body on GitHub changed. The body changed in GitHub since you started."]);

  setup.mockInput.pressKey("e");
  await waitFor((lines) => lines.some((line) => line.includes("Edit #14")));
  setup.mockInput.pressKey("j");
  setup.mockInput.pressEnter();
  const step = await waitFor((lines) => lines.some((line) => line.includes("Edit #14 › body")));
  expect(inside(step.slice(4, 12))).toEqual([
    "The body changed in GitHub since you started. Edit my text saves over that change.",
    "",
    "The body of #14 has text that Lander did not save in GitHub yet.",
    "State: kept. The body on GitHub changed.",
    "",
    "› Edit my text",
    "  Edit the text of GitHub",
    "  Discard my text",
  ]);
  expect(step[height - 1]).toBe(keys("↑ ↓ move  j k scroll  enter choose  esc back"));

  setup.mockInput.pressArrow("down");
  setup.mockInput.pressArrow("down");
  setup.mockInput.pressEnter();
  const fields = await waitFor((lines) => !lines.some((line) => line.includes("Discard my text")));
  expect(inside(fields.slice(4, 6))).toEqual(["  title       One agent for one Issue", "› body        Write one agent row for each Issue."]);
  expect(readDrafts(db, issue)).toEqual([]);
  setup.mockInput.pressEscape();
  await waitFor((lines) => !lines.some((line) => line === " Drafts") && lines.some((line) => line === " Body"));
}, 20_000);

test("each change of the title stores the draft, a save links it to its write, a failed save keeps it, and the field then starts from it", async () => {
  using shown = await board();
  const { setup, db, waitFor } = shown;
  const draftOf = () => readDrafts(db, issue).map(({ field, base, text, write }) => ({ field, base, text, write: write?.id ?? null }));
  select(shown, github);
  setup.mockInput.pressKey("e");
  await waitFor((lines) => lines.some((line) => line.includes("Edit #14")));
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines.some((line) => line.includes("Edit #14 › title")));
  // Opening the field stores nothing: only a change does.
  expect(draftOf()).toEqual([]);
  await setup.mockInput.typeText("!");
  await waitFor(() => draftOf()[0]?.text === "One agent for one Issue!");
  expect(draftOf()).toEqual([{ field: "title", base: "One agent for one Issue", text: "One agent for one Issue!", write: null }]);

  setup.mockInput.pressEnter();
  await waitFor((lines) => lines[height - 1]?.includes("Pending") === true);
  const write = readWrites(db, { issue: 1 }).at(-1);
  expect(write).toMatchObject({ field: "title", kind: "set", base: "One agent for one Issue", value: "One agent for one Issue!", outcome: null });
  expect(draftOf()).toEqual([{ field: "title", base: "One agent for one Issue", text: "One agent for one Issue!", write: write?.id ?? -1 }]);

  // While the save is pending, the step offers no discard, because telemetry sends the write.
  setup.mockInput.pressKey("e");
  await waitFor((lines) => lines.some((line) => line.includes("Edit #14")));
  setup.mockInput.pressEnter();
  const saving = await waitFor((lines) => lines.some((line) => line.includes("Edit my text")));
  expect(inside(saving.slice(4, 9))).toEqual(["The title of #14 has text that Lander did not save in GitHub yet.", "State: saving.", "", "› Edit my text", "  Edit the text of GitHub"]);
  expect(saving.some((line) => line.includes("Discard my text"))).toBe(false);
  setup.mockInput.pressEscape();
  setup.mockInput.pressEscape();
  await waitFor((lines) => !lines.some((line) => line.includes("Edit #14")));

  const telemetry = telemetryOf(shown);
  telemetry.run("UPDATE write SET settled_at = ?, outcome = 'failed', reason = 'GitHub refused the title: Resource not accessible by integration.' WHERE id = ?", [Date.now(), write?.id ?? -1]);
  telemetry.close();
  await waitFor((lines) => lines.some((line) => line.includes("Failed:")));
  expect(draftOf()).toHaveLength(1);

  setup.mockInput.pressKey("e");
  await waitFor((lines) => lines.some((line) => line.includes("Edit #14")));
  setup.mockInput.pressEnter();
  const step = await waitFor((lines) => lines.some((line) => line.includes("Edit my text")));
  expect(inside(step.slice(4, 6))).toEqual(["The title of #14 has text that Lander did not save in GitHub yet.", "State: kept. GitHub refused the title: Resource not accessible by integration."]);
  // `Edit the text of GitHub` starts from the stored title, and leaving it with no change keeps the draft.
  setup.mockInput.pressArrow("down");
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines.some((line) => line.includes("One agent for one Issue▏")));
  setup.mockInput.pressEscape();
  await waitFor((lines) => lines.some((line) => line.includes("Edit my text")));
  setup.mockInput.pressArrow("up");
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines.some((line) => line.includes("One agent for one Issue!▏")));
  expect(draftOf()[0]?.text).toBe("One agent for one Issue!");

  // esc after a change shows the step of the draft that the change stored, and Edit my text starts from it.
  await setup.mockInput.typeText("?");
  await waitFor(() => draftOf()[0]?.text === "One agent for one Issue!?");
  setup.mockInput.pressEscape();
  const again = await waitFor((lines) => lines.some((line) => line.includes("Edit my text")));
  expect(inside(again.slice(4, 6))).toEqual(["The title of #14 has text that Lander did not save in GitHub yet.", "State: not saved."]);
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines.some((line) => line.includes("One agent for one Issue!?▏")));

  // A save that Lander refuses keeps the form open with the reason, and the draft keeps the text.
  for (let at = 0; at < "One agent for one Issue!?".length; at += 1) setup.mockInput.pressBackspace();
  await waitFor(() => draftOf()[0]?.text === "");
  setup.mockInput.pressEnter();
  const refused = await waitFor((lines) => lines.some((line) => line.includes("The title of an Issue cannot be empty.")));
  expect(refused.some((line) => line.includes("Edit #14 › title"))).toBe(true);
  expect(draftOf()).toEqual([{ field: "title", base: "One agent for one Issue", text: "", write: null }]);
}, 20_000);

test("in a short popup, the draft step shows the change in the Tracker next to its choices, also under a long reason", async () => {
  using shown = await board({ height: 20 });
  const { setup, waitFor } = shown;
  const reason = `GitHub refused the body: ${"the text is too long for the field of the Issue, ".repeat(20)}so shorten it.`;
  const telemetry = telemetryOf(shown);
  const write = saveDraft(telemetry, { target: issue, field: "body", base: "Write one agent row.", text: "Write one agent row, with its tab." }, Date.now());
  telemetry.run("UPDATE write SET settled_at = ?, outcome = 'failed', reason = ? WHERE id = ?", [Date.now(), reason, write]);
  telemetry.run("UPDATE issue SET body = 'Write one agent row for each Issue.' WHERE id = 1");
  telemetry.close();

  select(shown, github);
  setup.mockInput.pressKey("e");
  await waitFor((lines) => lines.some((line) => line.includes("Edit #14")));
  setup.mockInput.pressKey("j");
  setup.mockInput.pressEnter();
  const step = inside(await waitFor((lines) => lines.some((line) => line.includes("Discard my text"))));
  const choice = step.findIndex((line) => line === "› Edit my text");
  expect(step.slice(0, choice).join(" ")).toContain("The body changed in GitHub since you started. Edit my text saves over that change.");
}, 20_000);
