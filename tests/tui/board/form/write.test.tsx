import { expect, test } from "bun:test";
import { openDatabase, userDatabaseFile } from "../../../../src/core/database.ts";
import { readWrites } from "../../../../src/core/sync/write.ts";
import { board, github, height, keys, linear, row, select, selectedCell, titleRule, width } from "../scene.tsx";
import { edit, githubAt, newest, paneKeys, underLeft, underRight } from "./fields.ts";

test("each field of a GitHub Issue adds its write from the detail pane, which the field and the line show as pending, and the field shows the value that telemetry reads", async () => {
  using shown = await board();
  const { setup, waitFor, home } = shown;
  select(shown, github);
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines[5] === "› One agent for one Issue");

  const label = await edit(shown, 1, githubAt.labels, async () => {
    const pick = await waitFor((lines) => lines.some((line) => line.trim() === "/▏"));
    // The list shows from the column of the values of its field.
    expect(pick.slice(9, 13)).toEqual([row("  Projects   Billing", "› Labels     none"), underRight("/▏"), underRight("›   bug"), underRight("    documentation")]);
    expect(pick[height - 1]).toBe(keys("↑ ↓ move  type filter  enter add  esc close"));
    await setup.mockInput.typeText("doc");
    setup.mockInput.pressEnter();
  });
  expect(label).toEqual({ field: "labels", kind: "add", value: { id: "l-doc", name: "documentation" }, outcome: null });
  // The write closes the list, the field stays selected, and its value ends with the mark of the pending write.
  const pending = await waitFor((lines) => lines[height - 1]?.includes("Pending") === true);
  expect(pending[height - 1]).toStartWith(' ── Pending: add label "documentation" on #14. Telemetry sends it. ──');
  expect(selectedCell(pending)).toBe("› Labels     none  ◌");
  expect(pending.some((line) => line.trim() === "/▏")).toBe(false);

  // Telemetry sends the write and reads the new labels in its own process, and the field shows them with no mark.
  const telemetry = openDatabase(userDatabaseFile(home));
  telemetry.run("UPDATE write SET settled_at = ?, outcome = 'done' WHERE issue_id = 1", [Date.now()]);
  telemetry.run(`UPDATE issue SET labels = '["documentation"]' WHERE id = 1`);
  telemetry.close();
  expect(selectedCell(await waitFor((lines) => selectedCell(lines)?.includes("documentation") === true))).toBe("› Labels     documentation");

  // The title is a text field in its place, which starts from the title. esc adds no write and keeps the field selected.
  setup.mockInput.pressEscape();
  setup.mockInput.pressEnter();
  setup.mockInput.pressEnter();
  const text = await waitFor((lines) => selectedCell(lines) === "› One agent for one Issue▏");
  expect(text[height - 1]).toBe(keys("enter save  esc close"));
  await setup.mockInput.typeText("!");
  await waitFor((lines) => selectedCell(lines) === "› One agent for one Issue!▏");
  const count = readWrites(shown.db, { issue: 1 }).length;
  setup.mockInput.pressEscape();
  const closed = await waitFor((lines) => lines[height - 1] === paneKeys);
  expect(selectedCell(closed)).toBe("› One agent for one Issue");
  expect(readWrites(shown.db, { issue: 1 })).toHaveLength(count);

  expect(
    await edit(shown, 1, githubAt.title, async () => {
      await waitFor((lines) => selectedCell(lines) === "› One agent for one Issue!▏");
      await setup.mockInput.typeText(" now");
      setup.mockInput.pressEnter();
    }),
  ).toEqual({ field: "title", kind: "set", value: "One agent for one Issue! now", outcome: null });
  expect(
    await edit(shown, 1, githubAt.status, async () => {
      const pick = await waitFor((lines) => lines.some((line) => line.trim() === "/▏"));
      expect(pick.slice(8, 18)).toEqual([
        row("› Status     Todo", "  Phase      ◔ Planned"),
        underLeft("/▏"),
        underLeft("    Draft"),
        underLeft("    Backlog"),
        underLeft("› ● Todo"),
        underLeft("    In progress"),
        underLeft("    In review"),
        underLeft("    Done"),
        underLeft("    Not planned"),
        row("  Projects   Billing", "  Labels     documentation"),
      ]);
      await setup.mockInput.typeText("done");
      setup.mockInput.pressEnter();
    }),
  ).toEqual({ field: "status", kind: "set", value: { project: null, name: "Done" }, outcome: null });
  const picks: [number, string, unknown][] = [
    [githubAt.projects, "road", { field: "projects", kind: "add", value: { id: "p4", name: "Roadmap" } }],
    [githubAt.projects, "bill", { field: "projects", kind: "remove", value: { id: "p3", name: "Billing" } }],
    [githubAt.labels, "doc", { field: "labels", kind: "remove", value: { id: "l-doc", name: "documentation" } }],
    [githubAt.blockers, "#15", { field: "blockers", kind: "add", value: { id: "i15", key: "#15" } }],
    [githubAt.assignees, "ali", { field: "assignees", kind: "add", value: { id: "u-alice", name: "alice" } }],
    [githubAt.milestone, "v1", { field: "milestone", kind: "set", value: { id: "m1", name: "v1" } }],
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

/** The place of each field of a Linear Issue in the order of tab, which skips the phase. */
const linearAt = { status: 1, projects: 2, labels: 3, priority: 4, assignees: 5, estimate: 6, milestone: 7, blockers: 8, dueDate: 9, team: 10 };

test("each field of a Linear Issue adds its write from the detail pane, and a refused value keeps the field open with the reason under it", async () => {
  using shown = await board();
  const { setup, db, waitFor } = shown;
  select(shown, linear);
  setup.mockInput.pressEnter();
  const pane = await waitFor((lines) => lines[5] === "› Rate limit the login");
  expect(pane.slice(3, 20)).toEqual([
    "  DATA-1 · data · Linear",
    "",
    "› Rate limit the login",
    titleRule,
    "",
    row("  Status     Todo", "  Phase      ◔ Planned"),
    row("  Project    Payments", "  Labels     none"),
    row("  Priority   none", "  Assignees  none"),
    row("  Estimate   none", "  Milestone  none"),
    row("  Blockers   none", "  Due date   none"),
    "  Team       DATA",
    "",
    "  Signals",
    "  none",
    "",
    "  Description",
    "  none",
  ]);

  const picks: [number, string, unknown][] = [
    [linearAt.projects, "none", { field: "projects", kind: "set", value: null }],
    [linearAt.status, "prog", { field: "status", kind: "set", value: { project: null, name: "In Progress" } }],
    [linearAt.labels, "bug", { field: "labels", kind: "add", value: { id: "ll-bug", name: "Bug" } }],
    [linearAt.blockers, "DATA-2", { field: "blockers", kind: "add", value: { id: "l2", key: "DATA-2" } }],
    [linearAt.assignees, "bob", { field: "assignees", kind: "set", value: { id: "lu-bob", name: "bob" } }],
    [linearAt.milestone, "beta", { field: "milestone", kind: "set", value: { id: "lm1", name: "Beta" } }],
    [linearAt.priority, "high", { field: "priority", kind: "set", value: 2 }],
    [linearAt.estimate, "XL", { field: "estimate", kind: "set", value: { id: "8", name: "XL" } }],
    [linearAt.dueDate, "2026-12-31", { field: "due_date", kind: "set", value: "2026-12-31" }],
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
  for (let step = 0; step < linearAt.dueDate; step += 1) setup.mockInput.pressTab();
  setup.mockInput.pressEnter();
  await setup.mockInput.typeText("2026-13-01");
  setup.mockInput.pressEnter();
  const refused = await waitFor((lines) => lines.some((line) => line.includes("A due date is a day")));
  // The field keeps the mark of the pending write of the due date before it, and the reason wraps from the column of its value.
  expect(refused.slice(12, 17)).toEqual([
    row("  Blockers   none  ◌", "› Due date   2026-13-01▏  ◌"),
    underRight("A due date is a day as YYYY-MM-DD,"),
    underRight("for example 2026-12-31, not"),
    underRight("2026-13-01."),
    "  Team       DATA",
  ]);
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
  const move = await edit(shown, 3, linearAt.team, async () => {
    const pick = await waitFor((lines) => lines.some((line) => line.includes("OPS  Operations")));
    expect(pick.slice(13, 17)).toEqual(["› Team       DATA", underLeft("/▏"), underLeft("› ● DATA  Data"), underLeft("    OPS  Operations  leaves the board")]);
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
  await waitFor((lines) => lines[5] === "› Rate limit the login");
  for (let step = 0; step < linearAt.team; step += 1) setup.mockInput.pressTab();
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines.some((line) => line.includes("OPS  Operations")));
  await setup.mockInput.typeText("ops");
  setup.mockInput.pressEnter();
  const refused = await waitFor((lines) => lines.some((line) => line.includes("DATA-1 has ")));
  expect(refused.map((line) => line.trim()).join(" ")).toContain(reason);
  expect(readWrites(db, { issue: 3 })).toHaveLength(0);
}, 20_000);

test("the estimate of a Linear Issue picks a value of the scale of its team or none, its field shows the value that telemetry reads and the line shows it after the status, and the pick of none clears it", async () => {
  using shown = await board();
  const { setup, waitFor, home } = shown;
  select(shown, linear);
  const set = await edit(shown, 3, linearAt.estimate, async () => {
    const pick = await waitFor((lines) => lines.some((line) => line.includes("XL")));
    expect(pick.slice(11, 19)).toEqual([
      row("› Estimate   none", "  Milestone  none"),
      underLeft("/▏"),
      underLeft("› ● none"),
      underLeft("    XS"),
      underLeft("    S"),
      underLeft("    M"),
      underLeft("    L"),
      underLeft("    XL"),
    ]);
    await setup.mockInput.typeText("m");
    setup.mockInput.pressEnter();
  });
  expect(set).toEqual({ field: "estimate", kind: "set", value: { id: "3", name: "M" }, outcome: null });
  const pending = await waitFor((lines) => lines[height - 1]?.includes("Pending") === true);
  expect(pending[height - 1]).toStartWith(' ── Pending: estimate M on DATA-1. Telemetry sends it. ──');
  expect(selectedCell(pending)).toBe("› Estimate   none  ◌");

  // Telemetry sends the write and reads the new estimate in its own process, and the field and the list show it.
  const telemetry = openDatabase(userDatabaseFile(home));
  telemetry.run("UPDATE write SET settled_at = ?, outcome = 'done' WHERE issue_id = 3", [Date.now()]);
  telemetry.run("UPDATE issue SET estimate = 3 WHERE id = 3");
  telemetry.close();
  expect(selectedCell(await waitFor((lines) => selectedCell(lines)?.includes("M") === true))).toBe("› Estimate   M");
  setup.mockInput.pressEscape();
  const list = await waitFor((lines) => lines.some((line) => line.includes("Todo · M")));
  expect(list.find((line) => line.includes("DATA-1"))).toMatch(/DATA-1 {2}Rate limit the login +Todo · M {2}○ ready/);

  setup.mockInput.pressEnter();
  const clear = await edit(shown, 3, linearAt.estimate, async () => {
    await waitFor((lines) => lines.some((line) => line.includes("› ● M")));
    await setup.mockInput.typeText("none");
    setup.mockInput.pressEnter();
  });
  expect(clear).toEqual({ field: "estimate", kind: "set", value: null, outcome: null });
}, 20_000);

test("the estimate of a Linear Issue whose team has estimates off shows the reason in its list, and adds no write", async () => {
  using shown = await board();
  const { setup, db, waitFor } = shown;
  // Telemetry read the options of DATA, with no estimate scale.
  db.run("DELETE FROM option WHERE kind = 'estimate'");
  select(shown, linear);
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines[5] === "› Rate limit the login");
  for (let step = 0; step < linearAt.estimate; step += 1) setup.mockInput.pressTab();
  setup.mockInput.pressEnter();
  const off = await waitFor((lines) => lines.some((line) => line.includes("Estimates are off")));
  expect(off.map((line) => line.trim()).join(" ")).toContain("Estimates are off for the Linear team DATA, so DATA-1 takes no estimate.");
  setup.mockInput.pressEnter();
  setup.mockInput.pressEscape();
  await waitFor((lines) => lines[height - 1] === paneKeys);
  expect(readWrites(db, { issue: 3 })).toHaveLength(0);
}, 20_000);

test("the list of a field says what enter does, and offers a current value that the source no longer offers, and the text field shows the end of a long text", async () => {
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
  await waitFor((lines) => lines[9]?.startsWith("  Projects   Billing, Archive") === true);
  for (let step = 0; step < githubAt.projects; step += 1) setup.mockInput.pressTab();
  setup.mockInput.pressEnter();
  const projects = await waitFor((lines) => lines[10]?.trim() === "/▏");
  expect(projects.slice(9, 14)).toEqual([row("› Projects   Billing, Archive", "  Labels     none"), underLeft("/▏"), underLeft("› ● Billing"), underLeft("    Roadmap"), underLeft("  ● Archive")]);
  expect(projects[height - 1]).toContain("enter remove");
  setup.mockInput.pressArrow("down");
  expect((await waitFor((lines) => lines[height - 1]?.includes("enter add") === true))[height - 1]).toContain("enter add");
  await setup.mockInput.typeText("arch");
  setup.mockInput.pressEnter();
  await waitFor(() => newest(db, 1) !== undefined);
  expect(newest(db, 1)).toMatchObject({ field: "projects", kind: "remove", value: { id: "p9", name: "Archive" } });

  for (let step = 0; step < githubAt.projects; step += 1) setup.mockInput.pressTab({ shift: true });
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines[5] === "› One agent for one Issue▏");
  await setup.mockInput.typeText(" with a long end that goes past the edge of the detail pane of the board XYZ");
  const long = await waitFor((lines) => lines[5]?.endsWith("XYZ▏") === true);
  expect(long[5]).toStartWith("› …");
  // The title leaves the last cell of the pane blank, as its rule does.
  expect(long[5]).toHaveLength(width - 1);
}, 20_000);

test("a GitHub Issue with no status and in no Project shows none and its phase, and the pick of a status adds its write", async () => {
  using shown = await board();
  const { setup, waitFor } = shown;
  select(shown, 6);
  setup.mockInput.pressEnter();
  const pane = await waitFor((lines) => lines[3] === "  #15 · data · GitHub");
  expect(pane.slice(5, 10)).toEqual(["› Invoices", titleRule, "", row("  Status     none", "  Phase      ○ Backlog"), row("  Projects   none", "  Labels     none")]);
  const write = await edit(shown, 2, githubAt.status, async () => {
    await setup.mockInput.typeText("progress");
    setup.mockInput.pressEnter();
  });
  expect(write).toEqual({ field: "status", kind: "set", value: { project: null, name: "In progress" }, outcome: null });
}, 20_000);
