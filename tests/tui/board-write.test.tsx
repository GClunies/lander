import { expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { chmod } from "node:fs/promises";
import { join } from "node:path";
import { testRender } from "@opentui/solid";
import { Board } from "../../src/board/board.tsx";
import { userConfigFile } from "../../src/core/config/load.ts";
import { openDatabase, openUserDatabase, userDatabaseFile } from "../../src/core/database.ts";
import { addCreate, readWrites } from "../../src/core/sync/write.ts";
import { scratchFolder } from "../scratch.ts";
import { noTelemetry, scene } from "../telemetry/scene.ts";
import { openScreen } from "./screen.ts";

const width = 100;
const height = 30;

/**
 * The rows of the scene and more: #14 in the GitHub Project Billing with the status Todo, #15 with no Project, the Linear Issue DATA-1 in
 * the Project Payments, DATA-2, and the values that telemetry read for each source to pick.
 */
const seed = `
  INSERT INTO project (id, tracker, source_id, title, url) VALUES
    (1, 'github', 'p3', 'Billing', 'https://github.com/orgs/acme/projects/3'),
    (2, 'linear', 'lp1', 'Payments', 'https://linear.app/acme/project/payments');
  INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state, workflow_state, priority) VALUES
    (2, 1, 'github', 'acme/data', 'i15', '#15', 'Invoices', '', 'https://github.com/acme/data/issues/15', 'open', NULL, NULL),
    (3, 1, 'linear', 'DATA', 'l1', 'DATA-1', 'Rate limit the login', '', 'https://linear.app/acme/issue/DATA-1', 'open', '{"id":"w1","name":"Todo"}', 0),
    (4, 1, 'linear', 'DATA', 'l2', 'DATA-2', 'Retry the export job', '', 'https://linear.app/acme/issue/DATA-2', 'open', '{"id":"w1","name":"Todo"}', 0);
  INSERT INTO issue_project (issue_id, project_id, position, status_option) VALUES (1, 1, 0, '{"id":"s1","name":"Todo"}'), (3, 2, 0, NULL);
  INSERT INTO option (tracker, source, kind, parent, source_id, name) VALUES
    ('github', 'acme/data', 'label', NULL, 'l-bug', 'bug'),
    ('github', 'acme/data', 'label', NULL, 'l-doc', 'documentation'),
    ('github', 'acme/data', 'person', NULL, 'u-alice', 'alice'),
    ('github', 'acme/data', 'milestone', NULL, 'm1', 'v1'),
    ('github', 'acme/data', 'project', NULL, 'p3', 'Billing'),
    ('github', 'acme/data', 'project', NULL, 'p4', 'Roadmap'),
    ('github', 'acme/data', 'status', 'p3', 's1', 'Todo'),
    ('github', 'acme/data', 'status', 'p3', 's2', 'Done'),
    ('linear', 'DATA', 'label', NULL, 'll-bug', 'Bug'),
    ('linear', 'DATA', 'person', NULL, 'lu-bob', 'bob'),
    ('linear', 'DATA', 'project', NULL, 'lp1', 'Payments'),
    ('linear', 'DATA', 'milestone', 'lp1', 'lm1', 'Beta'),
    ('linear', 'DATA', 'status', NULL, 'w1', 'Todo'),
    ('linear', 'DATA', 'status', NULL, 'w2', 'In Progress');
`;

/** The board of the scene with the seed, in the database file of its home folder, so that another connection can write as telemetry does. */
async function board() {
  const world = await scene();
  const db = openUserDatabase(world.home);
  db.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES
      (1, 1, 'github', 'acme/data', 'i14', '#14', 'One agent for one Issue', 'Write one agent row.', 'https://github.com/acme/data/issues/14', 'open');
    ${seed}
  `);
  const tabs = { focus: async () => undefined, close: async () => undefined };
  const setup = await testRender(() => <Board telemetry={noTelemetry} configFile={world.configFile} control={{ ...world.control, db }} {...tabs} />, { width, height, kittyKeyboard: true });
  const frame = () => setup.captureCharFrame().split("\n").slice(0, height).map((line) => line.trimEnd());
  const waitFor = async (done: (lines: string[]) => boolean): Promise<string[]> => {
    for (const deadline = Date.now() + 5_000; Date.now() < deadline; await Bun.sleep(10)) {
      await setup.renderOnce();
      if (done(frame())) return frame();
    }
    throw new Error(`The board did not match:\n${frame().join("\n")}`);
  };
  await waitFor((lines) => lines.some((line) => line.includes("DATA-2")));
  return {
    ...world,
    db,
    setup,
    waitFor,
    [Symbol.dispose]() {
      setup.renderer.destroy();
      db.close();
    },
  };
}

/** The text of the lines inside the border of the popup. */
const inside = (lines: string[]) => lines.map((line) => line.replace(/^[^│]*│ /, "").replace(/ *│$/, ""));

type Shown = Awaited<ReturnType<typeof board>>;

/** The newest write of the Issue. */
function newest(db: Database, issue: number) {
  return readWrites(db, { issue }).at(-1);
}

/** Moves the selection from the Repo line to the line `at` of the list. */
function select({ setup }: Shown, at: number) {
  for (const key of ["k", "k", "k", "k", "k", "k", "k", "k"]) setup.mockInput.pressKey(key);
  for (let step = 0; step < at; step += 1) setup.mockInput.pressKey("j");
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

// The lines of the list: the Repo, Billing, #14, Payments, DATA-1, No Project, #15, DATA-2.
const github = 2;
const linear = 4;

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
  expect(pending[5]).toBe(" ›        #14  One agent for one Issue                              ◌ write pending  ○ planned");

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
  expect(failed[5]).toBe(" ›        #14  One agent for one Issue                                               ○ planned");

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
  expect(skipped[5]).toBe(" ›        #14  One agent for one Issue                                               ○ planned");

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
  expect(pending[4]).toMatch(/^ +Refunds +◌ write pending  \+ new +now$/);
  select(shown, 1);
  const preview = await waitFor((lines) => lines.some((line) => line.includes("Telemetry sends it")));
  expect(preview.map((line) => line.trim()).join(" ")).toContain("data · GitHub acme/data · ◌ pending Telemetry sends it, and the line becomes the Issue when GitHub or Linear shows it.");
  other.run("UPDATE write SET settled_at = ?, outcome = 'failed', reason = 'GitHub refused the create: Resource not accessible by integration' WHERE id = ?", [Date.now(), id]);
  const failed = await waitFor((lines) => !lines.some((line) => line.includes("Refunds")));
  expect(failed.some((line) => line.includes("write pending") || line.includes("GitHub refused the create"))).toBe(false);
  expect(readWrites(db, { ids: [id] })[0]?.issue_id).toBeNull();
  other.close();
}, 20_000);

// The built binary in a headless terminal, because only a real terminal lets the board suspend for $EDITOR.
const cols = 100;
const rows = 30;

/**
 * A home folder with the Repo data, which has the GitHub repository acme/data and the Linear team DATA, a database with #14 and with DATA-1
 * in the Linear Project Payments, which the team offers, and an
 * editor that adds a line to the file that it opens, as a person does in an editor, and writes the path of each file to `opened`. `temp` is the temp folder of the board.
 */
async function editorHome() {
  const home = scratchFolder("lander-home-");
  const repo = join(home, "repos", "data");
  await Bun.write(join(repo, ".lander.toml"), "rungs = []\n");
  await Bun.write(userConfigFile(home), `[[repos]]\npath = "${repo}"\ngithub = ["acme/data"]\nlinear = ["DATA"]\n`);
  const db = openUserDatabase(home);
  db.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES
      (1, 1, 'github', 'acme/data', 'i14', '#14', 'One agent for one Issue', 'The first line.', 'https://github.com/acme/data/issues/14', 'open'),
      (2, 1, 'linear', 'DATA', 'l1', 'DATA-1', 'Rate limit the login', '', 'https://linear.app/acme/issue/DATA-1', 'open');
    INSERT INTO project (id, tracker, source_id, title, url) VALUES (1, 'linear', 'lp1', 'Payments', 'https://linear.app/acme/project/payments');
    INSERT INTO issue_project (issue_id, project_id, position) VALUES (2, 1, 0);
    INSERT INTO option (tracker, source, kind, parent, source_id, name) VALUES ('linear', 'DATA', 'project', NULL, 'lp1', 'Payments');
  `);
  db.close();
  const editor = join(home, "editor.sh");
  const opened = join(home, "opened");
  await Bun.write(editor, `#!/bin/sh\nprintf '%s\\n' "$1" >> "${opened}"\n[ -s "$1" ] && printf '\\n' >> "$1"\nprintf 'Added in the editor.\\n' >> "$1"\n`);
  await chmod(editor, 0o755);
  const temp = scratchFolder("lander-temp-");
  return { home, editor, temp, opened };
}

