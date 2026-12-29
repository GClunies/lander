import { expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { openDatabase, userDatabaseFile } from "../../../src/core/database.ts";
import { addCreate, readWrites } from "../../../src/core/sync/write.ts";
import { board, github, height, linear, select, type Shown, width } from "./scene.tsx";

/** The newest write of the Issue. */
function newest(db: Database, issue: number) {
  return readWrites(db, { issue }).at(-1);
}

/** The rule on the last line of the board, with the key hints at the right. */
const keys = (hints: string) => ` ${"─".repeat(width - 6 - hints.length)} ${hints} ──`;
const paneKeys = keys("tab field  enter edit  j k wheel scroll  esc close  ? all keys  q quit");

/** The row of the selected field of the detail pane, with its marker. */
const selectedRow = (lines: string[]) => lines.find((line) => line.startsWith(" › "));

/**
 * Opens the detail pane of the selected Issue again, so its first field is selected, selects the field at its place with tab, opens it
 * with enter, does `then` in it, and waits for its write.
 */
async function edit(shown: Shown, issue: number, field: number, then: () => Promise<void>) {
  const before = readWrites(shown.db, { issue }).length;
  shown.setup.mockInput.pressEscape();
  shown.setup.mockInput.pressEnter();
  for (let step = 0; step < field; step += 1) shown.setup.mockInput.pressTab();
  shown.setup.mockInput.pressEnter();
  await then();
  await shown.waitFor(() => readWrites(shown.db, { issue }).length > before);
  const write = newest(shown.db, issue);
  return write === undefined ? undefined : { field: write.field, kind: write.kind, value: write.value, outcome: write.outcome };
}

const githubRows = [
  " › Projects    Billing",
  "   title       One agent for one Issue",
  "   status      Billing: Todo",
  "   body        Write one agent row.",
  "   state       open",
  "   labels      none",
  "   blocked by  none",
  "   assignees   none",
  "   milestone   none",
];

test("enter and e open the detail pane of a GitHub Issue with its fields and their values at its top, tab and shift+tab move the selection and wrap, and j and k scroll", async () => {
  using shown = await board();
  const { setup, waitFor } = shown;
  select(shown, github);
  setup.mockInput.pressEnter();
  const pane = await waitFor((lines) => lines[3] === githubRows[0]);
  expect(pane.slice(3, 15)).toEqual([...githubRows, "", " #14 · data", " https://github.com/acme/data/issues/14"]);
  expect(pane[height - 1]).toBe(paneKeys);

  setup.mockInput.pressTab();
  expect(selectedRow(await waitFor((lines) => selectedRow(lines)?.includes("title") === true))).toBe(" › title       One agent for one Issue");
  for (let step = 1; step < githubRows.length; step += 1) setup.mockInput.pressTab();
  await waitFor((lines) => selectedRow(lines)?.includes("Projects") === true);
  setup.mockInput.pressTab({ shift: true });
  await waitFor((lines) => selectedRow(lines)?.includes("milestone") === true);
  setup.mockInput.pressKey("j");
  setup.mockInput.pressArrow("down");
  setup.mockInput.pressKey("k");
  setup.mockInput.pressArrow("up");
  await setup.mockMouse.scroll(10, 10, "down");
  expect(selectedRow(await waitFor(() => true))).toBe(" › milestone   none");

  // e on the row of an Issue opens its detail pane with the first field selected, and no popup.
  setup.mockInput.pressEscape();
  await waitFor((lines) => lines.some((line) => line.startsWith(" ›") && line.includes("#14")));
  setup.mockInput.pressKey("e");
  const opened = await waitFor((lines) => lines[3] === githubRows[0]);
  expect(opened.slice(3, 12)).toEqual(githubRows);
  expect(opened.some((line) => line.includes("╭"))).toBe(false);
}, 20_000);

test("each field of a GitHub Issue adds its write from the detail pane, which the field row and the line show as pending, and the row shows the value that telemetry reads", async () => {
  using shown = await board();
  const { setup, waitFor, home } = shown;
  select(shown, github);
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines[3] === githubRows[0]);

  const label = await edit(shown, 1, 5, async () => {
    const pick = await waitFor((lines) => lines.some((line) => line.trim() === "/▏"));
    const row = pick.indexOf(" › labels      none");
    expect(pick.slice(row, row + 4)).toEqual([" › labels      none", "               /▏", "               ›   bug", "                   documentation"]);
    expect(pick[height - 1]).toBe(keys("↑ ↓ move  type filter  enter add  esc close"));
    await setup.mockInput.typeText("doc");
    setup.mockInput.pressEnter();
  });
  expect(label).toEqual({ field: "labels", kind: "add", value: { id: "l-doc", name: "documentation" }, outcome: null });
  // The write closes the list, the field stays selected, and its row ends with the mark of the pending write.
  const pending = await waitFor((lines) => lines[height - 1]?.includes("Pending") === true);
  expect(pending[height - 1]).toStartWith(' ── Pending: add label "documentation" on #14. Telemetry sends it. ──');
  expect(selectedRow(pending)).toBe(" › labels      none  ◌");
  expect(pending.some((line) => line.trim() === "/▏")).toBe(false);

  // Telemetry sends the write and reads the new labels in its own process, and the row shows them with no mark.
  const telemetry = openDatabase(userDatabaseFile(home));
  telemetry.run("UPDATE write SET settled_at = ?, outcome = 'done' WHERE issue_id = 1", [Date.now()]);
  telemetry.run(`UPDATE issue SET labels = '["documentation"]' WHERE id = 1`);
  telemetry.close();
  expect(selectedRow(await waitFor((lines) => selectedRow(lines)?.includes("documentation") === true))).toBe(" › labels      documentation");

  // The title is a text field in its row, which starts from the title. esc adds no write and keeps the field selected.
  setup.mockInput.pressEscape();
  setup.mockInput.pressEnter();
  setup.mockInput.pressTab();
  setup.mockInput.pressEnter();
  const text = await waitFor((lines) => selectedRow(lines) === " › title       One agent for one Issue▏");
  expect(text[height - 1]).toBe(keys("enter save  esc close"));
  await setup.mockInput.typeText("!");
  await waitFor((lines) => selectedRow(lines) === " › title       One agent for one Issue!▏");
  const count = readWrites(shown.db, { issue: 1 }).length;
  setup.mockInput.pressEscape();
  const closed = await waitFor((lines) => lines[height - 1] === paneKeys);
  expect(selectedRow(closed)).toBe(" › title       One agent for one Issue");
  expect(readWrites(shown.db, { issue: 1 })).toHaveLength(count);

  expect(
    await edit(shown, 1, 1, async () => {
      await waitFor((lines) => selectedRow(lines) === " › title       One agent for one Issue!▏");
      await setup.mockInput.typeText(" now");
      setup.mockInput.pressEnter();
    }),
  ).toEqual({ field: "title", kind: "set", value: "One agent for one Issue! now", outcome: null });
  expect(
    await edit(shown, 1, 4, async () => {
      setup.mockInput.pressArrow("down");
      setup.mockInput.pressEnter();
    }),
  ).toEqual({ field: "state", kind: "set", value: "closed", outcome: null });
  const picks: [number, string, unknown][] = [
    [0, "road", { field: "projects", kind: "add", value: { id: "p4", name: "Roadmap" } }],
    [0, "bill", { field: "projects", kind: "remove", value: { id: "p3", name: "Billing" } }],
    [2, "done", { field: "status", kind: "set", value: { project: { id: "p3", name: "Billing" }, name: "Done" } }],
    [5, "doc", { field: "labels", kind: "remove", value: { id: "l-doc", name: "documentation" } }],
    [6, "#15", { field: "blockers", kind: "add", value: { id: "i15", key: "#15" } }],
    [7, "ali", { field: "assignees", kind: "add", value: { id: "u-alice", name: "alice" } }],
    [8, "v1", { field: "milestone", kind: "set", value: { id: "m1", name: "v1" } }],
  ];
  for (const [field, filter, change] of picks) {
    const write = await edit(shown, 1, field, async () => {
      await setup.mockInput.typeText(filter);
      setup.mockInput.pressEnter();
    });
    expect(write).toEqual({ ...(change as object), outcome: null } as typeof write);
  }

  setup.mockInput.pressEscape();
  const list = await waitFor((lines) => lines[6]?.includes("write pending") === true);
  expect(list[6]).toBe(" ›        #14  One agent for one Issue                          ◌ write pending  Todo  ○ ready");
}, 30_000);

