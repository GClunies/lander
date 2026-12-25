import { expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { openDatabase, userDatabaseFile } from "../../../src/core/database.ts";
import { addCreate, readWrites } from "../../../src/core/sync/write.ts";
import { board, github, height, inside, linear, select, type Shown, width } from "./scene.tsx";

/** The newest write of the Issue. */
function newest(db: Database, issue: number) {
  return readWrites(db, { issue }).at(-1);
}

/** Opens the form of the selected Issue, chooses the field at its place in the form, does `then` in it, and waits for its write. */
async function edit(shown: Shown, issue: number, field: number, then: () => Promise<void>) {
  const before = readWrites(shown.db, { issue }).length;
  shown.setup.mockInput.pressKey("e");
  for (let step = 0; step < field; step += 1) shown.setup.mockInput.pressKey("j");
  shown.setup.mockInput.pressEnter();
  await then();
  await shown.waitFor(() => readWrites(shown.db, { issue }).length > before);
  const write = newest(shown.db, issue);
  return write === undefined ? undefined : { field: write.field, kind: write.kind, value: write.value, outcome: write.outcome };
}

test("e opens the fields of a GitHub Issue with their values, and each field adds its write, which the row shows as pending", async () => {
  using shown = await board();
  const { setup, waitFor } = shown;
  select(shown, github);
  setup.mockInput.pressKey("e");
  const form = await waitFor((lines) => lines.some((line) => line.includes("Edit #14")));
  expect(form[3]?.trim()).toStartWith("╭─ Edit #14 ─");
  expect(inside(form.slice(4, 13))).toEqual([
    "› title       One agent for one Issue",
    "  body        Write one agent row.",
    "  state       open",
    "  status      Billing: Todo",
    "  labels      none",
    "  Projects    Billing",
    "  blocked by  none",
    "  assignees   none",
    "  milestone   none",
  ]);
  const hints = "j k move  enter choose  esc close";
  expect(form[height - 1]).toBe(` ${"─".repeat(width - 6 - hints.length)} ${hints} ──`);
  setup.mockInput.pressEscape();
  await waitFor((lines) => !lines.some((line) => line.includes("Edit #14")));

  const label = await edit(shown, 1, 4, async () => {
    const pick = await waitFor((lines) => lines.some((line) => line.includes("Edit #14 › labels")));
    expect(inside(pick.slice(4, 7))).toEqual(["/▏", "›   bug", "    documentation"]);
    await setup.mockInput.typeText("doc");
    setup.mockInput.pressEnter();
  });
  expect(label).toEqual({ field: "labels", kind: "add", value: { id: "l-doc", name: "documentation" }, outcome: null });
  const pending = await waitFor((lines) => lines[height - 1]?.includes("Pending") === true);
  expect(pending[height - 1]).toStartWith(' ── Pending: add label "documentation" on #14. Telemetry sends it. ──');
  expect(pending[6]).toBe(" ›        #14  One agent for one Issue                                ◌ write pending  ○ ready");

  expect(
    await edit(shown, 1, 0, async () => {
      await setup.mockInput.typeText(" now");
      setup.mockInput.pressEnter();
    }),
  ).toEqual({ field: "title", kind: "set", value: "One agent for one Issue now", outcome: null });
  expect(
    await edit(shown, 1, 2, async () => {
      setup.mockInput.pressArrow("down");
      setup.mockInput.pressEnter();
    }),
  ).toEqual({ field: "state", kind: "set", value: "closed", outcome: null });
  const picks: [number, string, unknown][] = [
    [3, "done", { field: "status", kind: "set", value: { project: { id: "p3", name: "Billing" }, name: "Done" } }],
    [5, "road", { field: "projects", kind: "add", value: { id: "p4", name: "Roadmap" } }],
    [5, "bill", { field: "projects", kind: "remove", value: { id: "p3", name: "Billing" } }],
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
}, 20_000);

test("e on a Linear Issue offers its own fields, each adds its write, and a refused value keeps the form with the reason", async () => {
  using shown = await board();
  const { setup, db, waitFor } = shown;
  select(shown, linear);
  setup.mockInput.pressKey("e");
  const form = await waitFor((lines) => lines.some((line) => line.includes("Edit DATA-1")));
  expect(inside(form.slice(4, 14)).map((line) => line.slice(0, 28).trimEnd())).toEqual([
    "› title       Rate limit the",
    "  body        none",
    "  status      Todo",
    "  labels      none",
    "  Projects    Payments",
    "  blocked by  none",
    "  assignees   none",
    "  milestone   none",
    "  priority    none",
    "  due date    none",
  ]);
  setup.mockInput.pressEscape();
  await waitFor((lines) => !lines.some((line) => line.includes("Edit DATA-1")));

  const picks: [number, string, unknown][] = [
    [2, "prog", { field: "status", kind: "set", value: { project: null, name: "In Progress" } }],
    [3, "bug", { field: "labels", kind: "add", value: { id: "ll-bug", name: "Bug" } }],
    [4, "none", { field: "projects", kind: "set", value: null }],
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
  setup.mockInput.pressKey("e");
  for (let step = 0; step < 9; step += 1) setup.mockInput.pressKey("j");
  setup.mockInput.pressEnter();
  await setup.mockInput.typeText("2026-13-01");
  setup.mockInput.pressEnter();
  const refused = await waitFor((lines) => lines.some((line) => line.includes("A due date is a day")));
  expect(refused.some((line) => line.includes("Edit DATA-1 › due date"))).toBe(true);
  expect(refused.map((line) => line.trim()).join(" ")).toContain("A due date is a day as YYYY-MM-DD, for example 2026-12-31, not 2026-13-01.");
  expect(readWrites(db, { issue: 3 })).toHaveLength(count);
}, 20_000);

test("a write of the board that telemetry settles as failed or skipped shows its reason one time, leaves no mark on the row, and shows its outcome in the detail pane", async () => {
  using shown = await board();
  const { setup, db, waitFor, home } = shown;
  select(shown, github);
  const add = await edit(shown, 1, 4, async () => {
    await setup.mockInput.typeText("bug");
    setup.mockInput.pressEnter();
  });
  expect(add?.outcome).toBeNull();
  const write = newest(db, 1);
  if (write === undefined) throw new Error("The board added no write.");

  // Telemetry settles the write in its own process.
  const telemetry = openDatabase(userDatabaseFile(home));
  const settle = (id: number, outcome: string, reason: string) =>
    telemetry.run("UPDATE write SET settled_at = ?, outcome = ?, reason = ? WHERE id = ?", [Date.now(), outcome, reason, id]);
  settle(write.id, "failed", "GitHub refused the label: Resource not accessible by integration.");
  const failed = await waitFor((lines) => lines.some((line) => line.includes("Failed:")));
  expect(failed.map((line) => line.trim()).join(" ")).toContain('Failed: add label "bug" on #14. GitHub refused the label: Resource not accessible by integration.');
  expect(failed[6]).toBe(" ›        #14  One agent for one Issue                                                 ○ ready");

  // The notice leaves at the next key, and a later commit of telemetry does not show it again.
  setup.mockInput.pressKey("j");
  setup.mockInput.pressKey("k");
  await waitFor((lines) => !lines.some((line) => line.includes("Failed:")));
  telemetry.run("INSERT INTO signal (source_id, observed_at, issue_id, fact, url) VALUES ('s1', ?, 2, '#15 changed', 'https://github.com/acme/data/issues/15')", [Date.now()]);
  await Bun.sleep(300);
  await setup.renderOnce();
  expect(setup.captureCharFrame().includes("Failed:")).toBe(false);

  const title = await edit(shown, 1, 0, async () => {
    await setup.mockInput.typeText("!");
    setup.mockInput.pressEnter();
  });
  expect(title?.value).toBe("One agent for one Issue!");
  const second = newest(db, 1);
  if (second === undefined) throw new Error("The board added no second write.");
  settle(second.id, "skipped", 'The title on GitHub is "One agent per Issue", not the title that Lander read.');
  const skipped = await waitFor((lines) => lines.map((line) => line.trim()).join(" ").includes("Skipped: title"));
  expect(skipped.map((line) => line.trim()).join(" ")).toContain('Skipped: title "One agent for one Issue!" on #14. The title on GitHub is "One agent per Issue", not the title that Lander read.');
  // The skipped save keeps the draft of the title, so the line tags it.
  expect(skipped[6]).toBe(" ›        #14  One agent for one Issue  draft                                          ○ ready");

  setup.mockInput.pressKey("j");
  setup.mockInput.pressKey("k");
  setup.mockInput.pressEnter();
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

test("the form says what enter does, offers a current value that the source no longer offers, names why a list is empty, and shows the end of a long text", async () => {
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
  setup.mockInput.pressKey("e");
  await waitFor((lines) => lines.some((line) => line.includes("Edit #14")));
  for (let step = 0; step < 5; step += 1) setup.mockInput.pressKey("j");
  setup.mockInput.pressEnter();
  const projects = await waitFor((lines) => lines.some((line) => line.includes("Edit #14 › Projects")));
  expect(inside(projects.slice(4, 8))).toEqual(["/▏", "› ● Billing", "    Roadmap", "  ● Archive"]);
  expect(projects[height - 1]).toContain("enter remove");
  setup.mockInput.pressArrow("down");
  expect((await waitFor((lines) => lines[height - 1]?.includes("enter add") === true))[height - 1]).toContain("enter add");
  await setup.mockInput.typeText("arch");
  setup.mockInput.pressEnter();
  await waitFor(() => newest(db, 1) !== undefined);
  expect(newest(db, 1)).toMatchObject({ field: "projects", kind: "remove", value: { id: "p9", name: "Archive" } });

  setup.mockInput.pressKey("e");
  await waitFor((lines) => lines.some((line) => line.includes("Edit #14")));
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines.some((line) => line.includes("Edit #14 › title")));
  await setup.mockInput.typeText(" with a long end that goes past the edge of the popup of the form XYZ");
  const long = await waitFor((lines) => lines.some((line) => line.includes("XYZ▏")));
  expect(long.some((line) => line.includes("…"))).toBe(true);
  setup.mockInput.pressEscape();
  setup.mockInput.pressEscape();
  await waitFor((lines) => !lines.some((line) => line.includes("Edit #14")));

  // #15 is in no Project, so it has no status to pick.
  select(shown, 6);
  setup.mockInput.pressKey("e");
  await waitFor((lines) => lines.some((line) => line.includes("Edit #15")));
  for (let step = 0; step < 3; step += 1) setup.mockInput.pressKey("j");
  setup.mockInput.pressEnter();
  const status = await waitFor((lines) => lines.some((line) => line.includes("Edit #15 › status")));
  expect(inside(status).join(" ")).toContain("#15 is in no GitHub Project, so it has no status. Add a Project first.");
  setup.mockInput.pressEscape();
  setup.mockInput.pressEscape();
  await waitFor((lines) => !lines.some((line) => line.includes("Edit #15")));
}, 20_000);

test("a pending create of an Issue has a line under its Repo with its mark and a preview, and a failed one leaves the list", async () => {
  using shown = await board();
  const { db, waitFor, home } = shown;
  // The CLI adds the create in its own process, and telemetry settles it there.
  const other = openDatabase(userDatabaseFile(home));
  const id = addCreate(other, [{ name: "data", github: ["acme/data"], linear: ["DATA"] }], { repo: "data", tracker: "github", source: "acme/data" }, { title: "Refunds", body: "", labels: [], assignees: [], milestone: null, projects: [], status: null, priority: null, due_date: null }, Date.now());
  const pending = await waitFor((lines) => lines.some((line) => line.includes("Refunds")));
  expect(pending[5]).toMatch(/^ +Refunds +◌ write pending  \+ new +now$/);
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
