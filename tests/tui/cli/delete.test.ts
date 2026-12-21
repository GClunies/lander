import type { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { userConfigFile } from "../../../src/core/config/load.ts";
import { openUserDatabase } from "../../../src/core/database.ts";
import { scratchFolder } from "../../scratch.ts";
import { quietTelemetry } from "../screen.ts";
import { done, type Settle, settleWhile } from "./settle.ts";

const lander = join(import.meta.dir, "..", "..", "..", "dist", "lander");

/**
 * A home folder whose Repo `data` has the GitHub repository acme/data and the Linear team PD. #12 is blocked by #11, blocks #14, is a
 * sub-issue of #10, and has the sub-issue #13. #15 has no link. The GitHub Project Billing has #14 and #13, the GitHub Project Archive
 * has only the closed #16, so it has no member, and the Linear Project PDM has PD-655. A process that polls nothing answers on the socket
 * of telemetry, as telemetry of this build, or as telemetry of an older build that gives no identity, so no command can stop it. The test
 * settles each write as telemetry does.
 */
async function world(telemetry: "this build" | "older build" = "this build") {
  const home = scratchFolder("lander-home-");
  const repo = join(home, "repos", "data");
  await Bun.write(join(repo, ".lander.toml"), "rungs = []\n");
  await Bun.write(userConfigFile(home), `[[repos]]\npath = "${repo}"\ngithub = ["acme/data"]\nlinear = ["PD"]\n`);
  const db = openUserDatabase(home);
  db.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO project (id, tracker, source_id, title, url) VALUES
      (1, 'github', 'p1', 'Billing', 'https://github.com/orgs/acme/projects/1'),
      (2, 'github', 'p2', 'Roadmap', 'https://github.com/orgs/acme/projects/2'),
      (3, 'linear', 'lp1', 'PDM', 'https://linear.app/acme/project/pdm'),
      (5, 'github', 'p5', 'Archive', 'https://github.com/orgs/acme/projects/5');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES
      (1, 1, 'github', 'acme/data', 'i10', '#10', 'Epic', '', 'https://github.com/acme/data/issues/10', 'open'),
      (2, 1, 'github', 'acme/data', 'i11', '#11', 'Model', '', 'https://github.com/acme/data/issues/11', 'open'),
      (3, 1, 'github', 'acme/data', 'i12', '#12', 'Schema', '', 'https://github.com/acme/data/issues/12', 'open'),
      (4, 1, 'github', 'acme/data', 'i13', '#13', 'Import', '', 'https://github.com/acme/data/issues/13', 'open'),
      (5, 1, 'github', 'acme/data', 'i14', '#14', 'Export', '', 'https://github.com/acme/data/issues/14', 'open'),
      (6, 1, 'github', 'acme/data', 'i15', '#15', 'Lone', '', 'https://github.com/acme/data/issues/15', 'open'),
      (7, 1, 'linear', 'PD', 'l655', 'PD-655', 'Parcels', '', 'https://linear.app/acme/issue/PD-655', 'open'),
      (8, 1, 'github', 'acme/data', 'i16', '#16', 'Old', '', 'https://github.com/acme/data/issues/16', 'closed');
    UPDATE issue SET parent_id = 1 WHERE id = 3;
    UPDATE issue SET parent_id = 3 WHERE id = 4;
    INSERT INTO blocked_by (issue_id, blocker_id) VALUES (3, 2), (5, 3);
    INSERT INTO issue_project (issue_id, project_id, position) VALUES (5, 1, 0), (4, 1, 0), (2, 2, 0), (7, 3, 0), (8, 5, 0);
    INSERT INTO option (tracker, source, kind, parent, source_id, name) VALUES
      ('github', 'acme/data', 'project', NULL, 'p1', 'Billing'), ('github', 'acme/data', 'project', NULL, 'p2', 'Roadmap'),
      ('linear', 'PD', 'project', NULL, 'lp1', 'PDM'), ('linear', 'PD', 'project', NULL, 'lp2', 'Other');
  `);
  const quiet = telemetry === "this build" ? await quietTelemetry(home, lander) : await olderTelemetry(home);
  return {
    home,
    db,
    async [Symbol.asyncDispose]() {
      quiet.kill();
      await quiet.exited;
      db.close();
    },
  };
}

/** A process that answers on the socket of telemetry with no identity line, as telemetry of an older build does. */
async function olderTelemetry(home: string) {
  const socket = join(home, ".local", "share", "lander", "telemetry.sock");
  await mkdir(dirname(socket), { recursive: true });
  const older = Bun.spawn([process.execPath, "-e", `Bun.listen({ unix: ${JSON.stringify(socket)}, socket: { data() {} } }); console.log("listens");`], { stdout: "pipe" });
  await older.stdout.getReader().read();
  return older;
}

type World = Awaited<ReturnType<typeof world>>;

/** Runs `lander` with the arguments off a terminal, and settles each pending write with `settle` while it runs, as telemetry does. */
async function run(world: World, args: string[], settle: Settle = done) {
  const command = Bun.spawn([lander, ...args], { env: { ...process.env, HOME: world.home }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const telemetry = settleWhile(world.db, command, settle);
  const [exitCode, stdout, stderr] = await Promise.all([command.exited, command.stdout.text(), command.stderr.text()]);
  await telemetry;
  return { exitCode, stdout, stderr };
}

/**
 * Runs `lander` with the arguments on a terminal, answers its question with `answer`, settles each pending write as telemetry does, and
 * gives what the terminal shows once it shows the line `last`.
 */
async function onTerminal(world: World, args: string[], answer: string, last: string) {
  let shown = "";
  const decoder = new TextDecoder();
  await using terminal = new Bun.Terminal({ cols: 200, rows: 50, data: (_, data) => (shown += decoder.decode(data, { stream: true })) });
  const command = Bun.spawn([lander, ...args], { terminal, env: { ...process.env, HOME: world.home } });
  const telemetry = settleWhile(world.db, command, done);
  // Bun colors the text of stderr on a terminal, and the terminal ends each line with \r\n.
  const text = () => Bun.stripANSI(shown).replaceAll("\r\n", "\n");
  const until = async (part: string) => {
    const end = Date.now() + 4_000;
    while (!text().includes(part)) {
      if (Date.now() > end) throw new Error(`The terminal did not show ${part}:\n${text()}`);
      await Bun.sleep(25);
    }
  };
  await until("[y/N] ");
  terminal.write(answer);
  await until(`${last}\n`);
  const exitCode = await command.exited;
  await telemetry;
  return { exitCode, shown: text() };
}

/** The writes, oldest first, with their target and their JSON parsed. */
function writes(db: Database) {
  return db
    .query<{ field: string; kind: string; issue_id: number | null; project_id: number | null; base: string | null; value: string }, []>("SELECT field, kind, issue_id, project_id, base, value FROM write ORDER BY id")
    .all()
    .map(({ base, value, ...row }) => ({ ...row, base: base === null ? null : JSON.parse(base), value: JSON.parse(value) }));
}

const effect12 = "GitHub deletes #12 for good, and only an admin of acme/data can delete it.";
const links12 = ["  Blocked by #11 Model", "  Blocks #14 Export", "  Parent #10 Epic", "  Sub-issues #13 Import"];
const rewire12 = ["Lander re-wires the links first:", "  #14 gets the blocker #11", "  #13 moves to the parent #10"];
const effect15 = "GitHub deletes #15 for good, and only an admin of acme/data can delete it.";
const effectOf = (title: string) => `GitHub deletes the Project "${title}", and its Issues stay, with no item in it. Lander cannot count its Issues in Repos that Lander does not track.`;
const billing = effectOf("Billing");
const billingIssues = "  Issues #13 Import, #14 Export";
const pdm = `Linear moves the Project "PDM" to the trash, and archives each of its Issues. Lander cannot count its Issues in Repos that Lander does not track.`;
const keepLinks = "Lander changes no other Issue, so you clean up the links.";

test.each<[string, string[], string[]]>([
  ["an Issue with links", ["issue", "delete", "#12", "--yes"], [effect12, ...links12, "#12 Schema has links, so give --rewire to re-wire them first, or --keep-links to delete only and clean them up yourself."]],
  [
    "a Project with Issues",
    ["project", "delete", "Billing", "--yes"],
    [billing, billingIssues, 'The Project "Billing" has Issues, so give --move-to one of "Roadmap", none to move them first, or --keep-issues to delete only and move them yourself.'],
  ],
  ["two choice flags of an Issue", ["issue", "delete", "#12", "--rewire", "--keep-links", "--yes"], ["Give --rewire or --keep-links, not both."]],
  ["two choice flags of a Project", ["project", "delete", "Billing", "--keep-issues", "--move-to", "none", "--yes"], ["Give --keep-issues or --move-to, not both."]],
  ["a --move-to that names no Project to move to", ["project", "delete", "Billing", "--move-to", "Billing", "--yes"], ['The Issues of the Project "Billing" cannot move to a Project "Billing". Give --move-to one of "Roadmap", none.']],
  ["an Issue that is not in the database", ["issue", "delete", "#99", "--yes"], ["No Issue has the key or the URL #99."]],
  ["a Project that is not in the database", ["project", "delete", "Nope", "--yes"], ["No Project has the title or the URL Nope."]],
  ["no --yes off a terminal", ["issue", "delete", "#15"], [effect15, "Off a terminal Lander cannot ask, so give --yes to delete #15 Lone."]],
  [
    "no --yes off a terminal, after the choice",
    ["issue", "delete", "#12", "--keep-links"],
    [effect12, ...links12, keepLinks, "Off a terminal Lander cannot ask, so give --yes to delete #12 Schema."],
  ],
  ["a --move-to of a Project with no member that names no Project to move to", ["project", "delete", "Archive", "--move-to", "Roadmap", "--yes"], ['The Issues of the Project "Archive" cannot move to a Project "Roadmap". Give --move-to one of none.']],
])("lander %s: the delete refuses with the reason, exits with 1, and adds no write", async (_, args, reason) => {
  await using home = await world();
  expect(await run(home, args)).toEqual({ exitCode: 1, stdout: "", stderr: `${reason.join("\n")}\n` });
  expect(writes(home.db)).toEqual([]);
});

test("lander project delete refuses a title that two Projects have, with the URL of each", async () => {
  await using home = await world();
  home.db.exec("INSERT INTO project (id, tracker, source_id, title, url) VALUES (4, 'github', 'p4', 'Billing', 'https://github.com/orgs/acme/projects/4'); INSERT INTO issue_project (issue_id, project_id, position) VALUES (6, 4, 0);");
  expect(await run(home, ["project", "delete", "Billing", "--yes"])).toEqual({
    exitCode: 1,
    stdout: "",
    stderr: "2 Projects have the title Billing. Give the URL of one: https://github.com/orgs/acme/projects/1, https://github.com/orgs/acme/projects/4.\n",
  });
  expect(writes(home.db)).toEqual([]);
});

test("lander project delete refuses a --move-to name that two Projects to move to have, with the ID of each, and takes the ID of one", async () => {
  await using home = await world();
  home.db.exec("INSERT INTO option (tracker, source, kind, parent, source_id, name) VALUES ('github', 'acme/data', 'project', NULL, 'p6', 'Roadmap')");
  expect(await run(home, ["project", "delete", "Billing", "--move-to", "Roadmap", "--yes"])).toEqual({
    exitCode: 1,
    stdout: "",
    stderr: '2 Projects where the Issues of the Project "Billing" can move have the name "Roadmap". Give --move-to the ID of one: p2, p6.\n',
  });
  expect(writes(home.db)).toEqual([]);
  const { exitCode } = await run(home, ["project", "delete", "Billing", "--move-to", "p6", "--yes"]);
  expect(exitCode).toBe(0);
  expect(writes(home.db).filter(({ kind }) => kind === "add")).toEqual([
    { field: "projects", kind: "add", issue_id: 4, project_id: null, base: [{ id: "p1", name: "Billing" }], value: { id: "p6", name: "Roadmap" } },
    { field: "projects", kind: "add", issue_id: 5, project_id: null, base: [{ id: "p1", name: "Billing" }], value: { id: "p6", name: "Roadmap" } },
  ]);
});

test("lander issue delete adds no write while telemetry of another build runs, says how to restart it, and exits with 1", async () => {
  await using home = await world("older build");
  expect(await run(home, ["issue", "delete", "#15", "--yes"])).toEqual({
    exitCode: 1,
    stdout: `${effect15}\n`,
    stderr: "Telemetry of another build runs, and not telemetry of this build. Stop it with lander telemetry stop. So Lander deleted nothing.\n",
  });
  expect(writes(home.db)).toEqual([]);
});

test("lander issue delete --rewire --yes prints the links and the re-wire writes, gives #14 the blocker #11 and moves #13 to the parent #10, then deletes #12, and prints each outcome", async () => {
  await using home = await world();
  expect(await run(home, ["issue", "delete", "#12", "--rewire", "--yes"])).toEqual({
    exitCode: 0,
    stdout: [effect12, ...links12, ...rewire12, "#14 add blocker #11: done", "#13 parent #10: done", "#12 delete: done", ""].join("\n"),
    stderr: "",
  });
  const [blocker, parent, removal] = writes(home.db);
  expect([blocker, parent]).toEqual([
    { field: "blockers", kind: "add", issue_id: 5, project_id: null, base: [{ id: "i12", key: "#12" }], value: { id: "i11", key: "#11" } },
    { field: "parent", kind: "set", issue_id: 4, project_id: null, base: { id: "i12", key: "#12" }, value: { id: "i10", key: "#10" } },
  ]);
  // #13 moves to #10, so the delete no longer drops the link of its sub-issue.
  expect(removal).toMatchObject({
    field: "issue",
    kind: "delete",
    issue_id: 3,
    base: { blockers: [{ id: "i11", key: "#11" }], blocking: [{ id: "i14", key: "#14" }], parent: { id: "i10", key: "#10" }, children: [] },
    value: { rewire: [1, 2] },
  });
});

test.each<[string, string[], string[]]>([
  ["--keep-links deletes #12 with no other write", ["issue", "delete", "#12", "--keep-links", "--yes"], [effect12, ...links12, keepLinks, "#12 delete: done"]],
  ["an Issue with no link needs no choice flag", ["issue", "delete", "#15", "--yes"], [effect15, "#15 delete: done"]],
  [
    "--move-to adds each member of a GitHub Project to the Project and removes it from the deleted one",
    ["project", "delete", "Billing", "--move-to", "Roadmap", "--yes"],
    [
      billing,
      billingIssues,
      "Lander re-wires the links first:",
      '  #13 moves to the Project "Roadmap"',
      '  #13 moves out of the Project "Billing"',
      '  #14 moves to the Project "Roadmap"',
      '  #14 moves out of the Project "Billing"',
      '#13 add Project "Roadmap": done',
      '#13 remove Project "Billing": done',
      '#14 add Project "Roadmap": done',
      '#14 remove Project "Billing": done',
      'delete the Project "Billing": done',
    ],
  ],
  [
    "--move-to none removes each member from a GitHub Project",
    ["project", "delete", "Billing", "--move-to", "none", "--yes"],
    [billing, billingIssues, "Lander re-wires the links first:", '  #13 moves out of the Project "Billing"', '  #14 moves out of the Project "Billing"', '#13 remove Project "Billing": done', '#14 remove Project "Billing": done', 'delete the Project "Billing": done'],
  ],
  [
    "--keep-issues deletes the Project with no other write",
    ["project", "delete", "https://github.com/orgs/acme/projects/1", "--keep-issues", "--yes"],
    [billing, billingIssues, keepLinks, 'delete the Project "Billing": done'],
  ],
  [
    "--move-to sets the Project of each member of a Linear Project",
    ["project", "delete", "PDM", "--move-to", "Other", "--yes"],
    [pdm, "  Issues PD-655 Parcels", "Lander re-wires the links first:", '  PD-655 moves to the Project "Other"', 'PD-655 Project "Other": done', 'delete the Project "PDM": done'],
  ],
  [
    "--move-to none moves each member out of a Linear Project",
    ["project", "delete", "PDM", "--move-to", "none", "--yes"],
    [pdm, "  Issues PD-655 Parcels", "Lander re-wires the links first:", "  PD-655 moves out of the Project", "PD-655 Project none: done", 'delete the Project "PDM": done'],
  ],
  ["--move-to none of a Project with no member deletes it", ["project", "delete", "Archive", "--move-to", "none", "--yes"], [effectOf("Archive"), 'delete the Project "Archive": done']],
])("lander %s, prints what it does first, and exits with 0 when each write is done", async (_, args, stdout) => {
  await using home = await world();
  expect(await run(home, args)).toEqual({ exitCode: 0, stdout: [...stdout, ""].join("\n"), stderr: "" });
});

test("lander issue delete prints a failed delete with the reason of the Tracker and a skipped one with its reason, and exits with 1", async () => {
  await using home = await world();
  const refused: Settle = (_, write) => (write.kind === "delete" ? { outcome: "failed", reason: "GitHub refused: Must have admin rights to Repository." } : { outcome: "done" });
  expect(await run(home, ["issue", "delete", "#15", "--yes"], refused)).toEqual({ exitCode: 1, stdout: `${effect15}\n#15 delete: failed: GitHub refused: Must have admin rights to Repository.\n`, stderr: "" });
  const changed: Settle = (_, write) => (write.kind === "delete" ? { outcome: "skipped", reason: "#5 blocks #12 now in GitHub, after Lander showed its links, so Lander kept #12." } : { outcome: "done" });
  expect(await run(home, ["issue", "delete", "#12", "--rewire", "--yes"], changed)).toEqual({
    exitCode: 1,
    stdout: [effect12, ...links12, ...rewire12, "#14 add blocker #11: done", "#13 parent #10: done", "#12 delete: skipped: #5 blocks #12 now in GitHub, after Lander showed its links, so Lander kept #12.", ""].join("\n"),
    stderr: "",
  });
});

