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
 * A home folder whose Repo `data` has the GitHub repository acme/data and the Linear team PD, with their Issues, Projects, and the values
 * to pick that telemetry read, with the Fibonacci estimate scale of PD. A process that polls nothing answers on the socket of telemetry, so `lander issue` starts no telemetry,
 * and the test settles each write as telemetry does.
 */
async function world() {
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
      (3, 'linear', 'lp1', 'PDM', 'https://linear.app/acme/project/pdm');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state, status, status_position, phase, labels, assignees) VALUES
      (1, 1, 'github', 'acme/data', 'i14', '#14', 'Export', 'Old body', 'https://github.com/acme/data/issues/14', 'open', '{"id":"IS_kgAD","name":"Todo"}', 2, 'planned', '["bug"]', '[{"id":"u1","name":"mona"}]'),
      (2, 1, 'github', 'acme/data', 'i12', '#12', 'Schema', '', 'https://github.com/acme/data/issues/12', 'open', NULL, NULL, 'backlog', '[]', '[]'),
      (3, 1, 'github', 'acme/data', 'i13', '#13', 'Import', '', 'https://github.com/acme/data/issues/13', 'open', NULL, NULL, 'backlog', '[]', '[]');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state, status, status_position, phase, priority) VALUES
      (4, 1, 'linear', 'PD', 'l655', 'PD-655', 'Model', '', 'https://linear.app/acme/issue/PD-655', 'open', '{"id":"ws1","name":"Backlog"}', 0, 'backlog', 0),
      (5, 1, 'linear', 'PD', 'l600', 'PD-600', 'Parcels', '', 'https://linear.app/acme/issue/PD-600', 'open', '{"id":"ws1","name":"Backlog"}', 0, 'backlog', 0);
    INSERT INTO issue_project (issue_id, project_id, position, status_option) VALUES
      (1, 1, 0, '{"id":"s1","name":"Todo"}'), (3, 1, 0, NULL), (3, 2, 1, NULL), (4, 3, 0, NULL);
    INSERT INTO blocked_by (issue_id, blocker_id) VALUES (1, 2);
    INSERT INTO option (tracker, source, kind, parent, source_id, name) VALUES
      ('github', 'acme/data', 'label', NULL, 'l1', 'bug'), ('github', 'acme/data', 'label', NULL, 'l2', 'docs'),
      ('github', 'acme/data', 'person', NULL, 'u1', 'mona'), ('github', 'acme/data', 'person', NULL, 'u2', 'hubot'),
      ('github', 'acme/data', 'milestone', NULL, 'm1', 'v1'),
      ('github', 'acme/data', 'project', NULL, 'p1', 'Billing'), ('github', 'acme/data', 'project', NULL, 'p2', 'Roadmap'),
      ('github', 'acme/data', 'status', NULL, 'IS_kgAA', 'Draft'), ('github', 'acme/data', 'status', NULL, 'IS_kgAC', 'Backlog'),
      ('github', 'acme/data', 'status', NULL, 'IS_kgAD', 'Todo'), ('github', 'acme/data', 'status', NULL, 'IS_kgAE', 'In progress'),
      ('github', 'acme/data', 'status', NULL, 'IS_kgAI', 'In review'), ('github', 'acme/data', 'status', NULL, 'IS_kgAF', 'Done'),
      ('github', 'acme/data', 'status', NULL, 'IS_kgAG', 'Not planned'),
      ('github', 'acme/data', 'status', 'p1', 's1', 'Todo'), ('github', 'acme/data', 'status', 'p1', 's2', 'Done'),
      ('linear', 'PD', 'label', NULL, 'll1', 'bug'), ('linear', 'PD', 'person', NULL, 'lu1', 'ana'),
      ('linear', 'PD', 'milestone', 'lp1', 'lm1', 'M1'),
      ('linear', 'PD', 'project', NULL, 'lp1', 'PDM'), ('linear', 'PD', 'project', NULL, 'lp2', 'Other'),
      ('linear', 'PD', 'status', NULL, 'ws1', 'Backlog'), ('linear', 'PD', 'status', NULL, 'ws2', 'In Progress'),
      ('linear', 'PD', 'team', NULL, 't-pd', 'Product'), ('linear', 'INTD', 'team', NULL, 't-intd', 'Internal Data'),
      ('linear', 'PD', 'estimate', NULL, '1', '1'), ('linear', 'PD', 'estimate', NULL, '2', '2'), ('linear', 'PD', 'estimate', NULL, '3', '3'),
      ('linear', 'PD', 'estimate', NULL, '5', '5'), ('linear', 'PD', 'estimate', NULL, '8', '8');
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

