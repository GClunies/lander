import { expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { rgbToHex } from "@opentui/core";
import { join } from "node:path";
import { userConfigFile } from "../../../src/core/config/load.ts";
import { openUserDatabase } from "../../../src/core/database.ts";
import { readDrafts } from "../../../src/core/sync/draft.ts";
import { readWrites } from "../../../src/core/sync/write.ts";
import { landerTheme } from "../../../src/board/theme/theme.ts";
import { scratchFolder } from "../../scratch.ts";
import { openScreen } from "../screen.ts";
import { board, github, height, keys, select, selectedCell, type Shown } from "./scene.tsx";

const issue = { kind: "issue", id: 1 } as const;

/** The draft of the body of #14, with its base, its text, and the value of its write. */
function bodyDraft(db: Database) {
  return readDrafts(db, issue).map(({ field, base, text, write }) => ({ field, base, text, write: write?.value ?? null }));
}

/** The tabs from the title of a GitHub Issue, which is selected when its detail pane opens, to its description. */
const tabsToBody = 7;

/** Opens the detail pane of the selected Issue again, selects its description, opens the editor on it, and waits for its title. */
async function openBody({ setup, waitFor }: Shown, key = "#14") {
  setup.mockInput.pressEscape();
  setup.mockInput.pressKey("e");
  for (let step = 0; step < tabsToBody; step += 1) setup.mockInput.pressTab();
  setup.mockInput.pressEnter();
  return waitFor((lines) => lines.some((line) => line === ` Body of ${key}`));
}

/** The text color of the first span of the line `row` that holds the text, as `#rrggbb`. */
function colorOf({ setup }: Shown, row: number, text: string): string | undefined {
  const span = setup.captureSpans().lines[row]?.spans.find((shown) => shown.text.includes(text));
  return span === undefined ? undefined : rgbToHex(span.fg);
}

test("enter on the body opens the editor in place of the detail pane, each key types into it, each change stores the draft, and ctrl+s saves it with the stored text as its base", async () => {
  using shown = await board();
  const { setup, db, waitFor } = shown;
  select(shown, github);
  const opened = await openBody(shown);
  // The enter that opened the editor is not typed, and the editor shows the text in place of the list, with its keys in the rule.
  expect(opened.slice(3, 6)).toEqual([" Body of #14", "", "  Write one agent row."]);
  expect(opened[height - 1]).toBe(keys("ctrl+s save  esc leave"));
  expect(bodyDraft(db)).toEqual([]);

  // The keys of the board type into the editor, tab adds two spaces, home and end move in the line, ctrl+c does not quit, and a paste goes in.
  await setup.mockInput.typeText("jqenx");
  setup.mockInput.pressTab();
  setup.mockInput.pressKey("END");
  await setup.mockInput.typeText(" Then.");
  setup.mockInput.pressEnter();
  await setup.mockInput.typeText("Next");
  setup.mockInput.pressKey("HOME");
  setup.mockInput.pressCtrlC();
  await setup.mockInput.typeText("> ");
  await setup.mockInput.pasteBracketedText("pasted ");
  const text = "jqenx  Write one agent row. Then.\n> pasted Next";
  await waitFor(() => bodyDraft(db)[0]?.text === text);
  expect(setup.renderer.isDestroyed).toBe(false);
  expect(bodyDraft(db)).toEqual([{ field: "body", base: "Write one agent row.", text, write: null }]);

  // cmd+c copies the selection with OSC 52, and types nothing.
  const copied: string[] = [];
  setup.renderer.copyToClipboardOSC52 = (selected: string) => copied.push(selected) > 0;
  setup.mockInput.pressKey("END", { shift: true });
  setup.mockInput.pressKey("c", { super: true });
  await waitFor(() => copied.length > 0);
  expect(copied).toEqual(["Next"]);
  expect(bodyDraft(db)[0]?.text).toBe(text);

  setup.mockInput.pressKey("s", { ctrl: true });
  await waitFor((lines) => lines[height - 1]?.includes("Pending: body on #14. Telemetry sends it.") === true);
  // The editor goes back to the detail pane with the description selected, and the keys typed in the editor did not move the selection of the list.
  const pane = await waitFor((lines) => lines.some((line) => line.startsWith("› Description")));
  expect(selectedCell(pane)).toBe("› Description  ◌");
  setup.mockInput.pressEscape();
  const list = await waitFor((lines) => lines[height - 1]?.includes("enter open") === true);
  expect(list.find((line) => line.startsWith(" ›"))).toContain("#14");
  expect(readWrites(db, { issue: 1 }).map(({ field, base, value }) => ({ field, base, value }))).toEqual([{ field: "body", base: "Write one agent row.", value: text }]);
  expect(bodyDraft(db)).toEqual([{ field: "body", base: "Write one agent row.", text, write: text }]);
}, 20_000);

test("esc with no change leaves the editor at once, and esc after a change asks to save, keep the draft, discard it, or keep editing, and each answer does its job", async () => {
  using shown = await board();
  const { setup, db, waitFor } = shown;
  select(shown, github);
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines.includes("  Description"));
  await openBody(shown);
  setup.mockInput.pressEscape();
  await waitFor((lines) => lines.includes("› Description") && !lines.some((line) => line === " Body of #14"));

  await openBody(shown);
  await setup.mockInput.typeText("A");
  setup.mockInput.pressEscape();
  const asked = await waitFor((lines) => lines.some((line) => line.includes("Your changes are not saved.")));
  expect(asked.at(-2)?.trim()).toBe("Your changes are not saved.  s save to GitHub  d keep as a draft  x discard  esc keep editing");
  // Another key does nothing, and esc goes back to the text with the cursor where it was.
  setup.mockInput.pressKey("q");
  setup.mockInput.pressEscape();
  await waitFor((lines) => lines[height - 1] === keys("ctrl+s save  esc leave"));
  await setup.mockInput.typeText("B");
  await waitFor(() => bodyDraft(db)[0]?.text === "ABWrite one agent row.");

  // d keeps the draft, the detail pane shows it with its keys, and the list tags the line of the Issue.
  setup.mockInput.pressEscape();
  await waitFor((lines) => lines.some((line) => line.includes("Your changes are not saved.")));
  setup.mockInput.pressKey("d");
  const pane = await waitFor((lines) => lines.includes("  Drafts"));
  const drafts = pane.indexOf("  Drafts");
  expect(pane.slice(drafts, drafts + 3)).toEqual(["  Drafts", "  Description  not saved", "               r resend my text  v revert to the text of GitHub"]);
  setup.mockInput.pressEscape();
  const list = await waitFor((lines) => lines.some((line) => line.includes("One agent for one Issue  draft")));
  const row = list.findIndex((line) => line.includes("One agent for one Issue  draft"));
  expect(colorOf(shown, row, "draft")).toBe(landerTheme.warn);

  // The body opens the editor on the text of the draft, esc with no change leaves it for the detail pane, and after a change x discards the draft.
  const again = await openBody(shown);
  expect(again[5]).toBe("  ABWrite one agent row.");
  setup.mockInput.pressEscape();
  await waitFor((lines) => lines.includes("  Description  not saved"));
  expect(bodyDraft(db)[0]?.text).toBe("ABWrite one agent row.");
  await openBody(shown);
  await setup.mockInput.typeText("Z");
  setup.mockInput.pressEscape();
  await waitFor((lines) => lines.some((line) => line.includes("Your changes are not saved.")));
  setup.mockInput.pressKey("x");
  await waitFor((lines) => lines.includes("› Description") && lines.includes("  Write one agent row.") && !lines.includes("  Drafts"));
  expect(bodyDraft(db)).toEqual([]);

  // s saves as ctrl+s does.
  await openBody(shown);
  await setup.mockInput.typeText("C");
  setup.mockInput.pressEscape();
  await waitFor((lines) => lines.some((line) => line.includes("Your changes are not saved.")));
  setup.mockInput.pressKey("s");
  await waitFor((lines) => lines[height - 1]?.includes("Pending: body on #14. Telemetry sends it.") === true);
  expect(readWrites(db, { issue: 1 }).map(({ base, value }) => ({ base, value }))).toEqual([{ base: "Write one agent row.", value: "CWrite one agent row." }]);
}, 20_000);

