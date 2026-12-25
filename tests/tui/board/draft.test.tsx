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
  expect(pane.slice(top, top + 22)).toEqual([
    " Billing  0/1 done",
    " https://github.com/orgs/acme/projects/3",
    "",
    " Summary",
    "  The billing work of 2027.",
    "",
    " Issues",
    "   #14  One agent for one Issue  ○ ready",
    "",
    " Drafts",
    " body     not saved",
    "          r resend my text  v revert to the text of GitHub  e edit",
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
    "   DATA-1  Rate limit the login  ○ ready",
    "",
    " Body",
    // The Markdown list shows each item with the marker that OpenTUI draws.
    "  - one",
    "  - two",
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

/** The last line of the board while it asks: the question, its answers, and the key that closes it with no answer. */
const asked = (question: string, other: string) => keys(`${question}  y yes  other key ${other}`);

test("r in the detail pane resends a kept draft after a yes to overwrite the change in the Tracker, with the stored text as the new base, and v discards a draft after a yes", async () => {
  using shown = await board();
  const { setup, db, waitFor } = shown;
  const draftOf = () => readDrafts(db, issue).map(({ field, base, text, write }) => ({ field, base, text, write: write?.id ?? null }));
  // A save that telemetry skipped, because the body changed in GitHub: the draft keeps the text of the user, with the base it started from.
  const telemetry = telemetryOf(shown);
  const skipped = saveDraft(telemetry, { target: issue, field: "body", base: "Write one agent row.", text: "Write one agent row, with its tab." }, Date.now());
  telemetry.run("UPDATE write SET settled_at = ?, outcome = 'skipped', reason = 'The body on GitHub changed.' WHERE id = ?", [Date.now(), skipped]);
  telemetry.run("UPDATE issue SET body = 'Write one agent row for each Issue.' WHERE id = 1");
  telemetry.close();

  select(shown, github);
  setup.mockInput.pressKey("R");
  setup.mockInput.pressEnter();
  const pane = await waitFor((lines) => lines.some((line) => line === " Drafts"));
  const drafts = pane.indexOf(" Drafts");
  expect(pane.slice(drafts, drafts + 3)).toEqual([
    " Drafts",
    " body     kept      The body on GitHub changed. The body changed in GitHub since you started.",
    "          r resend my text  v revert to the text of GitHub  e edit",
  ]);

  // r asks first, because the body changed in GitHub, and another key keeps the draft as it is.
  setup.mockInput.pressKey("r");
  const question = "GitHub changed the body since you started. Overwrite it with your text?";
  await waitFor((lines) => lines[height - 1] === asked(question, "no"));
  setup.mockInput.pressKey("n");
  await waitFor((lines) => lines[height - 1] !== asked(question, "no"));
  expect(readWrites(db, { issue: 1 })).toHaveLength(1);

  // A yes saves the text of the user again, with the text of GitHub as the base, and the draft shows `saving`.
  setup.mockInput.pressKey("r");
  await waitFor((lines) => lines[height - 1] === asked(question, "no"));
  setup.mockInput.pressKey("y");
  const saving = await waitFor((lines) => lines.some((line) => line === " body     saving"));
  expect(saving[height - 1]).toContain("Pending: body on #14. Telemetry sends it.");
  const resent = readWrites(db, { issue: 1 }).at(-1);
  expect(resent).toMatchObject({ field: "body", base: "Write one agent row for each Issue.", value: "Write one agent row, with its tab.", outcome: null });
  expect(draftOf()).toEqual([{ field: "body", base: "Write one agent row for each Issue.", text: "Write one agent row, with its tab.", write: resent?.id ?? -1 }]);

  // While the save is pending, telemetry sends it, so v discards nothing.
  setup.mockInput.pressKey("v");
  await waitFor((lines) => lines[height - 1]?.includes("The save of the body of #14 is pending. Telemetry sends it.") === true);
  expect(draftOf()).toHaveLength(1);

  // After the save fails, r with no change in GitHub since the new base saves at once, and v asks, and its yes drops the draft.
  const failed = telemetryOf(shown);
  failed.run("UPDATE write SET settled_at = ?, outcome = 'failed', reason = 'GitHub refused the body: Resource not accessible by integration.' WHERE id = ?", [Date.now(), resent?.id ?? -1]);
  failed.close();
  await waitFor((lines) => lines.some((line) => line.startsWith(" body     kept")));
  setup.mockInput.pressKey("r");
  await waitFor((lines) => lines.some((line) => line === " body     saving"));
  expect(readWrites(db, { issue: 1 }).at(-1)).toMatchObject({ base: "Write one agent row for each Issue.", value: "Write one agent row, with its tab.", outcome: null });
  const again = telemetryOf(shown);
  again.run("UPDATE write SET settled_at = ?, outcome = 'failed', reason = 'GitHub is down.' WHERE id = ?", [Date.now(), readWrites(again, { issue: 1 }).at(-1)?.id ?? -1]);
  again.close();
  await waitFor((lines) => lines.some((line) => line.startsWith(" body     kept")));
  setup.mockInput.pressKey("v");
  await waitFor((lines) => lines[height - 1] === asked("Discard your text?", "no"));
  setup.mockInput.pressKey("y");
  const reverted = await waitFor((lines) => !lines.some((line) => line === " Drafts"));
  expect(reverted[height - 1]).toContain("Lander discarded your text of the body of #14.");
  expect(draftOf()).toEqual([]);
  expect(reverted.slice(reverted.indexOf(" Body"), reverted.indexOf(" Body") + 2)).toEqual([" Body", "  Write one agent row for each Issue."]);
}, 20_000);

test("with two drafts, r and v ask for the field first, and each answer acts on the draft of that field", async () => {
  using shown = await board();
  const { setup, db, waitFor } = shown;
  const telemetry = telemetryOf(shown);
  storeDraft(telemetry, { target: issue, field: "title", base: "One agent for one Issue", text: "One agent!" }, Date.now());
  storeDraft(telemetry, { target: issue, field: "body", base: "Write one agent row.", text: "Mine." }, Date.now());
  telemetry.close();

  select(shown, github);
  setup.mockInput.pressKey("R");
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines.some((line) => line === " title    not saved"));
  setup.mockInput.pressKey("v");
  await waitFor((lines) => lines[height - 1] === keys("Revert which text?  t title  b body  other key cancel"));
  setup.mockInput.pressKey("t");
  await waitFor((lines) => lines[height - 1] === asked("Discard your text?", "no"));
  setup.mockInput.pressKey("y");
  await waitFor((lines) => !lines.some((line) => line === " title    not saved"));
  expect(readDrafts(db, issue).map(({ field }) => field)).toEqual(["body"]);

  storeDraft(db, { target: issue, field: "title", base: "One agent for one Issue", text: "One agent!" }, Date.now());
  setup.mockInput.pressKey("R");
  await waitFor((lines) => lines.some((line) => line === " title    not saved"));
  setup.mockInput.pressKey("r");
  await waitFor((lines) => lines[height - 1] === keys("Resend which text?  t title  b body  other key cancel"));
  setup.mockInput.pressKey("b");
  await waitFor((lines) => lines.some((line) => line === " body     saving"));
  expect(readWrites(db, { issue: 1 }).map(({ field, base, value }) => ({ field, base, value }))).toEqual([{ field: "body", base: "Write one agent row.", value: "Mine." }]);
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

  const telemetry = telemetryOf(shown);
  telemetry.run("UPDATE write SET settled_at = ?, outcome = 'failed', reason = 'GitHub refused the title: Resource not accessible by integration.' WHERE id = ?", [Date.now(), write?.id ?? -1]);
  telemetry.close();
  await waitFor((lines) => lines.some((line) => line.includes("Failed:")));
  expect(draftOf()).toHaveLength(1);

  // The field starts from the draft, and a change stores it with the base that the draft started from.
  setup.mockInput.pressKey("e");
  await waitFor((lines) => lines.some((line) => line.includes("Edit #14")));
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines.some((line) => line.includes("One agent for one Issue!▏")));
  await setup.mockInput.typeText("?");
  await waitFor(() => draftOf()[0]?.text === "One agent for one Issue!?");
  expect(draftOf()).toEqual([{ field: "title", base: "One agent for one Issue", text: "One agent for one Issue!?", write: null }]);

  // A save that Lander refuses keeps the form open with the reason, and the draft keeps the text.
  for (let at = 0; at < "One agent for one Issue!?".length; at += 1) setup.mockInput.pressBackspace();
  await waitFor(() => draftOf()[0]?.text === "");
  setup.mockInput.pressEnter();
  const refused = await waitFor((lines) => lines.some((line) => line.includes("The title of an Issue cannot be empty.")));
  expect(refused.some((line) => line.includes("Edit #14 › title"))).toBe(true);
  expect(draftOf()).toEqual([{ field: "title", base: "One agent for one Issue", text: "", write: null }]);
}, 20_000);