/** Runs `lander issue` with the arguments and stdin, and settles each pending write with `settle` while it runs, as telemetry does. */
async function issue(world: World, args: string[], { input = "", settle = done }: { input?: string; settle?: Settle } = {}) {
  const run = Bun.spawn([lander, "issue", ...args], { env: { ...process.env, HOME: world.home }, stdin: new Blob([input]), stdout: "pipe", stderr: "pipe" });
  const telemetry = settleWhile(world.db, run, settle);
  const [exitCode, stdout, stderr] = await Promise.all([run.exited, run.stdout.text(), run.stderr.text()]);
  await telemetry;
  return { exitCode, stdout, stderr };
}

/** Gives PD-655 an agent that runs, and PD-600 an agent that ended with an open change PR. */
function withAgents(db: Database): void {
  db.exec(`
    INSERT INTO agent (id, repo_id, harness) VALUES (1, 1, 'fake'), (2, 1, 'fake');
    INSERT INTO work (id, agent_id, issue_id) VALUES (1, 1, 4), (2, 2, 5);
    INSERT INTO agent_end (agent_id, ended_at, reason, report) VALUES (2, 5, 'done', 'Done');
    INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state) VALUES (1, 'acme/data', 12, 'change', 2, 1, 'h1', 1, 'open');
  `);
}

/** The writes, oldest first, with their JSON parsed. */
function writes(db: Database) {
  return db
    .query<{ field: string; kind: string; base: string | null; value: string }, []>("SELECT field, kind, base, value FROM write ORDER BY id")
    .all()
    .map(({ base, value, ...row }) => ({ ...row, base: base === null ? null : JSON.parse(base), value: JSON.parse(value) }));
}

// `lander --help` makes no data folder, so it needs no home folder of its own.
const usage = (await Bun.spawn([lander, "--help"]).stdout.text()).split("       lander review <PR>\n       ")[1]?.split("       lander project ")[0];

test.each<string[]>([
  [],
  ["edit"],
  ["edit", "#14"],
  ["edit", "--title", "Export"],
  ["edit", "#14", "--title"],
  ["edit", "#14", "--colour", "red"],
  ["edit", "#14", "--title", "A", "--title", "B"],
  ["edit", "#14", "--repo", "data"],
  ["new", "--title", "Export"],
  ["new", "--repo", "data"],
  ["new", "--repo", "data", "--title", "Export", "--status-project", "Billing"],
  ["remove", "#14"],
  ["delete"],
  ["delete", "--rewire"],
  ["delete", "#14", "--move-to", "none"],
  ["delete", "#14", "--yes", "--yes"],
])("lander issue %p gives the usage of lander issue, exits with 1, and adds no write", async (...args) => {
  await using home = await world();
  expect(await issue(home, args)).toEqual({ exitCode: 1, stdout: "", stderr: `Usage: ${usage}` });
  expect(writes(home.db)).toEqual([]);
});

