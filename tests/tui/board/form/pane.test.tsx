import { expect, test } from "bun:test";
import { openDatabase, userDatabaseFile } from "../../../../src/core/database.ts";
import { readIssueValues } from "../../../../src/core/sync/values.ts";
import { addEdit } from "../../../../src/core/sync/write.ts";
import { board, github, height, row, select, selectedCell, titleRule, width } from "../scene.tsx";
import { edit, githubAt, newest, paneKeys, readyLifecycle, underLeft, underRight } from "./fields.ts";

/** The detail pane of #14 when it opens. */
const githubPane = [
  "  #14 · data · GitHub",
  "",
  "› One agent for one Issue",
  titleRule,
  "",
  row("  Status     Todo", "  Phase      ◔ Planned"),
  row("  Projects   Billing", "  Labels     none"),
  row("  Blockers   none", "  Assignees  none"),
  row("", "  Milestone  none"),
  "",
  ...readyLifecycle(),
  "",
  "  Description",
  "  Write one agent row.",
];

/** The Lifecycle of #14 after it closed with no agent. */
const closedLifecycle = [
  `  ▸ Lifecycle${"1 of 10 steps · 0 signals".padStart(width - 14)}`,
  "  · Agent › · PR › · CI › · Review › · Merged › · QA › · Done",
  "  ⊘ Closed in GitHub with no agent.",
];

/** The fields of a GitHub Issue that tab selects, in its order. The phase takes no edit, so tab skips it. */
const githubStops = [
  "› One agent for one Issue",
  "› Status     Todo",
  "› Projects   Billing",
  "› Labels     none",
  "› Blockers   none",
  "› Assignees  none",
  "› Milestone  none",
  "› ▸ Lifecycle",
  "› Description",
];

test("enter and e open the detail pane of a GitHub Issue with its key, its title, its fields, its Lifecycle, and its description, tab and shift+tab move the selection in reading order past the phase and wrap, and j and k scroll", async () => {
  using shown = await board();
  const { setup, waitFor } = shown;
  select(shown, github);
  setup.mockInput.pressEnter();
  const pane = await waitFor((lines) => lines[5] === "› One agent for one Issue");
  expect(pane.slice(3, height - 1)).toEqual([...githubPane, ...Array.from({ length: height - 4 - githubPane.length }, () => "")]);
  expect(pane[height - 1]).toBe(paneKeys);

  // Each tab selects the next field, the tab after the last one selects the title again, and shift+tab goes back.
  for (const stop of [...githubStops.slice(1), "› One agent for one Issue"]) {
    setup.mockInput.pressTab();
    await waitFor((lines) => selectedCell(lines) === stop);
  }
  for (const stop of ["› Description", "› ▸ Lifecycle", "› Milestone  none"]) {
    setup.mockInput.pressTab({ shift: true });
    await waitFor((lines) => selectedCell(lines) === stop);
  }
  setup.mockInput.pressKey("j");
  setup.mockInput.pressArrow("down");
  setup.mockInput.pressKey("k");
  setup.mockInput.pressArrow("up");
  await setup.mockMouse.scroll(10, 10, "down");
  expect(selectedCell(await waitFor(() => true))).toBe("› Milestone  none");

  // e on the row of an Issue opens its detail pane with the title selected, and no popup.
  setup.mockInput.pressEscape();
  await waitFor((lines) => lines.some((line) => line.startsWith(" ›") && line.includes("#14")));
  setup.mockInput.pressKey("e");
  const opened = await waitFor((lines) => lines[5] === "› One agent for one Issue");
  expect(opened.slice(3, 3 + githubPane.length)).toEqual(githubPane);
  expect(opened.some((line) => line.includes("╭"))).toBe(false);
}, 20_000);