test("each field of a Linear Issue adds its write from the detail pane, and a refused value keeps the field open with the reason under it", async () => {
  using shown = await board();
  const { setup, db, waitFor } = shown;
  select(shown, linear);
  setup.mockInput.pressEnter();
  const pane = await waitFor((lines) => lines[3]?.startsWith(" › Project ") === true);
  expect(pane.slice(3, 14)).toEqual([
    " › Project     Payments",
    "   title       Rate limit the login",
    "   status      Todo",
    "   body        none",
    "   labels      none",
    "   blocked by  none",
    "   assignees   none",
    "   milestone   none",
    "   priority    none",
    "   due date    none",
    "   team        DATA",
  ]);

  const picks: [number, string, unknown][] = [
    [0, "none", { field: "projects", kind: "set", value: null }],
    [2, "prog", { field: "status", kind: "set", value: { project: null, name: "In Progress" } }],
    [4, "bug", { field: "labels", kind: "add", value: { id: "ll-bug", name: "Bug" } }],
    [5, "DATA-2", { field: "blockers", kind: "add", value: { id: "l2", key: "DATA-2" } }],
    [6, "bob", { field: "assignees", kind: "set", value: { id: "lu-bob", name: "bob" } }],
    [7, "beta", { field: "milestone", kind: "set", value: { id: "lm1", name: "Beta" } }],
    [8, "high", { field: "priority", kind: "set", value: 2 }],
    [9, "2026-12-31", { field: "due_date", kind: "set", value: "2026-12-31" }],
  ];
  for (const [field, typed, change] of picks) {
    const write = await edit(shown, 3, field, async () => {
      await setup.mockInput.typeText(typed);
      setup.mockInput.pressEnter();
    });
    expect(write).toEqual({ ...(change as object), outcome: null } as typeof write);
  }

  const count = readWrites(db, { issue: 3 }).length;
  setup.mockInput.pressEscape();
  setup.mockInput.pressEnter();
  for (let step = 0; step < 9; step += 1) setup.mockInput.pressTab();
  setup.mockInput.pressEnter();
  await setup.mockInput.typeText("2026-13-01");
  setup.mockInput.pressEnter();
  const refused = await waitFor((lines) => lines.some((line) => line.includes("A due date is a day")));
  const row = refused.findIndex((line) => line.startsWith(" › due date"));
  // The row keeps the mark of the pending write of the due date before it.
  expect(refused.slice(row, row + 2)).toEqual([" › due date    2026-13-01▏  ◌", "               A due date is a day as YYYY-MM-DD, for example 2026-12-31, not 2026-13-01."]);
  expect(refused[height - 1]).toBe(keys("enter save  esc close"));
  expect(readWrites(db, { issue: 3 })).toHaveLength(count);
  setup.mockInput.pressEscape();
  const closed = await waitFor((lines) => lines[height - 1] === paneKeys);
  expect(closed.some((line) => line.includes("A due date is a day"))).toBe(false);
}, 30_000);

