import { expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { chmod, rm } from "node:fs/promises";
import { join } from "node:path";
import { userConfigFile } from "../../../src/core/config/load.ts";
import { openUserDatabase } from "../../../src/core/database.ts";
import { readDrafts, saveDraft } from "../../../src/core/sync/draft.ts";
import { readWrites } from "../../../src/core/sync/write.ts";
import { scratchFolder } from "../../scratch.ts";
import { openScreen } from "../screen.ts";

// The built binary in a headless terminal, because only a real terminal lets the board suspend for $EDITOR.
const cols = 100;
const rows = 30;

/** The body of the GitHub Project Billing: a byte order mark, CRLF, a tab, and trailing spaces, with no newline at the end, as GitHub keeps it. */
const crlf = "\uFEFFline one  \r\nline two\r\n\tline three  ";

/**
 * A home folder with the Repo data, which has the GitHub repository acme/data and the Linear team DATA, and a database with #14 in the
 * GitHub Project Billing and DATA-1 in the Linear Project Payments, each Project with its summary and its body. Each editor gets the path
 * of the file to edit: `append` adds a line, as a person does, `change` changes one line and ends the file with a CRLF, as Vim does with a
 * file of CRLF lines, `hold` adds a line and then runs until the file `release` exists, `fail` adds a line and exits with an error at once,
 * and `record` copies the file to `seen` and saves no file, or saves the same text while the file `resave` exists.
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
    INSERT INTO project (id, tracker, source_id, title, url, summary, body) VALUES
      (1, 'github', 'p3', 'Billing', 'https://github.com/orgs/acme/projects/3', 'The billing work.', ''),
      (2, 'linear', 'lp1', 'Payments', 'https://linear.app/acme/project/payments', 'The payments work.', '');
    INSERT INTO issue_project (issue_id, project_id, position) VALUES (1, 1, 0), (2, 2, 0);
  `);
  db.run("UPDATE project SET body = ? WHERE id = ?", [crlf, 1]);
  db.run("UPDATE project SET body = ? WHERE id = ?", ["* one\n* two", 2]);
  db.close();
  const editor = async (name: string, script: string) => {
    const path = join(home, `${name}.sh`);
    await Bun.write(path, `#!/bin/sh\n${script}\n`);
    await chmod(path, 0o755);
    return path;
  };
  const append = `[ -s "$1" ] && printf '\\n' >> "$1"\nprintf 'Added in the editor.\\n' >> "$1"`;
  const change = join(home, "change.ts");
  await Bun.write(
    change,
    `const file = Bun.file(process.argv[2]);\nconst text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(await file.bytes());\nawait Bun.write(file, text.replace("line two", "line 2") + "\\r\\n");\n`,
  );
  const editors = {
    append: await editor("append", append),
    change: await editor("change", `exec "${process.execPath}" "${change}" "$1"`),
    hold: await editor("hold", `${append}\nfor _ in $(seq 300); do [ -e "${join(home, "release")}" ] && exit 0; sleep 0.1; done`),
    fail: await editor("fail", `${append}\nexit 1`),
    record: await editor("record", `cp "$1" "${join(home, "seen")}"\nif [ -e "${join(home, "resave")}" ]; then touch "$1"; fi`),
  };
  return { home, editors, temp: scratchFolder("lander-temp-") };
}

type Home = Awaited<ReturnType<typeof editorHome>>;

/**
 * The board of the home in a headless terminal, with the editor as `$EDITOR`. The quiet telemetry of an earlier board of the test leaves
 * its socket file, which the quiet telemetry of this board needs, so that this board starts no telemetry.
 */
async function boardOf({ home, temp }: Home, editor: string) {
  await rm(join(home, ".local", "share", "lander", "telemetry.sock"), { force: true });
  return openScreen(home, { cols, rows, wrapper: ["/usr/bin/env", `EDITOR=${editor}`], temp });
}

type Screen = Awaited<ReturnType<typeof boardOf>>;

/** Whether the screen shows the text on one line, or wrapped onto the lines above the rule. */
const shows = (lines: string[], text: string) => lines.map((line) => line.trim()).join(" ").includes(text);

/** Moves the selection of the list to the first line that holds the text. */
async function choose(screen: Screen, text: string) {
  const lines = await screen.waitFor((l) => l.some((line) => line.includes(text)) && l.some((line) => line.startsWith(" ›")));
  const at = lines.findIndex((line) => line.includes(text));
  const now = lines.findIndex((line) => line.startsWith(" ›"));
  screen.press((at > now ? "j" : "k").repeat(Math.abs(at - now)));
  await screen.waitFor((l) => l[at]?.startsWith(" ›") === true);
}

/** Opens the popup of `e`, waits for its title, and presses the keys in it. */
async function edit(screen: Screen, title: string, keys: string) {
  screen.press("e");
  await screen.waitFor((l) => l.some((line) => line.includes(title)));
  screen.press(keys);
}

/** The writes of the Project, as the board added them. */
function projectWrites(db: Database, project: number) {
  return readWrites(db, { project }).map(({ field, kind, base, value, outcome }) => ({ field, kind, base, value, outcome }));
}

test(
  "e on a Project line or in its detail pane, then enter on the summary or the body, runs $EDITOR and adds the write with the stored text as its base, for a GitHub and a Linear Project",
  async () => {
    const world = await editorHome();
    await using screen = await boardOf(world, world.editors.append);
    await choose(screen, "Billing");
    await edit(screen, 'Edit the Project "Billing"', "\r");
    await screen.waitFor((l) => shows(l, 'Pending: summary on the Project "Billing". Telemetry sends it.'));

    await choose(screen, "Payments");
    screen.press("\r");
    await screen.waitFor((l) => l.some((line) => line.trim() === "Summary"));
    await edit(screen, 'Edit the Project "Payments"', "j\r");
    await screen.waitFor((l) => shows(l, 'Pending: body on the Project "Payments". Telemetry sends it.'));

    const db = openUserDatabase(world.home);
    expect(projectWrites(db, 1)).toEqual([{ field: "summary", kind: "set", base: "The billing work.", value: "The billing work.\nAdded in the editor.", outcome: null }]);
    expect(projectWrites(db, 2)).toEqual([{ field: "body", kind: "set", base: "* one\n* two", value: "* one\n* two\nAdded in the editor.", outcome: null }]);
    db.close();
  },
  { timeout: 30_000 },
);

test(
  "with a draft whose base is not the stored text, the field opens the draft step with the change, and Edit my text saves over the change with the stored text as its base",
  async () => {
    const world = await editorHome();
    // Telemetry skipped the save of the draft, because the body changed in Linear since the user started.
    const db = openUserDatabase(world.home);
    const target = { kind: "project", id: 2 } as const;
    const skipped = saveDraft(db, { target, field: "body", base: "* one", text: "* one\n* mine" }, Date.now());
    db.run("UPDATE write SET settled_at = ?, outcome = 'skipped', reason = 'The body on Linear changed.' WHERE id = ?", [Date.now(), skipped]);

    await using screen = await boardOf(world, world.editors.append);
    await choose(screen, "Payments");
    await edit(screen, 'Edit the Project "Payments"', "j\r");
    const step = await screen.waitFor((l) => l.some((line) => line.includes("Discard my text")));
    expect(shows(step, "The body changed in Linear since you started.")).toBe(true);
    expect(step.flatMap((line) => line.match(/[› ] (Edit my text|Edit the text of Linear|Discard my text) +│ *$/)?.[1] ?? [])).toEqual(["Edit my text", "Edit the text of Linear", "Discard my text"]);
    screen.press("\r");
    await screen.waitFor((l) => shows(l, 'Pending: body on the Project "Payments". Telemetry sends it.'));

    const value = "* one\n* mine\nAdded in the editor.";
    expect(projectWrites(db, 2).at(-1)).toEqual({ field: "body", kind: "set", base: "* one\n* two", value, outcome: null });
    expect(readDrafts(db, target).map(({ base, text, write }) => ({ base, text, write: write?.value }))).toEqual([{ base: "* one\n* two", text: value, write: value }]);
    db.close();
  },
  { timeout: 30_000 },
);

test(
  "a board that closes during the editor or the title field keeps the text in the draft, and the field then offers Edit my text and starts from it",
  async () => {
    const world = await editorHome();
    const db = openUserDatabase(world.home);
    const issue = { kind: "issue", id: 1 } as const;
    const textOf = (field: string) => readDrafts(db, issue).find((draft) => draft.field === field)?.text;
    const mine = "The first line.\nAdded in the editor.";

    // The editor saves the file and runs on, and the board closes.
    const held = await boardOf(world, world.editors.hold);
    await choose(held, "#14");
    await edit(held, "Edit #14", "j\r");
    for (const end = Date.now() + 10_000; textOf("body") !== mine && Date.now() < end; ) await Bun.sleep(50);
    expect(textOf("body")).toBe(mine);
    await held[Symbol.asyncDispose]();
    await Bun.write(join(world.home, "release"), "");

    {
      await using screen = await boardOf(world, world.editors.record);
      await choose(screen, "#14");
      // `Edit the text of GitHub` with no change writes nothing and keeps the draft.
      await edit(screen, "Edit #14", "j\r");
      await screen.waitFor((l) => l.some((line) => line.includes("Edit my text")));
      screen.press("\x1b[B\r");
      await screen.waitFor((l) => shows(l, "The body of #14 did not change, so Lander wrote nothing."));
      expect(await Bun.file(join(world.home, "seen")).text()).toBe("The first line.");
      expect(textOf("body")).toBe(mine);
      // `Edit my text` starts from the draft, an exit with no save writes nothing and keeps the draft, and a save of the same text saves it.
      await edit(screen, "Edit #14", "j\r");
      await screen.waitFor((l) => l.some((line) => line.includes("Edit my text")));
      screen.press("\r");
      await screen.waitFor((l) => shows(l, "The body of #14 did not change, so Lander wrote nothing."));
      expect(await Bun.file(join(world.home, "seen")).text()).toBe(mine);
      expect(readWrites(db, { issue: 1 })).toEqual([]);
      expect(textOf("body")).toBe(mine);
      await Bun.write(join(world.home, "resave"), "");
      await edit(screen, "Edit #14", "j\r");
      await screen.waitFor((l) => l.some((line) => line.includes("Edit my text")));
      screen.press("\r");
      await screen.waitFor((l) => shows(l, "Pending: body on #14. Telemetry sends it."));
      expect(readWrites(db, { issue: 1 }).map(({ field, base, value }) => ({ field, base, value }))).toEqual([{ field: "body", base: "The first line.", value: mine }]);

      await edit(screen, "Edit #14", "\r");
      await screen.waitFor((l) => l.some((line) => line.includes("Edit #14 › title")));
      screen.press("!");
      for (const end = Date.now() + 10_000; textOf("title") === undefined && Date.now() < end; ) await Bun.sleep(50);
      expect(textOf("title")).toBe("One agent for one Issue!");
    }

    await using screen = await boardOf(world, world.editors.record);
    await choose(screen, "#14");
    await edit(screen, "Edit #14", "\r");
    await screen.waitFor((l) => l.some((line) => line.includes("Edit my text")));
    screen.press("\r");
    await screen.waitFor((l) => l.some((line) => line.includes("One agent for one Issue!▏")));
    db.close();
  },
  { timeout: 40_000 },
);

test(
  "an editor that saves and exits with an error adds no write, and the draft keeps its save",
  async () => {
    const world = await editorHome();
    await using screen = await boardOf(world, world.editors.fail);
    await choose(screen, "Billing");
    await edit(screen, 'Edit the Project "Billing"', "\r");
    await screen.waitFor((l) => shows(l, `The editor ${world.editors.fail} exited with code 1, so Lander wrote nothing.`));
    const db = openUserDatabase(world.home);
    expect(projectWrites(db, 1)).toEqual([]);
    expect(readDrafts(db, { kind: "project", id: 1 }).map(({ field, base, text, write }) => ({ field, base, text, write }))).toEqual([
      { field: "summary", base: "The billing work.", text: "The billing work.\nAdded in the editor.", write: null },
    ]);
    db.close();
  },
  { timeout: 30_000 },
);

test(
  "a one-line change of a text with a byte order mark, CRLF, a tab, and trailing spaces gives a write that leaves each other line byte for byte the same",
  async () => {
    const world = await editorHome();
    await using screen = await boardOf(world, world.editors.change);
    await choose(screen, "Billing");
    await edit(screen, 'Edit the Project "Billing"', "j\r");
    await screen.waitFor((l) => shows(l, 'Pending: body on the Project "Billing". Telemetry sends it.'));
    const db = openUserDatabase(world.home);
    expect(projectWrites(db, 1)).toEqual([{ field: "body", kind: "set", base: crlf, value: "\uFEFFline one  \r\nline 2\r\n\tline three  ", outcome: null }]);
    db.close();
  },
  { timeout: 30_000 },
);