test("the detail pane of an Issue that closes and leaves the list keeps its key, its title, and its fields with the values that telemetry reads, its Lifecycle that says so, and its description", async () => {
  using shown = await board();
  const { setup, waitFor, home } = shown;
  select(shown, github);
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines[5] === "› One agent for one Issue");
  // Telemetry reads the close of #14, which has no agent, and its new body in its own process.
  const telemetry = openDatabase(userDatabaseFile(home));
  telemetry.run(`UPDATE issue SET state = 'closed', status = '{"id":"IS_kgAF","name":"Done"}', status_position = 5, phase = 'completed', body = 'Write one row for each agent.' WHERE id = 1`);
  telemetry.close();
  const closed = await waitFor((lines) => lines.some((line) => line.includes("Completed")));
  expect(closed.slice(3, height - 1).filter((line, at) => at < githubPane.length || line !== "")).toEqual([
    ...githubPane.slice(0, 5),
    row("  Status     Done", "  Phase      ✓ Completed"),
    ...githubPane.slice(6, 10),
    ...closedLifecycle,
    ...githubPane.slice(13, -1),
    "  Write one row for each agent.",
  ]);
  // Each field that enter opens shows in the pane.
  for (let step = 0; step < githubAt.projects; step += 1) setup.mockInput.pressTab();
  setup.mockInput.pressEnter();
  expect((await waitFor((lines) => lines[10]?.trim() === "/▏")).slice(9, 13)).toEqual([row("› Projects   Billing", "  Labels     none"), underLeft("/▏"), underLeft("› ● Billing"), underLeft("    Roadmap")]);
}, 20_000);

test("a tab to a field out of a short pane scrolls the pane so that the field and its open list show, j scrolls it away again, and a long list keeps its selected choice in the pane, also over several failed writes of the field", async () => {
  using shown = await board();
  const { setup, waitFor, home } = shown;
  select(shown, github);
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines[5] === "› One agent for one Issue");
  // The pane shows 6 lines, from the line 3 to the line 8.
  setup.resize(width, 10);
  const short = await waitFor((lines) => lines[9]?.includes("tab field") === true);
  expect(short.slice(3, 9)).toEqual(githubPane.slice(0, 6));
  for (let step = 0; step < githubAt.milestone; step += 1) setup.mockInput.pressTab();
  const down = await waitFor((lines) => lines[8] === row("", "› Milestone  none"));
  expect(down.slice(3, 9)).toEqual([...githubPane.slice(3, 8), row("", "› Milestone  none")]);
  setup.mockInput.pressEnter();
  const list = await waitFor((lines) => lines[8]?.trim() === "v1");
  expect(list.slice(5, 9)).toEqual([row("", "› Milestone  none"), underRight("/▏"), underRight("› ● none"), underRight("    v1")]);
  setup.mockInput.pressEscape();
  for (let step = 0; step < 8; step += 1) setup.mockInput.pressKey("j");
  await waitFor((lines) => !lines.slice(3, 9).some((line) => line.includes("Milestone")));
  setup.mockInput.pressTab({ shift: true });
  const up = await waitFor((lines) => selectedCell(lines) === "› Assignees  none");
  expect(up[3]).toBe(row("  Blockers   none", "› Assignees  none"));

  // Telemetry reads 14 more labels, so the labels to pick do not fit in the pane: its last line counts them. GitHub refused three labels,
  // whose outcomes take more lines than the pane has.
  const telemetry = openDatabase(userDatabaseFile(home));
  const names = Array.from({ length: 14 }, (_, at) => `label${String(at + 1).padStart(2, "0")}`);
  telemetry.run(`INSERT INTO option (tracker, source, kind, parent, source_id, name) VALUES ${names.map((name) => `('github', 'acme/data', 'label', NULL, 'l-${name}', '${name}')`).join(", ")}`);
  for (const name of names.slice(0, 3)) {
    const write = addEdit(telemetry, readIssueValues(telemetry, 1), { field: "labels", kind: "add", value: { id: `l-${name}`, name } }, Date.now());
    telemetry.run("UPDATE write SET settled_at = ?, outcome = 'failed', reason = 'GitHub refused the label: Resource not accessible by integration.' WHERE id = ?", [Date.now(), write]);
  }
  telemetry.close();
  setup.mockInput.pressTab({ shift: true });
  setup.mockInput.pressTab({ shift: true });
  setup.mockInput.pressEnter();
  for (let step = 0; step < 3; step += 1) setup.mockInput.pressArrow("down");
  const long = await waitFor((lines) => lines.slice(3, 9).includes(underRight("›   label02")));
  expect(long.slice(3, 9)).toEqual([
    row("  Projects   Billing", "› Labels     none"),
    underRight("/▏"),
    underRight("    label01"),
    underRight("›   label02"),
    underRight("  3-4 of 16"),
    underRight('✕ failed  add label "label01"'),
  ]);
}, 20_000);