/** Whether the screen shows the text on one line, or wrapped onto the lines above the rule. */
const shows = (lines: string[], text: string) => lines.map((line) => line.trim()).join(" ").includes(text);

test(
  "e on the body runs $EDITOR on the body with the board suspended, then the board comes back with the write of the new body pending",
  async () => {
    const { home, editor, temp, opened } = await editorHome();
    await using screen = await openScreen(home, { cols, rows, wrapper: ["/usr/bin/env", `EDITOR=${editor}`], temp });
    // The lines of the list: the Repo, Payments, DATA-1, No Project, and #14.
    await screen.waitFor((l) => l[7]?.includes("#14") === true);
    screen.press("jjjj");
    await screen.waitFor((l) => l[7]?.startsWith(" ›") === true);
    screen.press("e");
    await screen.waitFor((l) => l.some((line) => line.includes("Edit #14")));
    screen.press("j\r");
    const back = await screen.waitFor((l) => shows(l, "Pending: body on #14. Telemetry sends it."));
    expect(back[7]).toContain("◌ write pending");
    expect(back.some((line) => line.includes("Edit #14"))).toBe(false);

    const db = openUserDatabase(home);
    expect(readWrites(db, { issue: 1 }).map(({ field, kind, value, outcome }) => ({ field, kind, value, outcome }))).toEqual([
      { field: "body", kind: "set", value: "The first line.\nAdded in the editor.", outcome: null },
    ]);
    db.close();
    // The editor opened a temporary file in the temp folder of the board, and the file is gone.
    const [file = ""] = (await Bun.file(opened).text()).trim().split("\n");
    expect(file.startsWith(temp)).toBe(true);
    expect(await Bun.file(file).exists()).toBe(false);
  },
  { timeout: 20_000 },
);