test("each answer of esc acts on the text that the editor shows, a chord answers nothing, and a key in the same read of the terminal as the key that ends the editor changes no draft after it", async () => {
  using shown = await board();
  const { setup, db, waitFor } = shown;
  // One read of the terminal with each key in it, as a fast typist or a busy terminal gives them.
  const chunk = (keys: string) => setup.renderer.stdin.emit("data", Buffer.from(keys));
  const [esc, ctrlS] = ["\x1b[27u", "\x1b[115;5u"];
  const asks = (lines: string[]) => lines.some((line) => line.includes("Your changes are not saved."));
  select(shown, github);

  // cmd+x is no answer, and a paste while the question shows is in the text that s saves, with the draft linked to the write.
  await openBody(shown);
  await setup.mockInput.typeText("A");
  setup.mockInput.pressEscape();
  await waitFor(asks);
  setup.mockInput.pressKey("x", { super: true });
  await setup.mockInput.pasteBracketedText("P ");
  await waitFor(() => bodyDraft(db)[0]?.text === "AP Write one agent row.");
  expect(asks(await waitFor(() => true))).toBe(true);
  setup.mockInput.pressKey("s");
  await waitFor((lines) => lines[height - 1]?.includes("Pending: body on #14.") === true);
  await Bun.sleep(50);
  expect(bodyDraft(db)).toEqual([{ field: "body", base: "Write one agent row.", text: "AP Write one agent row.", write: "AP Write one agent row." }]);
  db.run("DELETE FROM draft");
  db.run("DELETE FROM write");

  // A key with esc and x in one read: the discard keeps no draft.
  await openBody(shown);
  chunk(`B${esc}x`);
  await waitFor((lines) => !lines.some((line) => line === " Body of #14"));
  await Bun.sleep(50);
  expect(bodyDraft(db)).toEqual([]);

  // A key with esc and d in one read: the kept draft has the key.
  await openBody(shown);
  chunk(`C${esc}d`);
  await waitFor((lines) => !lines.some((line) => line === " Body of #14"));
  await Bun.sleep(50);
  expect(bodyDraft(db)).toEqual([{ field: "body", base: "Write one agent row.", text: "CWrite one agent row.", write: null }]);
  db.run("DELETE FROM draft");

  // A key with ctrl+s in one read: the save has the key, and its draft keeps the link to the write, so the settle of the write deletes it.
  await openBody(shown);
  chunk(`D${ctrlS}`);
  await waitFor((lines) => lines[height - 1]?.includes("Pending: body on #14.") === true);
  await Bun.sleep(50);
  expect(bodyDraft(db)).toEqual([{ field: "body", base: "Write one agent row.", text: "DWrite one agent row.", write: "DWrite one agent row." }]);
  expect(setup.renderer.isDestroyed).toBe(false);
}, 20_000);