test("a write of the board that telemetry settles as failed or skipped shows its reason one time, leaves no mark on the line, and shows its outcome and its reason under its field in the detail pane", async () => {
  using shown = await board();
  const { setup, db, waitFor, home } = shown;
  select(shown, github);
  const add = await edit(shown, 1, githubAt.labels, async () => {
    await setup.mockInput.typeText("bug");
    setup.mockInput.pressEnter();
  });
  expect(add?.outcome).toBeNull();
  setup.mockInput.pressEscape();
  const write = newest(db, 1);
  if (write === undefined) throw new Error("The board added no write.");

  // Telemetry settles the write in its own process.
  const telemetry = openDatabase(userDatabaseFile(home));
  const settle = (id: number, outcome: string, reason: string) =>
    telemetry.run("UPDATE write SET settled_at = ?, outcome = ?, reason = ? WHERE id = ?", [Date.now(), outcome, reason, id]);
  settle(write.id, "failed", "GitHub refused the label: Resource not accessible by integration.");
  const failed = await waitFor((lines) => lines.some((line) => line.includes("Failed:")));
  expect(failed.map((line) => line.trim()).join(" ")).toContain('Failed: add label "bug" on #14. GitHub refused the label: Resource not accessible by integration.');
  expect(failed[6]).toBe(" ›        #14  One agent for one Issue                                               ◔    Todo");

  // The notice leaves at the next key, and a later commit of telemetry does not show it again.
  setup.mockInput.pressKey("j");
  setup.mockInput.pressKey("k");
  await waitFor((lines) => !lines.some((line) => line.includes("Failed:")));
  telemetry.run("INSERT INTO signal (origin, source_id, step, observed_at, issue_id, fact, url) VALUES ('GitHub', 's1', 'opened', ?, 2, '#15 changed', 'https://github.com/acme/data/issues/15')", [Date.now()]);
  await Bun.sleep(300);
  await setup.renderOnce();
  expect(setup.captureCharFrame().includes("Failed:")).toBe(false);

  const title = await edit(shown, 1, githubAt.title, async () => {
    await setup.mockInput.typeText("!");
    setup.mockInput.pressEnter();
  });
  expect(title?.value).toBe("One agent for one Issue!");
  setup.mockInput.pressEscape();
  const second = newest(db, 1);
  if (second === undefined) throw new Error("The board added no second write.");
  settle(second.id, "skipped", 'The title on GitHub is "One agent per Issue", not the title that Lander read.');
  const skipped = await waitFor((lines) => lines.map((line) => line.trim()).join(" ").includes("Skipped: title"));
  expect(skipped.map((line) => line.trim()).join(" ")).toContain('Skipped: title "One agent for one Issue!" on #14. The title on GitHub is "One agent per Issue", not the title that Lander read.');
  // The skipped save keeps the draft of the title, so the line tags it.
  expect(skipped[6]).toBe(" ›        #14  One agent for one Issue  draft                               ◔    Todo");

  setup.mockInput.pressKey("j");
  setup.mockInput.pressKey("k");
  setup.mockInput.pressEnter();
  const detail = await waitFor((lines) => lines[height - 1] === paneKeys);
  // From the title to the description, the pane has no list of the writes.
  expect(detail.slice(5, 28)).toEqual([
    "› One agent for one Issue",
    titleRule,
    '  ↷ skipped  title "One agent for one Issue!"',
    '  The title on GitHub is "One agent per Issue", not the title that Lander read.',
    "",
    row("  Status     Todo", "  Phase      ◔ Planned"),
    row("  Projects   Billing", "  Labels     none"),
    underRight('✕ failed  add label "bug"'),
    underRight("GitHub refused the label: Resource"),
    underRight("not accessible by integration."),
    row("  Blockers   none", "  Assignees  none"),
    row("", "  Milestone  none"),
    "",
    ...readyLifecycle(),
    "",
    "  Drafts",
    '  Title    kept      The title on GitHub is "One agent per Issue", not the title that Lander read.',
    "           r resend my text  v revert to the text of GitHub",
    "",
    "  Description",
    "  Write one agent row.",
  ]);
  telemetry.close();
}, 20_000);