test(
  "n asks for the source of a Repo with two, then the title, runs $EDITOR for the body, and adds the create of the Issue in the selected Project when the source offers it",
  async () => {
    const { home, editor, temp } = await editorHome();
    await using screen = await openScreen(home, { cols, rows, wrapper: ["/usr/bin/env", `EDITOR=${editor}`], temp });
    await screen.waitFor((l) => l[7]?.includes("#14") === true);
    screen.press("j");
    await screen.waitFor((l) => l[4]?.startsWith(" ›") === true);
    screen.press("n");
    const sources = await screen.waitFor((l) => l.some((line) => line.includes("GitHub acme/data")));
    expect(sources.some((line) => line.includes("New Issue in data"))).toBe(true);
    expect(sources.some((line) => line.includes("Linear DATA"))).toBe(true);
    screen.press("j\r");
    await screen.waitFor((l) => l.some((line) => line.includes("New Issue in data › DATA")));
    // An empty title keeps the form open with the reason, before the editor runs.
    screen.press("  \r");
    await screen.waitFor((l) => l.some((line) => line.includes("The title of an Issue cannot be empty.")));
    screen.press("\x7f\x7f");
    await screen.waitFor((l) => !l.some((line) => line.includes("The title of an Issue cannot be empty.")));
    screen.press("Refunds");
    await screen.waitFor((l) => l.some((line) => line.includes("Refunds▏")));
    screen.press("\r");
    await screen.waitFor((l) => shows(l, 'Pending: new Issue "Refunds" in DATA in the Project "Payments". Telemetry sends it.'));

    screen.press("n");
    await screen.waitFor((l) => l.some((line) => line.includes("GitHub acme/data")));
    screen.press("\r");
    await screen.waitFor((l) => l.some((line) => line.includes("New Issue in data › acme/data")));
    screen.press("Invoices\r");
    await screen.waitFor((l) => shows(l, 'Pending: new Issue "Invoices" in acme/data. Telemetry sends it.'));

    const db = openUserDatabase(home);
    const creates = readWrites(db, "pending").flatMap((write) => (write.field === "issue" ? [write] : []));
    db.close();
    const fields = { labels: [], assignees: [], milestone: null, status: null, priority: null, due_date: null };
    // The Linear team offers the selected Project Payments, and the GitHub repository does not.
    expect(creates.map(({ tracker, source, value }) => ({ tracker, source, value }))).toEqual([
      { tracker: "linear", source: "DATA", value: { id: expect.any(String), title: "Refunds", body: "Added in the editor.", ...fields, projects: [{ id: "lp1", name: "Payments" }] } },
      { tracker: "github", source: "acme/data", value: { id: null, title: "Invoices", body: "Added in the editor.", ...fields, projects: [] } },
    ]);
    // A Linear create carries the UUID of its Issue from the start, so a create that runs again finds the Issue.
    expect(creates[0]?.source_id).toBe(`create:${creates[0]?.value.id}`);
  },
  { timeout: 20_000 },
);