test("lander issue edit adds one write for each flag of a GitHub Issue, with its stored value as the base, and prints each outcome", async () => {
  await using home = await world();
  const bodyFile = join(home.home, "body.md");
  await Bun.write(bodyFile, "New body\n");
  const flags = ["--title", "Export v2", "--body-file", bodyFile, "--state", "closed", "--status", "Done", "--status-project", "Billing", "--add-label", "docs", "--remove-label", "bug"];
  const more = ["--add-project", "Roadmap", "--remove-project", "Billing", "--add-blocker", "#13", "--remove-blocker", "#12", "--add-assignee", "hubot", "--remove-assignee", "mona", "--milestone", "v1"];
  expect(await issue(home, ["edit", "https://github.com/acme/data/issues/14", ...flags, ...more])).toEqual({
    exitCode: 0,
    stdout: [
      '#14 title "Export v2": done',
      "#14 body: done",
      "#14 state closed: done",
      '#14 status "Done" in Billing: done',
      '#14 add label "docs": done',
      '#14 remove label "bug": done',
      '#14 add Project "Roadmap": done',
      '#14 remove Project "Billing": done',
      "#14 add blocker #13: done",
      "#14 remove blocker #12: done",
      '#14 add assignee "hubot": done',
      '#14 remove assignee "mona": done',
      '#14 milestone "v1": done',
      "",
    ].join("\n"),
    stderr: "",
  });
  const billing = { id: "p1", name: "Billing" };
  const mona = { id: "u1", name: "mona" };
  expect(writes(home.db)).toEqual([
    { field: "title", kind: "set", base: "Export", value: "Export v2" },
    { field: "body", kind: "set", base: "Old body", value: "New body\n" },
    { field: "state", kind: "set", base: "open", value: "closed" },
    {
      field: "status",
      kind: "set",
      base: [{ project: null, option: { id: "IS_kgAD", name: "Todo" } }, { project: billing, option: { id: "s1", name: "Todo" } }],
      value: { project: billing, name: "Done" },
    },
    { field: "labels", kind: "add", base: ["bug"], value: { id: "l2", name: "docs" } },
    { field: "labels", kind: "remove", base: ["bug"], value: { id: "l1", name: "bug" } },
    { field: "projects", kind: "add", base: [billing], value: { id: "p2", name: "Roadmap" } },
    { field: "projects", kind: "remove", base: [billing], value: billing },
    { field: "blockers", kind: "add", base: [{ id: "i12", key: "#12" }], value: { id: "i13", key: "#13" } },
    { field: "blockers", kind: "remove", base: [{ id: "i12", key: "#12" }], value: { id: "i12", key: "#12" } },
    { field: "assignees", kind: "add", base: [mona], value: { id: "u2", name: "hubot" } },
    { field: "assignees", kind: "remove", base: [mona], value: mona },
    { field: "milestone", kind: "set", base: null, value: { id: "m1", name: "v1" } },
  ]);
});

test("lander issue edit --status sets the status of a GitHub Issue with no status, and with --status-project only its Status in that GitHub Project", async () => {
  await using home = await world();
  expect(await issue(home, ["edit", "#13", "--status", "Not planned"])).toEqual({ exitCode: 0, stdout: '#13 status "Not planned": done\n', stderr: "" });
  expect(await issue(home, ["edit", "#13", "--status", "Done", "--status-project", "Billing"])).toEqual({ exitCode: 0, stdout: '#13 status "Done" in Billing: done\n', stderr: "" });
  expect(writes(home.db).map(({ field, value }) => [field, value])).toEqual([
    ["status", { project: null, name: "Not planned" }],
    ["status", { project: { id: "p1", name: "Billing" }, name: "Done" }],
  ]);
});

