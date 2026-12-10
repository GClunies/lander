import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openUserDatabase } from "../../src/core/database.ts";

const lander = join(import.meta.dir, "..", "..", "dist", "lander");
const usage =
  'Usage: lander mission start <issue>\n       lander mission start --repo <repo> "<text>"\n       lander mission start --project <project>\n       lander mission plan <issue or project>\n';

async function run(...args: string[]) {
  return runIn(await mkdtemp(join(tmpdir(), "lander-home-")), "", ...args);
}

function runIn(home: string, input: string, ...args: string[]) {
  const result = Bun.spawnSync([lander, "mission", ...args], { env: { ...process.env, HOME: home }, stdin: new Blob([input]) });
  return { exitCode: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
}

test.each([
  [],
  ["start"],
  ["stop", "#14"],
  ["start", "#14", "#15"],
  ["start", "--repo", "data"],
  ["start", "--repo", "data", " "],
  ["start", "--project"],
  ["start", "--project", "Billing", "data"],
  ["plan"],
  ["plan", "#14", "#15"],
])(
  "lander mission %p gives the usage and exits with 1",
  async (...args) => {
    expect(await run(...args)).toEqual({ exitCode: 1, stdout: "", stderr: usage });
  },
);

test("lander mission start fails with the reason for an Issue or a Project that is not in the database", async () => {
  expect(await run("start", "#99")).toEqual({ exitCode: 1, stdout: "", stderr: "No Issue has the key or the URL #99.\n" });
  expect(await run("start", "--project", "Billing")).toEqual({ exitCode: 1, stdout: "", stderr: "No Project has the title or the URL Billing.\n" });
});

test("lander mission start --project asks for a yes that states the count of Issues, and a no starts nothing", async () => {
  const home = await mkdtemp(join(tmpdir(), "lander-home-"));
  const repo = join(home, "repos", "data");
  await Bun.write(join(repo, ".lander.toml"), "rungs = []\n");
  await Bun.write(join(home, ".config", "lander", "config.toml"), `[[repos]]\npath = "${repo}"\n`);
  const db = openUserDatabase(home);
  db.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO project (id, tracker, source_id, title, url) VALUES (1, 'github', 'p1', 'Billing', 'https://github.com/orgs/acme/projects/1');
    INSERT INTO issue (id, repo_id, project_id, tracker, source_id, key, title, body, url, state) VALUES
      (21, 1, 1, 'github', 'i21', '#21', 'Invoice table', '', 'u21', 'open'),
      (22, 1, 1, 'github', 'i22', '#22', 'Invoice export', '', 'u22', 'open');
  `);
  expect(runIn(home, "n\n", "start", "--project", "Billing")).toEqual({
    exitCode: 1,
    stdout: "Start one mission for 2 Issues of Billing in data? [y/N] ",
    stderr: "The mission did not start.\n",
  });
  expect(db.query("SELECT count(*) AS n FROM mission").get()).toEqual({ n: 0 });
  db.close();
});

test("lander mission plan fails with the reason for an Issue or a Project that is not in the database", async () => {
  expect(await run("plan", "#99")).toEqual({ exitCode: 1, stdout: "", stderr: "No Issue has the key or the URL #99, and no Project has the URL or the title #99.\n" });
});