test("a session with no typed change stores no draft and leaves on esc at once, also for a text with mixed line breaks and for a draft whose save is pending", async () => {
  using shown = await board();
  const { setup, db, waitFor } = shown;
  const left = (lines: string[]) => !lines.some((line) => line === " Body of #14");
  db.run("UPDATE issue SET body = ? WHERE id = 1", ["One\r\ntwo\nthree\rfour"]);
  select(shown, github);
  await openBody(shown);
  await Bun.sleep(300);
  expect(bodyDraft(db)).toEqual([]);
  setup.mockInput.pressKey("s", { ctrl: true });
  await waitFor((lines) => lines[height - 1]?.includes("The body of #14 did not change, so Lander wrote nothing.") === true);
  await openBody(shown);
  setup.mockInput.pressEscape();
  const after = await waitFor(left);
  expect(after.some((line) => line.includes("Your changes are not saved."))).toBe(false);
  expect(bodyDraft(db)).toEqual([]);

  // A draft whose save is pending opens on its text, and esc with no key leaves it and its write.
  await openBody(shown);
  await setup.mockInput.typeText("X");
  setup.mockInput.pressKey("s", { ctrl: true });
  await waitFor((lines) => lines[height - 1]?.includes("Pending: body on #14.") === true);
  await openBody(shown);
  await Bun.sleep(300);
  setup.mockInput.pressEscape();
  expect((await waitFor(left)).some((line) => line.includes("Your changes are not saved."))).toBe(false);
  const text = "XOne\ntwo\nthree\nfour";
  expect(bodyDraft(db)).toEqual([{ field: "body", base: "One\r\ntwo\nthree\rfour", text, write: text }]);
  expect(readWrites(db, { issue: 1 }).map(({ outcome }) => outcome)).toEqual([null]);
}, 20_000);