test("lander issue edit adds one write for each flag of a Linear Issue, with the body from stdin", async () => {
  await using home = await world();
  const flags = ["--title", "Model v2", "--body-file", "-", "--status", "In Progress", "--add-label", "bug", "--project", "Other", "--add-blocker", "PD-600"];
  const more = ["--assignee", "ana", "--milestone", "M1", "--priority", "high", "--due", "2026-12-31"];
  expect(await issue(home, ["edit", "PD-655", ...flags, ...more], { input: "From stdin" })).toEqual({
    exitCode: 0,
    stdout: [
      'PD-655 title "Model v2": done',
      "PD-655 body: done",
      'PD-655 status "In Progress": done',
      'PD-655 add label "bug": done',
      'PD-655 Project "Other": done',
      "PD-655 add blocker PD-600: done",
      'PD-655 assignee "ana": done',
      'PD-655 milestone "M1": done',
      "PD-655 priority high: done",
      "PD-655 due date 2026-12-31: done",
      "",
    ].join("\n"),
    stderr: "",
  });
  expect(writes(home.db)).toEqual([
    { field: "title", kind: "set", base: "Model", value: "Model v2" },
    { field: "body", kind: "set", base: "", value: "From stdin" },
    { field: "status", kind: "set", base: [{ project: null, option: { id: "ws1", name: "Backlog" } }], value: { project: null, name: "In Progress" } },
    { field: "labels", kind: "add", base: [], value: { id: "ll1", name: "bug" } },
    { field: "projects", kind: "set", base: [{ id: "lp1", name: "PDM" }], value: { id: "lp2", name: "Other" } },
    { field: "blockers", kind: "add", base: [], value: { id: "l600", key: "PD-600" } },
    { field: "assignees", kind: "set", base: [], value: { id: "lu1", name: "ana" } },
    { field: "milestone", kind: "set", base: null, value: { id: "lm1", name: "M1" } },
    { field: "priority", kind: "set", base: 0, value: 2 },
    { field: "due_date", kind: "set", base: null, value: "2026-12-31" },
  ]);
});

test("lander issue edit takes none for a Linear Project, assignee, milestone, and due date", async () => {
  await using home = await world();
  home.db.exec(`UPDATE issue SET assignees = '[{"id":"lu1","name":"ana"}]', milestone = '{"id":"lm1","name":"M1"}', due_date = '2026-12-01' WHERE id = 4`);
  expect(await issue(home, ["edit", "PD-655", "--assignee", "none", "--milestone", "none", "--due", "none", "--project", "none"])).toEqual({
    exitCode: 0,
    stdout: "PD-655 assignee none: done\nPD-655 milestone none: done\nPD-655 due date none: done\nPD-655 Project none: done\n",
    stderr: "",
  });
  expect(writes(home.db).map(({ field, value }) => [field, value])).toEqual([
    ["assignees", null],
    ["milestone", null],
    ["due_date", null],
    ["projects", null],
  ]);
});

test("lander issue edit --team moves a Linear Issue to the team with the key in any case, and says first that it leaves the board when no Repo names the team", async () => {
  await using home = await world();
  expect(await issue(home, ["edit", "PD-655", "--team", "intd"])).toEqual({
    exitCode: 0,
    stdout: "INTD is in no Repo, so PD-655 leaves the board after the move.\nPD-655 team INTD: done\n",
    stderr: "",
  });
  expect(writes(home.db)).toEqual([{ field: "team", kind: "set", base: "PD", value: "INTD" }]);
});

test("lander issue edit --estimate sets a value of the scale of the team of a Linear Issue, and none clears it", async () => {
  await using home = await world();
  home.db.exec("UPDATE issue SET estimate = 3 WHERE id = 5");
  expect(await issue(home, ["edit", "PD-655", "--estimate", "5"])).toEqual({ exitCode: 0, stdout: "PD-655 estimate 5: done\n", stderr: "" });
  expect(await issue(home, ["edit", "PD-600", "--estimate", "none"])).toEqual({ exitCode: 0, stdout: "PD-600 estimate none: done\n", stderr: "" });
  expect(writes(home.db)).toEqual([
    { field: "estimate", kind: "set", base: null, value: { id: "5", name: "5" } },
    { field: "estimate", kind: "set", base: { id: "3", name: "3" }, value: null },
  ]);
});

test("lander issue edit --estimate for a Linear team with estimates off refuses with the reason, exits with 1, and adds no write", async () => {
  await using home = await world();
  // Linear keeps the estimate of an Issue when its team turns estimates off, so a clear is refused too.
  home.db.exec("DELETE FROM option WHERE kind = 'estimate'; UPDATE issue SET estimate = 3 WHERE id = 5");
  expect(await issue(home, ["edit", "PD-655", "--estimate", "5"])).toEqual({ exitCode: 1, stdout: "", stderr: "Estimates are off for the Linear team PD, so PD-655 takes no estimate.\n" });
  expect(await issue(home, ["edit", "PD-655", "--estimate", "none"])).toEqual({ exitCode: 1, stdout: "", stderr: "Estimates are off for the Linear team PD, so PD-655 takes no estimate.\n" });
  expect(await issue(home, ["edit", "PD-600", "--estimate", "none"])).toEqual({ exitCode: 1, stdout: "", stderr: "Estimates are off for the Linear team PD, so PD-600 takes no estimate.\n" });
  expect(writes(home.db)).toEqual([]);
});

