import type { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { join } from "node:path";
import { userConfigFile } from "../../../src/core/config/load.ts";
import { openUserDatabase } from "../../../src/core/database.ts";
import { scratchFolder } from "../../scratch.ts";
import { quietTelemetry } from "../screen.ts";
import { done, type Settle, settleWhile } from "./settle.ts";

const lander = join(import.meta.dir, "..", "..", "..", "dist", "lander");

/**
 * A home folder whose Repo `data` has the GitHub repository acme/data and the Linear team PD. The GitHub Project Billing has #14, and the
 * Linear Project PDM has PD-655, each with a summary and a body that telemetry read. A process that polls nothing answers on the socket of
 * telemetry, so `lander project` starts no telemetry, and the test settles each write as telemetry does.
 */
async function world() {
  const home = scratchFolder("lander-home-");
  const repo = join(home, "repos", "data");
  await Bun.write(join(repo, ".lander.toml"), "rungs = []\n");
  await Bun.write(userConfigFile(home), `[[repos]]\npath = "${repo}"\ngithub = ["acme/data"]\nlinear = ["PD"]\n`);
  const db = openUserDatabase(home);
  db.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO project (id, tracker, source_id, title, url, summary, body) VALUES
      (1, 'github', 'p1', 'Billing', 'https://github.com/orgs/acme/projects/1', 'Each bill.', 'Old body'),
      (3, 'linear', 'lp1', 'PDM', 'https://linear.app/acme/project/pdm', 'Parcel data.', 'The parcels.');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES
      (1, 1, 'github', 'acme/data', 'i14', '#14', 'Export', '', 'https://github.com/acme/data/issues/14', 'open'),
      (2, 1, 'linear', 'PD', 'l655', 'PD-655', 'Model', '', 'https://linear.app/acme/issue/PD-655', 'open');
    INSERT INTO issue_project (issue_id, project_id, position) VALUES (1, 1, 0), (2, 3, 0);
  `);
  const quiet = await quietTelemetry(home, lander);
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

type World = Awaited<ReturnType<typeof world>>;

/** Runs `lander project` with the arguments and stdin, and settles each pending write with `settle` while it runs, as telemetry does. */
async function project(world: World, args: string[], { input = "", settle = done }: { input?: string; settle?: Settle } = {}) {
  const run = Bun.spawn([lander, "project", ...args], { env: { ...process.env, HOME: world.home }, stdin: new Blob([input]), stdout: "pipe", stderr: "pipe" });
  const telemetry = settleWhile(world.db, run, settle);
  const [exitCode, stdout, stderr] = await Promise.all([run.exited, run.stdout.text(), run.stderr.text()]);
  await telemetry;
  return { exitCode, stdout, stderr };
}

/** The writes, oldest first, with their JSON parsed. */
function writes(db: Database) {
  return db
    .query<{ field: string; project_id: number | null; base: string | null; value: string }, []>("SELECT field, project_id, base, value FROM write ORDER BY id")
    .all()
    .map(({ base, value, ...row }) => ({ ...row, base: base === null ? null : JSON.parse(base), value: JSON.parse(value) }));
}

// `lander --help` makes no data folder, so it needs no home folder of its own. The usage of `lander project` is the last part of it.
const help = await Bun.spawn([lander, "--help"]).stdout.text();
const usage = `Usage: ${help.slice(help.indexOf("lander project "))}`;

test.each<string[]>([
  [],
  ["remove", "Billing"],
  ["edit"],
  ["edit", "Billing"],
  ["edit", "--summary", "x"],
  ["edit", "Billing", "--summary"],
  ["edit", "Billing", "--colour", "red"],
  ["edit", "Billing", "--summary", "a", "--summary", "b"],
])("lander project %p gives the usage of lander project, exits with 1, and adds no write", async (...args) => {
  await using home = await world();
  expect(await project(home, args)).toEqual({ exitCode: 1, stdout: "", stderr: usage });
  expect(writes(home.db)).toEqual([]);
});

test("lander project edit --summary adds one write to the GitHub Project of the title, with its stored summary as the base, and prints its outcome", async () => {
  await using home = await world();
  expect(await project(home, ["edit", "Billing", "--summary", "Each bill of each month."])).toEqual({ exitCode: 0, stdout: 'summary on the Project "Billing": done\n', stderr: "" });
  expect(writes(home.db)).toEqual([{ field: "summary", project_id: 1, base: "Each bill.", value: "Each bill of each month." }]);
});

test("lander project edit --body-file sets the body byte for byte from the file, for the Project of the URL", async () => {
  await using home = await world();
  const bodyFile = join(home.home, "body.md");
  await Bun.write(bodyFile, "Line one\n\nLine two\n");
  expect(await project(home, ["edit", "https://github.com/orgs/acme/projects/1", "--body-file", bodyFile])).toEqual({ exitCode: 0, stdout: 'body on the Project "Billing": done\n', stderr: "" });
  expect(writes(home.db)).toEqual([{ field: "body", project_id: 1, base: "Old body", value: "Line one\n\nLine two\n" }]);
});

test("lander project edit with both flags adds one write for each, in the order of the flags, with the body from stdin", async () => {
  await using home = await world();
  expect(await project(home, ["edit", "PDM", "--body-file", "-", "--summary", "The parcels of each county."], { input: "Line one\n\nLine two\n" })).toEqual({
    exitCode: 0,
    stdout: 'body on the Project "PDM": done\nsummary on the Project "PDM": done\n',
    stderr: "",
  });
  expect(writes(home.db)).toEqual([
    { field: "body", project_id: 3, base: "The parcels.", value: "Line one\n\nLine two\n" },
    { field: "summary", project_id: 3, base: "Parcel data.", value: "The parcels of each county." },
  ]);
});

test("lander project edit adds no write when one change is refused, and exits with 1 and the reason", async () => {
  await using home = await world();
  expect(await project(home, ["edit", "Billing", "--summary", "Each bill of each month.", "--body-file", "-"], { input: "Old body" })).toEqual({
    exitCode: 1,
    stdout: "",
    stderr: 'The Project "Billing" has this body already.\n',
  });
  expect(writes(home.db)).toEqual([]);
});

test.each<[string, string[], string, string]>([
  ["an empty GitHub summary", ["edit", "Billing", "--summary", ""], "", "GitHub cannot clear the summary of a Project, so give it a text."],
  ["an empty GitHub body", ["edit", "Billing", "--body-file", "-"], "", "GitHub cannot clear the body of a Project, so give it a text."],
  ["an empty Linear body", ["edit", "PDM", "--body-file", "-"], "", "Linear cannot clear the body of a Project, so give it a text."],
  ["a Project that is not in the database", ["edit", "Nope", "--summary", "x"], "", "No Project has the title or the URL Nope."],
])("lander project edit with %s refuses with the reason, exits with 1, and adds no write", async (_, args, input, reason) => {
  await using home = await world();
  expect(await project(home, args, { input })).toEqual({ exitCode: 1, stdout: "", stderr: `${reason}\n` });
  expect(writes(home.db)).toEqual([]);
});

test("lander project edit with an empty Linear summary adds the write that clears it", async () => {
  await using home = await world();
  expect(await project(home, ["edit", "PDM", "--summary", ""])).toEqual({ exitCode: 0, stdout: 'summary on the Project "PDM": done\n', stderr: "" });
  expect(writes(home.db)).toEqual([{ field: "summary", project_id: 3, base: "Parcel data.", value: "" }]);
});

test("lander project edit prints a failed write with the reason of Linear, and exits with 1", async () => {
  await using home = await world();
  const reason = "Linear refused the write: Argument Validation Error - description must be shorter than or equal to 255 characters.";
  const summary = "a".repeat(256);
  expect(await project(home, ["edit", "PDM", "--summary", summary], { settle: () => ({ outcome: "failed", reason }) })).toEqual({
    exitCode: 1,
    stdout: `summary on the Project "PDM": failed: ${reason}\n`,
    stderr: "",
  });
  expect(writes(home.db)).toEqual([{ field: "summary", project_id: 3, base: "Parcel data.", value: summary }]);
});