test("the editor of a Project summary names it, a kept draft tags the Project line, and a heading shows in the accent color", async () => {
  using shown = await board();
  const { setup, db, waitFor } = shown;
  select(shown, 1);
  setup.mockInput.pressKey("e");
  await waitFor((lines) => lines.some((line) => line.includes('Edit the Project "Billing"')));
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines.some((line) => line === ' Summary of the Project "Billing"'));
  await setup.mockInput.typeText("# Plan");
  const painted = await waitFor((lines) => lines[5] === "  # Plan" && colorOf(shown, 5, "#") === landerTheme.accent);
  expect(painted[5]).toBe("  # Plan");
  setup.mockInput.pressKey("s", { ctrl: true });
  await waitFor((lines) => lines[height - 1]?.includes('Pending: summary on the Project "Billing"') === true);
  // While the save is pending, the line has no tag, and a skipped save tags it in the color bad.
  expect(setup.captureCharFrame()).not.toContain("  draft");
  const [write] = readWrites(db, { project: 1 });
  db.run("UPDATE write SET settled_at = ?, outcome = 'skipped', reason = 'The summary on GitHub changed.' WHERE id = ?", [Date.now(), write?.id ?? -1]);
  setup.mockInput.pressKey("R");
  const list = await waitFor((lines) => lines.some((line) => line.includes("Billing  draft")));
  expect(colorOf(shown, list.findIndex((line) => line.includes("Billing  draft")), "draft")).toBe(landerTheme.bad);
}, 20_000);

test("n opens the editor for the body after the title, ctrl+s creates the Issue with it, and esc always asks to create the Issue, to discard it, or to keep editing", async () => {
  using shown = await board();
  const { setup, db, waitFor } = shown;
  const creates = () => readWrites(db, "pending").flatMap((write) => (write.kind === "create" ? [{ title: write.value.title, body: write.value.body }] : []));
  const start = async (title: string) => {
    select(shown, github);
    setup.mockInput.pressKey("n");
    await waitFor((lines) => lines.some((line) => line.includes("GitHub acme/data")));
    setup.mockInput.pressEnter();
    await waitFor((lines) => lines.some((line) => line.includes("New Issue in data › acme/data")));
    await setup.mockInput.typeText(title);
    setup.mockInput.pressEnter();
    return waitFor((lines) => lines.some((line) => line === ` Body of the new Issue "${title}"`));
  };
  const opened = await start("Refunds");
  expect(opened[height - 1]).toBe(keys("ctrl+s create  esc leave"));
  setup.mockInput.pressEscape();
  const asked = await waitFor((lines) => lines.some((line) => line.includes("The new Issue is not created.")));
  expect(asked[height - 1]).toBe(keys("The new Issue is not created.  s create the Issue  x discard  esc keep editing"));
  setup.mockInput.pressKey("x");
  await waitFor((lines) => lines.some((line) => line.includes("One agent for one Issue")));
  expect(creates()).toEqual([]);

  await start("Invoices");
  await setup.mockInput.typeText("Each invoice.");
  setup.mockInput.pressEscape();
  await waitFor((lines) => lines.some((line) => line.includes("The new Issue is not created.")));
  setup.mockInput.pressEscape();
  await waitFor((lines) => lines[height - 1] === keys("ctrl+s create  esc leave"));
  setup.mockInput.pressKey("s", { ctrl: true });
  await waitFor((lines) => lines[height - 1]?.includes('Pending: new Issue "Invoices" in acme/data.') === true);
  expect(creates()).toEqual([{ title: "Invoices", body: "Each invoice." }]);
}, 20_000);

// The built binary in a headless terminal, because only a process that dies shows that the draft keeps the text, and only the binary
// shows that the tree-sitter thread of the highlights loads from the binary.
const cols = 100;
const rows = 30;