test("lander issue edit --estimate after --team refuses with the reason, exits with 1, and adds no write, because the estimate goes out after the move", async () => {
  await using home = await world();
  expect(await issue(home, ["edit", "PD-655", "--team", "INTD", "--estimate", "5"])).toEqual({ exitCode: 1, stdout: "", stderr: "PD-655 moves to another Linear team. Set its estimate after the move.\n" });
  expect(writes(home.db)).toEqual([]);
});

test("lander issue edit prints a skipped and a failed write with the reason, and exits with 1", async () => {
  await using home = await world();
  const settle: Settle = (_, write) =>
    write.field === "title" ? { outcome: "skipped", reason: 'The title changed in GitHub to "Export now" after Lander read it.' } : { outcome: "failed", reason: "GitHub has no label docs." };
  expect(await issue(home, ["edit", "#14", "--title", "Export v2", "--add-label", "docs"], { settle })).toEqual({
    exitCode: 1,
    stdout: '#14 title "Export v2": skipped: The title changed in GitHub to "Export now" after Lander read it.\n#14 add label "docs": failed: GitHub has no label docs.\n',
    stderr: "",
  });
});

test.each<[string, string[]]>([
  ["No Issue has the key or the URL #99.", ["#99", "--title", "Export"]],
  ["--priority is not for a GitHub Issue.", ["#14", "--priority", "high"]],
  ["--project is not for a GitHub Issue. Use --add-project or --remove-project.", ["#14", "--project", "Roadmap"]],
  ["--add-assignee is not for a Linear Issue. Use --assignee.", ["PD-655", "--add-assignee", "ana"]],
  ["--state is not for a Linear Issue.", ["PD-655", "--state", "closed"]],
  ["--state takes open or closed, not shut.", ["#14", "--state", "shut"]],
  ['There is no label "nope" in the GitHub repository acme/data. Telemetry reads the values to pick on each poll.', ["#14", "--title", "Export v2", "--add-label", "nope"]],
  ['There is no person to assign "mona" in the Linear team PD. Telemetry reads the values to pick on each poll.', ["PD-655", "--assignee", "mona"]],
  ["#14 has this title already.", ["#14", "--title", "Export"]],
  // The title fits, so the refusal of the label takes back its write too.
  ['#14 has the label "bug" already.', ["#14", "--title", "Export v2", "--add-label", "bug"]],
  ["No Issue of the GitHub repository acme/data has the key or the URL PD-600.", ["#14", "--add-blocker", "PD-600"]],
  ['#14 is in no GitHub Project "Roadmap".', ["#14", "--status", "Done", "--status-project", "Roadmap"]],
  ['#14 is in no GitHub Project "Nowhere".', ["#14", "--status", "Done", "--status-project", "Nowhere"]],
  // Duplicate is a status of GitHub that the list to pick leaves out.
  ['There is no status "Duplicate" in the GitHub repository acme/data.', ["#14", "--status", "Duplicate"]],
  ["The status of a GitHub Issue decides whether it is open or closed. Give --status or --state, not both.", ["#14", "--state", "closed", "--status", "Not planned"]],
  ["--status-project names the Project of --status, so give --status too.", ["#14", "--title", "Export v2", "--status-project", "Billing"]],
  ["--status-project is not for a Linear Issue, which has its status in no Project.", ["PD-655", "--status", "Backlog", "--status-project", "PDM"]],
  ["--priority takes none, urgent, high, medium, or low, not highest.", ["PD-655", "--priority", "highest"]],
  ["A due date is a day as YYYY-MM-DD, for example 2026-12-31, not 2026-02-30.", ["PD-655", "--due", "2026-02-30"]],
  ["There is no file /no/such/body.md for --body-file.", ["#14", "--body-file", "/no/such/body.md"]],
  ["--team is not for a GitHub Issue.", ["#14", "--team", "INTD"]],
  ["There is no Linear team XYZ that telemetry read. Telemetry reads the teams on each poll.", ["PD-655", "--team", "XYZ"]],
  ["PD-655 is in the Linear team PD already.", ["PD-655", "--team", "pd"]],
  ["--estimate is not for a GitHub Issue.", ["#14", "--estimate", "3"]],
  ["The Linear team PD takes an estimate of 1, 2, 3, 5, or 8, not 4.", ["PD-655", "--estimate", "4"]],
  ["PD-655 has no estimate already.", ["PD-655", "--estimate", "none"]],
  // PD-655 has an agent that runs, and PD-600 the work and an open PR of an agent that ended at done. See `withAgents`.
  ["PD-655 has an agent. End the agent first, then move the Issue.", ["PD-655", "--title", "Model v2", "--team", "INTD"]],
  ["PD-600 has the work of an agent that ended, which stays in its Repo, so Lander does not move the Issue.", ["PD-600", "--team", "INTD"]],
])("lander issue edit refuses with the reason %p, exits with 1, and adds no write", async (reason, args) => {
  await using home = await world();
  withAgents(home.db);
  expect(await issue(home, ["edit", ...args])).toEqual({ exitCode: 1, stdout: "", stderr: `${reason}\n` });
  expect(writes(home.db)).toEqual([]);
});