test("the Lifecycle of an Issue is closed at first, and enter and a click on its heading open and close it for this run, and only for that Issue", async () => {
  using shown = await board();
  const { setup, db, waitFor } = shown;
  const insert = db.query("INSERT INTO signal (origin, source_id, observed_at, issue_id, fact, url, step) VALUES ('GitHub', ?, ?, ?, ?, '', ?)");
  // The steps show the time zone of the machine.
  const opened = new Date(2026, 0, 1, 9, 5).getTime();
  insert.run("issue:github:i14:1", opened, 1, "#14 is open", "opened");
  insert.run("blocked_by:github:i14:i15:removed:2", opened + 60_000, 1, "#15 no longer blocks #14", "ready");
  setup.mockInput.pressKey("R");
  select(shown, github);
  setup.mockInput.pressEnter();
  const closed = await waitFor((lines) => lines.some((line) => line.includes("▸ Lifecycle")));
  const heading = closed.findIndex((line) => line.includes("▸ Lifecycle"));
  expect(closed.slice(heading, heading + 5)).toEqual([...readyLifecycle("2 signals"), "", "  Description"]);

  for (let step = 0; step < githubAt.lifecycle; step += 1) setup.mockInput.pressTab();
  await waitFor((lines) => lines[height - 1]?.includes("enter show steps") === true);
  setup.mockInput.pressEnter();
  const open = await waitFor((lines) => lines[heading]?.startsWith("› ▾ Lifecycle") === true);
  expect(open[height - 1]).toContain("enter hide steps");
  const steps = open.slice(heading + 4, heading + 16).map((line) => line.replace(/ +/g, " ").trim());
  expect(steps).toEqual(["✓ Opened Jan 1 09:05 in GitHub, acme/data", "09:05 #14 is open", "◔ Ready 09:06 nothing blocks it", "09:06 #15 no longer blocks #14", "○ Agent", "○ PR", "○ CI", "○ Review", "○ Merged", "○ QA", "○ Done", "○ Agent ended"]);

  // e edits a field, and the heading is none.
  setup.mockInput.pressKey("e");
  await setup.renderOnce();
  expect(setup.captureCharFrame()).toContain("▾ Lifecycle");

  await setup.mockMouse.click(6, heading);
  await waitFor((lines) => lines[heading]?.startsWith("› ▸ Lifecycle") === true);
  await setup.mockMouse.click(6, heading + 1);
  await setup.renderOnce();
  expect(setup.captureCharFrame()).toContain("▸ Lifecycle");
  await setup.mockMouse.click(6, heading);
  await waitFor((lines) => lines[heading]?.startsWith("› ▾ Lifecycle") === true);

  // The Lifecycle of #14 stays open for this run, and the one of #15 is closed.
  setup.mockInput.pressEscape();
  await waitFor((lines) => lines.some((line) => line.startsWith(" ›") && line.includes("#14")));
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines.some((line) => line.startsWith("  ▾ Lifecycle")));
  setup.mockInput.pressEscape();
  await waitFor((lines) => lines.some((line) => line.startsWith(" ›") && line.includes("#14")));
  while (!setup.captureCharFrame().split("\n").some((line) => line.startsWith(" ›") && line.includes("#15"))) {
    setup.mockInput.pressKey("j");
    await setup.renderOnce();
  }
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines.some((line) => line.startsWith("  ▸ Lifecycle")));
}, 20_000);