test("the team of a Linear Issue picks a team that telemetry read, with the team of the Repo first, and a move to a team in no Repo says that the Issue leaves the board", async () => {
  using shown = await board();
  const { setup, db, waitFor } = shown;
  select(shown, linear);
  const move = await edit(shown, 3, 10, async () => {
    const pick = await waitFor((lines) => lines.some((line) => line.includes("OPS  Operations")));
    const row = pick.indexOf(" › team        DATA");
    expect(pick.slice(row, row + 4)).toEqual([" › team        DATA", "               /▏", "               › ● DATA  Data", "                   OPS  Operations  leaves the board"]);
    await setup.mockInput.typeText("ops");
    setup.mockInput.pressEnter();
  });
  expect(move).toEqual({ field: "team", kind: "set", value: "OPS", outcome: null });
  const pending = await waitFor((lines) => lines.some((line) => line.includes("Pending:")));
  expect(pending.map((line) => line.trim()).join(" ")).toContain("Pending: team OPS on DATA-1. OPS is in no Repo, so DATA-1 leaves the board after the move. Telemetry sends it.");
  expect(readWrites(db, { issue: 3 })).toHaveLength(1);
}, 20_000);

test.each([
  ["an agent that runs", "", "DATA-1 has an agent. End the agent first, then move the Issue."],
  ["the work and an open PR of an agent that ended at done", "INSERT INTO agent_end (agent_id, ended_at, reason, report) VALUES (1, 5, 'done', 'Done'); INSERT INTO pull_request (github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state) VALUES ('acme/data', 12, 'change', 1, 1, 'h1', 1, 'open');", "DATA-1 has the work of an agent that ended, which stays in its Repo, so Lander does not move the Issue."],
])("the team of a Linear Issue with %s is refused with the reason under the field, and adds no write", async (_, more, reason) => {
  using shown = await board();
  const { setup, db, waitFor } = shown;
  db.exec(`INSERT INTO agent (id, repo_id, harness) VALUES (1, 1, 'fake'); INSERT INTO work (id, agent_id, issue_id) VALUES (1, 1, 3); ${more}`);
  select(shown, linear);
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines[3]?.startsWith(" › Project ") === true);
  for (let step = 0; step < 10; step += 1) setup.mockInput.pressTab();
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines.some((line) => line.includes("OPS  Operations")));
  await setup.mockInput.typeText("ops");
  setup.mockInput.pressEnter();
  const refused = await waitFor((lines) => lines.some((line) => line.includes("DATA-1 has ")));
  expect(refused.map((line) => line.trim()).join(" ")).toContain(reason);
  expect(readWrites(db, { issue: 3 })).toHaveLength(0);
}, 20_000);