test("lander issue delete on a terminal shows the links and the re-wire writes, and deletes after a yes", async () => {
  await using home = await world();
  const { exitCode, shown } = await onTerminal(home, ["issue", "delete", "#12", "--rewire"], "y\r", "#12 delete: done");
  expect(exitCode).toBe(0);
  expect(shown).toBe(
    [effect12, ...links12, ...rewire12, "Delete #12 Schema? [y/N] y", "#14 add blocker #11: done", "#13 parent #10: done", "#12 delete: done", ""].join("\n"),
  );
});

test("lander project delete on a terminal deletes nothing after a no, and exits with 1", async () => {
  await using home = await world();
  const { exitCode, shown } = await onTerminal(home, ["project", "delete", "Billing", "--move-to", "Roadmap"], "n\r", "Lander deleted nothing.");
  expect(exitCode).toBe(1);
  expect(shown).toBe(
    [
      billing,
      billingIssues,
      "Lander re-wires the links first:",
      '  #13 moves to the Project "Roadmap"',
      '  #13 moves out of the Project "Billing"',
      '  #14 moves to the Project "Roadmap"',
      '  #14 moves out of the Project "Billing"',
      'Delete the Project "Billing"? [y/N] n',
      "Lander deleted nothing.",
      "",
    ].join("\n"),
  );
  expect(writes(home.db)).toEqual([]);
});