/** A home folder with the Repo data, which has the GitHub repository acme/data, and #14 with a body. */
async function editorHome() {
  const home = scratchFolder("lander-home-");
  const repo = join(home, "repos", "data");
  await Bun.write(join(repo, ".lander.toml"), "rungs = []\n");
  await Bun.write(userConfigFile(home), `[[repos]]\npath = "${repo}"\ngithub = ["acme/data"]\n`);
  const db = openUserDatabase(home);
  db.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES
      (1, 1, 'github', 'acme/data', 'i14', '#14', 'One agent for one Issue', 'The first line.', 'https://github.com/acme/data/issues/14', 'open');
  `);
  db.close();
  return home;
}

test(
  "a board killed in the editor keeps the typed text as a draft that is not saved, and the next board tags the line, shows the draft in the detail pane, opens the editor on it, highlights its heading, and saves it",
  async () => {
    const home = await editorHome();
    const db = openUserDatabase(home);
    const draft = () => readDrafts(db, issue).map(({ base, text, write }) => ({ base, text, write: write?.value ?? null }));
    {
      await using screen = await openScreen(home, { cols, rows });
      await screen.waitFor((lines) => lines.some((line) => line.includes("#14")));
      screen.press("jjj");
      await screen.waitFor((lines) => lines.some((line) => line.startsWith(" ›") && line.includes("#14")));
      screen.press("e");
      await screen.waitFor((lines) => lines.some((line) => line.includes("tab field  enter edit")));
      screen.press(`${"\t".repeat(tabsToBody)}\r`);
      await screen.waitFor((lines) => lines.some((line) => line.trimEnd() === " Body of #14"));
      screen.press("# Mine\rjk");
      for (const end = Date.now() + 10_000; draft()[0]?.text !== "# Mine\njkThe first line." && Date.now() < end; ) await Bun.sleep(50);
    }
    expect(draft()).toEqual([{ base: "The first line.", text: "# Mine\njkThe first line.", write: null }]);

    await using screen = await openScreen(home, { cols, rows });
    const list = await screen.waitFor((lines) => lines.some((line) => line.includes("One agent for one Issue  draft")));
    const row = list.findIndex((line) => line.includes("One agent for one Issue  draft"));
    expect(screen.colorsAt(list[row]?.indexOf("draft") ?? 0, row).fg).toBe(landerTheme.warn);
    screen.press("jjj");
    await screen.waitFor((lines) => lines.some((line) => line.startsWith(" ›") && line.includes("#14")));
    screen.press("e");
    const pane = (await screen.waitFor((lines) => lines.some((line) => line.includes("tab field  enter edit")))).map((line) => line.trimEnd());
    const drafts = pane.indexOf("  Drafts");
    expect(pane.slice(drafts, drafts + 6)).toEqual(["  Drafts", "  Description  not saved", "               r resend my text  v revert to the text of GitHub", "", "  Description", "  The first line."]);
    screen.press(`${"\t".repeat(tabsToBody)}\r`);
    const opened = await screen.waitFor((lines) => lines[5]?.trimEnd() === "  # Mine" && screen.colorsAt(2, 5).fg === landerTheme.accent);
    expect(opened.slice(3, 7).map((line) => line.trimEnd())).toEqual([" Body of #14", "", "  # Mine", "  jkThe first line."]);
    screen.press("\x13");
    await screen.waitFor((lines) => lines.some((line) => line.includes("Pending: body on #14. Telemetry sends it.")));
    expect(draft()).toEqual([{ base: "The first line.", text: "# Mine\njkThe first line.", write: "# Mine\njkThe first line." }]);
    db.close();
  },
  { timeout: 40_000 },
);

test(
  "in the built binary, each answer of esc does its job, r resends a kept draft after a yes to overwrite the change in the Tracker, v discards it, and s creates the new Issue of n",
  async () => {
    const home = await editorHome();
    const db = openUserDatabase(home);
    const draft = () => readDrafts(db, issue).map(({ base, text, write }) => ({ base, text, write: write?.value ?? null }));
    const writes = () => readWrites(db, { issue: 1 }).map(({ base, value, outcome }) => ({ base, value, outcome }));
    const skip = () => db.run("UPDATE write SET settled_at = ?, outcome = 'skipped', reason = 'The body on GitHub changed.' WHERE outcome IS NULL", [Date.now()]);
    await using screen = await openScreen(home, { cols, rows });
    const has = (text: string) => (lines: string[]) => lines.some((line) => line.includes(text));
    const until = async (done: () => boolean) => {
      for (const end = Date.now() + 10_000; !done() && Date.now() < end; ) await Bun.sleep(25);
      return done();
    };
    const asked = has("Your changes are not saved.");
    // esc goes back to the list, so e opens the detail pane with its title selected.
    const open = async () => {
      screen.press("\x1b");
      await screen.waitFor(has("enter open"));
      screen.press("e");
      await screen.waitFor(has("tab field  enter edit"));
      screen.press(`${"\t".repeat(tabsToBody)}\r`);
      return screen.waitFor((lines) => lines.some((line) => line.trimEnd() === " Body of #14"));
    };
    const closed = (lines: string[]) => !lines.some((line) => line.trimEnd() === " Body of #14");
    await screen.waitFor(has("#14"));
    screen.press("jjj");
    await screen.waitFor((lines) => lines.some((line) => line.startsWith(" ›") && line.includes("#14")));

    // esc asks, another key does nothing, esc keeps editing, and d keeps the draft, which the list tags.
    await open();
    screen.press("A");
    expect(await until(() => draft()[0]?.text === "AThe first line.")).toBe(true);
    screen.press("\x1b");
    await screen.waitFor(asked);
    screen.press("q");
    screen.press("\x1b");
    await screen.waitFor((lines) => !asked(lines) && has("ctrl+s save  esc leave")(lines));
    screen.press("B");
    expect(await until(() => draft()[0]?.text === "ABThe first line.")).toBe(true);
    screen.press("\x1b");
    await screen.waitFor(asked);
    screen.press("d");
    await screen.waitFor(has("  Description  not saved"));
    screen.press("\x1b");
    await screen.waitFor(has("One agent for one Issue  draft"));
    expect(draft()).toEqual([{ base: "The first line.", text: "ABThe first line.", write: null }]);

    // e opens the draft, esc with no change leaves at once, and x after a change discards the draft.
    await open();
    screen.press("\x1b");
    expect(asked(await screen.waitFor(closed))).toBe(false);
    await open();
    screen.press("C");
    expect(await until(() => draft()[0]?.text === "CABThe first line.")).toBe(true);
    screen.press("\x1b");
    await screen.waitFor(asked);
    screen.press("x");
    await screen.waitFor((lines) => closed(lines) && !has("  draft")(lines));
    expect(draft()).toEqual([]);

    // s saves as ctrl+s does.
    await open();
    screen.press("D");
    expect(await until(() => draft()[0]?.text === "DThe first line.")).toBe(true);
    screen.press("\x1b");
    await screen.waitFor(asked);
    screen.press("s");
    await screen.waitFor(has("Pending: body on #14. Telemetry sends it."));
    expect(draft()).toEqual([{ base: "The first line.", text: "DThe first line.", write: "DThe first line." }]);

    // Telemetry skips the save, and the body changes on GitHub. r asks, and a yes resends the draft with the text of GitHub as its base.
    skip();
    db.run("UPDATE issue SET body = 'Theirs.' WHERE id = 1");
    screen.press("\x1b");
    await screen.waitFor(has("One agent for one Issue  draft"));
    screen.press("\r");
    await screen.waitFor(has("r resend my text  v revert to the text of GitHub"));
    screen.press("r");
    await screen.waitFor(has("GitHub changed the body since you started. Overwrite it with your text?"));
    screen.press("y");
    await screen.waitFor(has("Pending: body on #14. Telemetry sends it."));
    expect(writes().at(-1)).toEqual({ base: "Theirs.", value: "DThe first line.", outcome: null });

    // Telemetry skips it again. v asks, and a yes discards the draft.
    skip();
    await screen.waitFor(has("  Description  kept"));
    screen.press("v");
    await screen.waitFor(has("Discard your text?"));
    screen.press("y");
    await screen.waitFor(has("Lander discarded your text of the body of #14."));
    expect(draft()).toEqual([]);

    // n opens the editor for the body after the title, esc asks, and s creates the Issue with the body.
    screen.press("\x1b");
    await screen.waitFor((lines) => lines.some((line) => line.startsWith(" ›") && line.includes("#14")));
    screen.press("n");
    await screen.waitFor(has("New Issue in data"));
    screen.press("Refunds\r");
    await screen.waitFor(has(' Body of the new Issue "Refunds"'));
    screen.press("Each refund.");
    screen.press("\x1b");
    await screen.waitFor(has("The new Issue is not created."));
    screen.press("s");
    await screen.waitFor(has('Pending: new Issue "Refunds" in acme/data.'));
    expect(readWrites(db, "pending").flatMap((write) => (write.kind === "create" ? [{ title: write.value.title, body: write.value.body }] : []))).toEqual([{ title: "Refunds", body: "Each refund." }]);
    db.close();
  },
  { timeout: 60_000 },
);