/** Settles a create as telemetry does when the Tracker shows the new Issue: writes its row with the key and links the write to it. */
function created(key: string, url: string): Settle {
  return (db, write) => {
    const { lastInsertRowid } = db
      .query("INSERT INTO issue (repo_id, tracker, source, source_id, key, title, body, url, state) VALUES (1, 'github', 'acme/data', 'i57', ?, ?, '', ?, 'open')")
      .run(key, JSON.parse(write.value).title, url);
    db.query("UPDATE write SET issue_id = ? WHERE id = ?").run(lastInsertRowid, write.id);
    return { outcome: "done" };
  };
}

test("lander issue new adds one create of a GitHub Issue with each field, and prints the new Issue when telemetry links it", async () => {
  await using home = await world();
  const args = ["new", "--repo", "data", "--source", "ACME/data", "--title", "New export", "--body-file", "-", "--add-label", "bug", "--add-label", "docs"];
  const more = ["--add-assignee", "mona", "--add-project", "Billing", "--milestone", "v1"];
  expect(await issue(home, [...args, ...more], { input: "The body", settle: created("#57", "https://github.com/acme/data/issues/57") })).toEqual({
    exitCode: 0,
    stdout: 'new Issue "New export" in acme/data in the Project "Billing": done as #57 https://github.com/acme/data/issues/57\n',
    stderr: "",
  });
  expect(home.db.query("SELECT source_id GLOB 'create:*' AS create_id, repo_id, tracker, source, field, kind, base, issue_id FROM write").all()).toEqual([
    { create_id: 1, repo_id: 1, tracker: "github", source: "acme/data", field: "issue", kind: "create", base: null, issue_id: 6 },
  ]);
  expect(writes(home.db)[0]?.value).toEqual({
    id: null,
    title: "New export",
    body: "The body",
    labels: [{ id: "l1", name: "bug" }, { id: "l2", name: "docs" }],
    assignees: [{ id: "u1", name: "mona" }],
    milestone: { id: "m1", name: "v1" },
    projects: [{ id: "p1", name: "Billing" }],
    status: null,
    priority: null,
    due_date: null,
  });
});