test("the detail pane of an Issue that closes and leaves the list keeps its fields with the values that telemetry reads, and its body", async () => {
  using shown = await board();
  const { setup, waitFor, home } = shown;
  select(shown, github);
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines[3] === githubRows[0]);
  // Telemetry reads the close of #14, which has no agent, and its new body in its own process.
  const telemetry = openDatabase(userDatabaseFile(home));
  telemetry.run("UPDATE issue SET state = 'closed', body = 'Write one row for each agent.' WHERE id = 1");
  telemetry.close();
  const closed = await waitFor((lines) => lines.includes("   state       closed"));
  expect(closed.slice(3, 12)).toEqual(githubRows.map((row) => row.replace("Write one agent row.", "Write one row for each agent.").replace("state       open", "state       closed")));
  expect(closed.some((line) => line.includes("Write one agent row."))).toBe(false);
  expect(closed.filter((line) => line.includes("Write one row for each agent."))).toHaveLength(2);
  // Each field that enter opens shows in the pane.
  setup.mockInput.pressEnter();
  expect((await waitFor((lines) => lines[4]?.trim() === "/▏")).slice(3, 7)).toEqual([" › Projects    Billing", "               /▏", "               › ● Billing", "                   Roadmap"]);
}, 20_000);

test("a tab to a field out of a short pane scrolls the pane so that the field and its open list show, j scrolls it away again, and a long list keeps its selected choice in the pane", async () => {
  using shown = await board();
  const { setup, waitFor, home } = shown;
  select(shown, github);
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines[3] === githubRows[0]);
  // The pane shows 6 lines, from the line 3 to the line 8.
  setup.resize(width, 10);
  const short = await waitFor((lines) => lines[9]?.includes("tab field") === true);
  expect(short.slice(3, 9)).toEqual(githubRows.slice(0, 6));
  for (let step = 0; step < 8; step += 1) setup.mockInput.pressTab();
  const down = await waitFor((lines) => lines[8] === " › milestone   none");
  expect(down.slice(3, 9)).toEqual([...githubRows.slice(3, 8), " › milestone   none"]);
  setup.mockInput.pressEnter();
  const list = await waitFor((lines) => lines[8]?.trim() === "v1");
  expect(list.slice(5, 9)).toEqual([" › milestone   none", "               /▏", "               › ● none", "                   v1"]);
  setup.mockInput.pressEscape();
  for (let step = 0; step < 8; step += 1) setup.mockInput.pressKey("j");
  await waitFor((lines) => !lines.slice(3, 9).some((line) => line.includes("milestone")));
  setup.mockInput.pressTab({ shift: true });
  const up = await waitFor((lines) => lines.slice(3, 9).includes(" › assignees   none"));
  expect(up[3]).toBe(" › assignees   none");

  // Telemetry reads 14 more labels, so the labels to pick do not fit in the pane: its last line counts them.
  const telemetry = openDatabase(userDatabaseFile(home));
  const names = Array.from({ length: 14 }, (_, at) => `label${String(at + 1).padStart(2, "0")}`);
  telemetry.run(`INSERT INTO option (tracker, source, kind, parent, source_id, name) VALUES ${names.map((name) => `('github', 'acme/data', 'label', NULL, 'l-${name}', '${name}')`).join(", ")}`);
  telemetry.close();
  setup.mockInput.pressTab({ shift: true });
  setup.mockInput.pressTab({ shift: true });
  setup.mockInput.pressEnter();
  for (let step = 0; step < 3; step += 1) setup.mockInput.pressArrow("down");
  const long = await waitFor((lines) => lines.slice(3, 9).includes("               ›   label02"));
  expect(long.slice(3, 8)).toEqual([" › labels      none", "               /▏", "                   label01", "               ›   label02", "                 3-4 of 16"]);
}, 20_000);

test("a write of the board that telemetry settles as failed or skipped shows its reason one time, leaves no mark on the row, and shows its outcome in the detail pane", async () => {
  using shown = await board();
  const { setup, db, waitFor, home } = shown;
  select(shown, github);
  const add = await edit(shown, 1, 5, async () => {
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
  expect(failed[6]).toBe(" ›        #14  One agent for one Issue                                           Todo  ○ ready");

  // The notice leaves at the next key, and a later commit of telemetry does not show it again.
  setup.mockInput.pressKey("j");
  setup.mockInput.pressKey("k");
  await waitFor((lines) => !lines.some((line) => line.includes("Failed:")));
  telemetry.run("INSERT INTO signal (source_id, observed_at, issue_id, fact, url) VALUES ('s1', ?, 2, '#15 changed', 'https://github.com/acme/data/issues/15')", [Date.now()]);
  await Bun.sleep(300);
  await setup.renderOnce();
  expect(setup.captureCharFrame().includes("Failed:")).toBe(false);

  const title = await edit(shown, 1, 1, async () => {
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
  expect(skipped[6]).toBe(" ›        #14  One agent for one Issue  draft                                    Todo  ○ ready");

  setup.mockInput.pressKey("j");
  setup.mockInput.pressKey("k");
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines[height - 1] === paneKeys);
  for (let step = 0; step < 10; step += 1) setup.mockInput.pressKey("j");
  const detail = await waitFor((lines) => lines.some((line) => line.trim() === "Writes"));
  const writes = detail.findIndex((line) => line.trim() === "Writes");
  // The age of each write is its newest time, as "now" here.
  expect(detail.slice(writes, writes + 5)).toEqual([
    " Writes",
    "  now  ↷ skipped  title \"One agent for one Issue!\"",
    "                  The title on GitHub is \"One agent per Issue\", not the title that Lander read.",
    '  now  ✕ failed   add label "bug"',
    "                  GitHub refused the label: Resource not accessible by integration.",
  ]);
  telemetry.close();
}, 20_000);

test("the list of a field says what enter does, offers a current value that the source no longer offers, and names why it is empty, and the text field shows the end of a long text", async () => {
  using shown = await board();
  const { setup, db, waitFor, home } = shown;
  // #14 is also in the Project Archive, which the source no longer offers, for example because it closed.
  const other = openDatabase(userDatabaseFile(home));
  other.exec(`
    INSERT INTO project (id, tracker, source_id, title, url) VALUES (3, 'github', 'p9', 'Archive', 'https://github.com/orgs/acme/projects/9');
    INSERT INTO issue_project (issue_id, project_id, position, status_option) VALUES (1, 3, 1, NULL);
  `);
  other.close();
  select(shown, github);
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines[3] === " › Projects    Billing, Archive");
  setup.mockInput.pressEnter();
  const projects = await waitFor((lines) => lines[4]?.trim() === "/▏");
  expect(projects.slice(3, 8)).toEqual([" › Projects    Billing, Archive", "               /▏", "               › ● Billing", "                   Roadmap", "                 ● Archive"]);
  expect(projects[height - 1]).toContain("enter remove");
  setup.mockInput.pressArrow("down");
  expect((await waitFor((lines) => lines[height - 1]?.includes("enter add") === true))[height - 1]).toContain("enter add");
  await setup.mockInput.typeText("arch");
  setup.mockInput.pressEnter();
  await waitFor(() => newest(db, 1) !== undefined);
  expect(newest(db, 1)).toMatchObject({ field: "projects", kind: "remove", value: { id: "p9", name: "Archive" } });

  setup.mockInput.pressTab();
  setup.mockInput.pressEnter();
  await waitFor((lines) => selectedRow(lines)?.endsWith("▏") === true);
  await setup.mockInput.typeText(" with a long end that goes past the edge of the detail pane of the board XYZ");
  const long = await waitFor((lines) => selectedRow(lines)?.endsWith("XYZ▏") === true);
  expect(selectedRow(long)).toStartWith(" › title       …");
  expect(selectedRow(long)).toHaveLength(width);
  setup.mockInput.pressEscape();
  setup.mockInput.pressEscape();
  await waitFor((lines) => lines[height - 1]?.includes("enter open") === true);

  // #15 is in no Project, so it has no status to pick.
  select(shown, 6);
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines.some((line) => line.includes(" #15 · data")));
  setup.mockInput.pressTab();
  setup.mockInput.pressTab();
  setup.mockInput.pressEnter();
  const status = await waitFor((lines) => lines.some((line) => line.trim() === "/▏"));
  const row = status.indexOf(" › status      none");
  expect(status.slice(row, row + 3)).toEqual([" › status      none", "               /▏", "                 #15 is in no GitHub Project, so it has no status. Add a Project first."]);
  setup.mockInput.pressEscape();
  await waitFor((lines) => !lines.some((line) => line.includes("Add a Project first.")));
}, 20_000);

test("a pending create of an Issue has a line under its Repo with its mark and a preview, and a failed one leaves the list", async () => {
  using shown = await board();
  const { db, waitFor, home } = shown;
  // The CLI adds the create in its own process, and telemetry settles it there.
  const other = openDatabase(userDatabaseFile(home));
  const id = addCreate(other, [{ name: "data", github: ["acme/data"], linear: ["DATA"] }], { repo: "data", tracker: "github", source: "acme/data" }, { title: "Refunds", body: "", labels: [], assignees: [], milestone: null, projects: [], status: null, priority: null, due_date: null }, Date.now());
  const pending = await waitFor((lines) => lines.some((line) => line.includes("Refunds")));
  // A create has no status, so it leaves the status column of the Issues blank.
  expect(pending[5]).toMatch(/^ +Refunds +◌ write pending {8}\+ new +now$/);
  select(shown, 1);
  const preview = await waitFor((lines) => lines.some((line) => line.includes("Telemetry sends it")));
  expect(preview.map((line) => line.trim()).join(" ")).toContain("data · GitHub acme/data · ◌ pending Telemetry sends it, and the line becomes the Issue when GitHub or Linear shows it.");
  other.run("UPDATE write SET settled_at = ?, outcome = 'failed', reason = 'GitHub refused the create: Resource not accessible by integration' WHERE id = ?", [Date.now(), id]);
  const failed = await waitFor((lines) => !lines.some((line) => line.includes("Refunds")));
  expect(failed.some((line) => line.includes("write pending") || line.includes("GitHub refused the create"))).toBe(false);
  expect(readWrites(db, { ids: [id] })[0]?.issue_id).toBeNull();
  other.close();
}, 20_000);

test("n asks for the source of a Repo with two, then the title, opens the editor for the body, and adds the create of the Issue in the selected Project when the source offers it", async () => {
  using shown = await board();
  const { setup, db, waitFor } = shown;
  const creating = async (title: string) => {
    await setup.mockInput.typeText(title);
    setup.mockInput.pressEnter();
    await waitFor((lines) => lines.some((line) => line === ` Body of the new Issue "${title}"`));
  };
  // From the Project Payments, which the Linear team DATA offers.
  select(shown, linear - 1);
  setup.mockInput.pressKey("n");
  const sources = await waitFor((lines) => lines.some((line) => line.includes("GitHub acme/data")));
  expect(sources.some((line) => line.includes("New Issue in data"))).toBe(true);
  expect(sources.some((line) => line.includes("Linear DATA"))).toBe(true);
  setup.mockInput.pressKey("j");
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines.some((line) => line.includes("New Issue in data › DATA")));
  // An empty title keeps the form open with the reason, before the editor opens.
  await setup.mockInput.typeText("  ");
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines.some((line) => line.includes("The title of an Issue cannot be empty.")));
  setup.mockInput.pressBackspace();
  setup.mockInput.pressBackspace();
  await creating("Refunds");
  await setup.mockInput.typeText("Each refund.");
  setup.mockInput.pressKey("s", { ctrl: true });
  await waitFor((lines) => lines.map((line) => line.trim()).join(" ").includes('Pending: new Issue "Refunds" in DATA in the Project "Payments". Telemetry sends it.'));

  // From #14, which GitHub offers in no Project that the form offers, with an empty body.
  select(shown, github);
  setup.mockInput.pressKey("n");
  await waitFor((lines) => lines.some((line) => line.includes("GitHub acme/data")));
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines.some((line) => line.includes("New Issue in data › acme/data")));
  await creating("Invoices");
  setup.mockInput.pressKey("s", { ctrl: true });
  await waitFor((lines) => lines.map((line) => line.trim()).join(" ").includes('Pending: new Issue "Invoices" in acme/data'));

  const creates = readWrites(db, "pending").flatMap((write) => (write.kind === "create" ? [write] : []));
  const fields = { labels: [], assignees: [], milestone: null, status: null, priority: null, due_date: null };
  expect(creates.map(({ tracker, source, value }) => ({ tracker, source, title: value.title, body: value.body, projects: value.projects }))).toEqual([
    { tracker: "linear", source: "DATA", title: "Refunds", body: "Each refund.", projects: [{ id: "lp1", name: "Payments" }] },
    { tracker: "github", source: "acme/data", title: "Invoices", body: "", projects: expect.any(Array) },
  ]);
  expect(creates[0]?.value).toMatchObject(fields);
  // A Linear create carries the UUID of its Issue from the start, so a create that runs again finds the Issue.
  expect(creates[0]?.source_id).toBe(`create:${creates[0]?.value.id}`);
}, 20_000);