test("lander issue new adds one create of a Linear Issue whose ID is the UUID of the write, with the milestone of its Project", async () => {
  await using home = await world();
  const args = ["new", "--repo", "data", "--source", "pd", "--title", "New model", "--milestone", "M1", "--project", "PDM", "--status", "In Progress"];
  const more = ["--assignee", "ana", "--priority", "urgent", "--due", "2027-01-15"];
  const settle: Settle = () => ({ outcome: "failed", reason: "Linear refused the create: the team PD is archived." });
  expect(await issue(home, [...args, ...more], { settle })).toEqual({
    exitCode: 1,
    stdout: 'new Issue "New model" in PD in the Project "PDM": failed: Linear refused the create: the team PD is archived.\n',
    stderr: "",
  });
  const [write] = home.db.query<{ source_id: string; value: string }, []>("SELECT source_id, value FROM write").all();
  const value = JSON.parse(write?.value ?? "{}");
  expect(write?.source_id).toBe(`create:${value.id}`);
  expect(value).toEqual({
    id: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/),
    title: "New model",
    body: "",
    labels: [],
    assignees: [{ id: "lu1", name: "ana" }],
    milestone: { id: "lm1", name: "M1" },
    projects: [{ id: "lp1", name: "PDM" }],
    status: "In Progress",
    priority: 1,
    due_date: "2027-01-15",
  });
});

test("lander issue new in a Repo that telemetry has not read yet waits for its first poll, and then adds the create", async () => {
  await using home = await world();
  const web = join(home.home, "repos", "web");
  await Bun.write(join(web, ".lander.toml"), "rungs = []\n");
  const config = await Bun.file(userConfigFile(home.home)).text();
  await Bun.write(userConfigFile(home.home), `${config}\n[[repos]]\npath = "${web}"\ngithub = ["acme/web"]\n`);
  // Telemetry writes the row of the Repo on its first poll, after the command started.
  const poll = Bun.sleep(500).then(() => home.db.run("INSERT INTO repo (id, name) VALUES (2, 'web')"));
  const settle: Settle = () => ({ outcome: "failed", reason: "GitHub refused the create." });
  expect(await issue(home, ["new", "--repo", "web", "--title", "Header"], { settle })).toEqual({ exitCode: 1, stdout: 'new Issue "Header" in acme/web: failed: GitHub refused the create.\n', stderr: "" });
  await poll;
  expect(home.db.query("SELECT repo_id, source FROM write").all()).toEqual([{ repo_id: 2, source: "acme/web" }]);
});

test.each<[string, string[]]>([
  ["The Repo data has 2 sources: acme/data, PD. Name one with --source.", ["--repo", "data", "--title", "New"]],
  ["The Repo data has no GitHub repository or Linear team acme/web in config.toml.", ["--repo", "data", "--source", "acme/web", "--title", "New"]],
  ["config.toml has no Repo with the name web. The name of a Repo is the last part of its path.", ["--repo", "web", "--title", "New"]],
  ["lander issue new takes no --state.", ["--repo", "data", "--source", "acme/data", "--title", "New", "--state", "open"]],
  ["lander issue new takes no --remove-label.", ["--repo", "data", "--source", "acme/data", "--title", "New", "--remove-label", "bug"]],
  ["lander issue new takes no --add-blocker.", ["--repo", "data", "--source", "acme/data", "--title", "New", "--add-blocker", "#12"]],
  ["lander issue new takes no --team.", ["--repo", "data", "--source", "PD", "--title", "New", "--team", "INTD"]],
  ["lander issue new takes no --estimate.", ["--repo", "data", "--source", "PD", "--title", "New", "--estimate", "3"]],
  ["--add-assignee is not for a Linear Issue. Use --assignee.", ["--repo", "data", "--source", "PD", "--title", "New", "--add-assignee", "ana"]],
  ["A GitHub Issue has no status, priority, or due date that a create sets.", ["--repo", "data", "--source", "acme/data", "--title", "New", "--status", "Done"]],
  ["Each Linear milestone belongs to a Project, and the new Issue is in none.", ["--repo", "data", "--source", "PD", "--title", "New", "--milestone", "M1"]],
  ["The title of an Issue cannot be empty.", ["--repo", "data", "--source", "PD", "--title", " "]],
])("lander issue new refuses with the reason %p, exits with 1, and adds no write", async (reason, args) => {
  await using home = await world();
  expect(await issue(home, ["new", ...args])).toEqual({ exitCode: 1, stdout: "", stderr: `${reason}\n` });
  expect(writes(home.db)).toEqual([]);
});
