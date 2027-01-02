import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { endAgent, endAsDone } from "../../../src/core/agent.ts";
import { connectDatabase, dataFolder, userDatabaseFile } from "../../../src/core/database.ts";
import { pullSourceId, recordSignal } from "../../../src/core/signal.ts";
import schema from "../../../src/core/schema.sql" with { type: "text" };
import { scratchFolder } from "../../scratch.ts";
import { configureRepos } from "../screen.ts";
import { metricsOf as metricsAt, row, scene } from "../../telemetry/scene.ts";

/** The time at the hour and the minute of the day of December 2026, on the clock of the Mac. */
const at = (day: number, hour = 0, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();

const week = ["--from", "2026-12-01", "--to", "2026-12-07"];

/** What `lander metrics` prints for the arguments, at noon on December 8 unless the test gives another time, and its exit code. */
const metricsOf = (world: Awaited<ReturnType<typeof scene>>, args: string[], now = at(8, 12)) => metricsAt(world, args, now);

/** Writes an agent of the Repo data with a tab, which starts at the time, with the Issue or the request. */
function agent(world: Awaited<ReturnType<typeof scene>>, id: number, harness: string, startedAt: number, work: { issue: number } | { request: string }) {
  world.db.run("INSERT INTO agent (id, repo_id, harness, block, folder, started_at) VALUES (?, 1, ?, ?, ?, ?)", [id, harness, `block:${id}`, `/tmp/agent-${id}`, startedAt]);
  if ("issue" in work) world.db.run("INSERT INTO work (agent_id, issue_id) VALUES (?, ?)", [id, work.issue]);
  else world.db.run("INSERT INTO work (agent_id, request) VALUES (?, ?)", [id, work.request]);
}

/** Writes the signal of the merge of the PR of acme/data, which telemetry writes with the merge, at the time that telemetry saw it. */
function mergeSignal(world: Awaited<ReturnType<typeof scene>>, id: number, number: number, sha: string, observedAt: number) {
  const pull = { origin: "GitHub", action: null, pull_request_id: id, issue_id: null, fact: `PR ${number} merged as ${sha}`, url: `https://github.com/acme/data/pull/${number}`, step: "merged" } as const;
  recordSignal(world.db, { ...pull, source_id: pullSourceId("acme/data", number, "merged", sha), observed_at: observedAt });
}

/** Writes the state rows of the agent as telemetry writes them: each row is the time, the kind, the reason, and the stage. */
function states(world: Awaited<ReturnType<typeof scene>>, id: number, rows: readonly [number, string, string | null, string | null][]) {
  for (const [time, kind, reason, stage] of rows) world.db.run("INSERT INTO agent_state (agent_id, at, kind, reason, stage) VALUES (?, ?, ?, ?, ?)", [id, time, kind, reason, stage]);
}

test("lander metrics shows each measure by harness and Repo, with a total row for each harness, given up for an end by hand, and what it does not count", async () => {
  const world = await scene();
  agent(world, 1, "flywheel", at(2, 10), { issue: 1 });
  states(world, 1, [
    [at(2, 10), "turn", null, "started"],
    [at(2, 10, 30), "needs_you", "question", "started"],
    [at(2, 10, 40), "turn", null, "started"],
    [at(2, 11), "waiting", null, "started"],
  ]);
  world.db.run("INSERT INTO agent_resume (agent_id, at, started_by) VALUES (1, ?, 'user')", [at(2, 10, 35)]);
  expect(endAgent(world.db, 1, "block:1", true, at(2, 12))).toBe("ended");
  agent(world, 2, "claude", at(3, 9), { request: "Fix the typo" });
  world.db.run(
    "INSERT INTO pull_request (github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state, merge_sha, push_runs_read) VALUES ('acme/data', 7, 'change', (SELECT id FROM work WHERE agent_id = 2), ?, 'h7', 0, 'merged', 'm7', 1)",
    [at(3, 10)],
  );
  // Telemetry saw the merge after the range, so the request runs at its end.
  mergeSignal(world, 1, 7, "m7", at(8, 9));

  const { code, out, err } = metricsOf(world, week);

  expect({ code, err }).toEqual({ code: 0, err: "" });
  expect(out).toBe(
    [
      "Metrics of the agents from 2026-12-01 through 2026-12-07, by harness and Repo.",
      "",
      "Agents: ended in the range, running at its end, and the duration of the agents that ended",
      "harness   Repo   ended  running  p50  p90  max",
      "flywheel  data   1      0        2h   2h   2h",
      "flywheel  total  1      0        2h   2h   2h",
      "claude    data   0      1        -    -    -",
      "claude    total  0      1        -    -    -",
      "openai    total  0      0        -    -    -",
      "",
      "Stepped in: each time that an agent began to need you, by reason, and the resumes of lost agents",
      "harness   Repo   question  permission  auth  stuck  lost contact  resumed by you  resumed by telemetry  corrections  stopped turns",
      "flywheel  data   1         0           0     0      0             1               0                     not counted  not counted",
      "flywheel  total  1         0           0     0      0             1               0                     not counted  not counted",
      "claude    data   0         0           0     0      0             0               0                     not counted  not counted",
      "claude    total  0         0           0     0      0             0               0                     not counted  not counted",
      "openai    total  0         0           0     0      0             0               0                     not counted  not counted",
      "",
      "Time: in a harness turn, waiting for a fact, in needs you by reason, and not observed by telemetry",
      "harness   Repo   in turn  waiting  question  permission  auth  stuck  lost contact  not observed",
      "flywheel  data   50m      1h       10m       -           -     -      -             -",
      "flywheel  total  50m      1h       10m       -           -     -      -             -",
      "claude    data   -        -        -         -           -     -      -             -",
      "claude    total  -        -        -         -           -     -      -             -",
      "openai    total  -        -        -         -           -     -      -             -",
      "",
      "QA: the failures, the failures that needed a fix PR, and the failures with no fix PR yet",
      "harness   Repo   failed  needed a fix PR  no fix PR yet",
      "flywheel  data   0       0                0",
      "flywheel  total  0       0                0",
      "claude    data   0       0                0",
      "claude    total  0       0                0",
      "openai    total  0       0                0",
      "",
      "PRs: the merged change PRs and fix PRs, and the time from open to merge",
      "harness   Repo   merged  p50  p90  max",
      "flywheel  data   0       -    -    -",
      "flywheel  total  0       -    -    -",
      "claude    data   0       -    -    -",
      "claude    total  0       -    -    -",
      "openai    total  0       -    -    -",
      "",
      "Outcome: the Issues and requests done, given up, and running at the end of the range",
      "harness   Repo   done  given up  running",
      "flywheel  data   0     1         0",
      "flywheel  total  0     1         0",
      "claude    data   0     0         1",
      "claude    total  0     0         1",
      "openai    total  0     0         0",
      "",
      "Time by stage: the same time, by the stage of the line that decided the state",
      "harness   Repo   stage    in turn  waiting  question  permission  auth  stuck  lost contact  not observed",
      "flywheel  data   started  50m      1h       10m       -           -     -      -             -",
      "flywheel  total  started  50m      1h       10m       -           -     -      -             -",
      "claude    total  -        -        -        -         -           -     -      -             -",
      "openai    total  -        -        -        -         -           -     -      -             -",
      "",
      "Not counted:",
      "- Agents in the range with no state rows, from before this version, whose time and stops are not counted: 1",
      "- Agents in the range whose end, not at done, removed their PRs and QA runs, which QA and PRs do not count: 1",
      "- Merged PRs with no merge time, which PRs does not count: 1",
      "- Agents that ended in the range with no start time, whose duration is not counted: 0",
      "- Review agents of PRs in the range that do not run, whose end Agents does not count and whose time after their last state Time does not count, because Lander keeps no end of a review: 0",
    ].join("\n"),
  );
  expect(world.db.query("SELECT id, harness FROM agent ORDER BY id").all()).toEqual([
    { id: 1, harness: "flywheel" },
    { id: 2, harness: "claude" },
  ]);
});

test("lander metrics counts two stops with a restart of telemetry between them, and one stop that spans a clean restart of telemetry", async () => {
  const world = await scene();
  agent(world, 1, "flywheel", at(2, 9), { issue: 1 });
  states(world, 1, [
    [at(2, 9), "turn", null, "started"],
    [at(2, 10), "needs_you", "permission", "started"],
    [at(2, 10, 5), "turn", null, "started"],
    [at(2, 11), "unobserved", null, null],
    [at(2, 12), "waiting", null, "ci"],
    [at(2, 13), "needs_you", "stuck", "ci"],
  ]);
  agent(world, 2, "claude", at(2, 9), { request: "Fix the typo" });
  states(world, 2, [
    [at(2, 9), "turn", null, "started"],
    [at(2, 10), "needs_you", "question", "started"],
    [at(2, 11), "unobserved", null, null],
    [at(2, 12), "needs_you", "question", "started"],
    [at(2, 12, 30), "needs_you", "question", "ci"],
  ]);

  const { out } = metricsOf(world, week);

  expect(row(out, "Stepped in", "flywheel", "total").slice(2, 7)).toEqual(["0", "1", "0", "1", "0"]);
  expect(row(out, "Stepped in", "claude", "total").slice(2, 7)).toEqual(["1", "0", "0", "0", "0"]);
  expect(row(out, "Time:", "claude", "data")).toEqual(["claude", "data", "1h", "-", "5d 13h", "-", "-", "-", "-", "1h"]);
});

test("lander metrics counts a QA failure that needed a fix PR before the Issue landed, the merge time of each PR, and the Issue as done", async () => {
  const world = await scene();
  world.db.exec("INSERT INTO rung (id, repo_id, name) VALUES (1, 1, 'dev')");
  agent(world, 1, "openai", at(2, 9), { issue: 1 });
  const work = "(SELECT id FROM work WHERE agent_id = 1)";
  world.db.run(
    `INSERT INTO pull_request (github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state, merge_sha, merged_at, push_runs_read) VALUES
      ('acme/data', 1, 'change', ${work}, ?1, 'h1', 0, 'merged', 'a1', ?2, 1),
      ('acme/data', 2, 'fix', ${work}, ?3, 'h2', 0, 'merged', 'b2', ?4, 1)`,
    [at(2, 9), at(2, 10), at(2, 12), at(2, 15)],
  );
  world.db.run("INSERT INTO deployment (rung_id, commit_sha) VALUES (1, 'a1'), (1, 'b2')");
  world.db.run(`INSERT INTO qa_run (work_id, rung_id, commit_sha, result, reported_at) VALUES (${work}, 1, 'a1', 'fail', ?1), (${work}, 1, 'b2', 'pass', ?2)`, [at(2, 11), at(2, 16)]);
  endAsDone(world.db, 1, "Done\n#14 landed.", at(2, 17));

  const { out } = metricsOf(world, week);

  expect(row(out, "QA", "openai", "data")).toEqual(["openai", "data", "1", "1", "0"]);
  expect(row(out, "PRs", "openai", "data")).toEqual(["openai", "data", "2", "1h", "3h", "3h"]);
  expect(row(out, "Outcome", "openai", "data")).toEqual(["openai", "data", "1", "0", "0"]);
  expect(row(out, "Agents", "openai", "data")).toEqual(["openai", "data", "1", "0", "8h", "8h", "8h"]);
});

test("an agent that started and ended outside the range changes no line of lander metrics, and an agent that spans the range runs at its end", async () => {
  const world = await scene();
  agent(world, 1, "flywheel", at(5, 9), { issue: 1 });
  const before = metricsOf(world, week).out;
  world.db.exec(`
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES
      (2, 1, 'github', 'acme/data', 'i15', '#15', 'Old work', '', 'https://github.com/acme/data/issues/15', 'closed');
  `);
  agent(world, 2, "flywheel", at(-30, 9), { issue: 2 });
  states(world, 2, [[at(-30, 9), "needs_you", "stuck", "started"]]);
  world.db.run("INSERT INTO agent_resume (agent_id, at, started_by) VALUES (2, ?, 'telemetry')", [at(-30, 10)]);
  expect(endAgent(world.db, 2, "block:2", false, at(-29))).toBe("ended");

  expect(metricsOf(world, week).out).toBe(before);
  expect(row(before, "Agents", "flywheel", "data")).toEqual(["flywheel", "data", "0", "1", "-", "-", "-"]);
  expect(row(metricsOf(world, ["--from", "2026-12-06", "--to", "2026-12-07"]).out, "Outcome", "flywheel", "total")).toEqual(["flywheel", "total", "0", "0", "1"]);
  expect(row(metricsOf(world, ["--from", "2026-12-01", "--to", "2026-12-04"]).out, "Agents", "flywheel", "total")).toEqual(["flywheel", "total", "0", "0", "-", "-", "-"]);
});

test("lander metrics counts a PR at its merge also after the end of its agent, and notes an agent of the range whose later end removed its PRs and QA runs", async () => {
  const world = await scene();
  agent(world, 1, "claude", at(2, 9), { request: "Fix the typo" });
  world.db.run(
    `INSERT INTO pull_request (github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state, merge_sha, merged_at, push_runs_read) VALUES
      ('acme/data', 1, 'change', 1, ?1, 'h1', 0, 'open', NULL, NULL, 0),
      ('acme/data', 2, 'change', 1, ?2, 'h2', 0, 'merged', 'm2', ?3, 1)`,
    [at(2, 9), at(2, 10), at(3, 9)],
  );
  mergeSignal(world, 2, 2, "m2", at(3, 9));
  endAsDone(world.db, 1, "Done", at(3, 12));
  world.db.run("UPDATE pull_request SET state = 'merged', merge_sha = 'm1', push_runs_read = 1, merged_at = ? WHERE number = 1", [at(5, 9)]);
  mergeSignal(world, 1, 1, "m1", at(5, 9));
  agent(world, 2, "flywheel", at(2, 9), { issue: 1 });
  expect(endAgent(world.db, 2, "block:2", true, at(10))).toBe("ended");

  const later = metricsOf(world, ["--from", "2026-12-05", "--to", "2026-12-06"], at(12));
  const week = metricsOf(world, ["--from", "2026-12-01", "--to", "2026-12-07"], at(12));

  expect(row(later.out, "PRs", "claude", "data")).toEqual(["claude", "data", "1", "3d", "3d", "3d"]);
  expect(row(later.out, "Agents", "claude", "data")).toEqual(["claude", "data", "0", "0", "-", "-", "-"]);
  expect(row(week.out, "Outcome", "claude", "data")).toEqual(["claude", "data", "1", "0", "0"]);
  expect(week.out).toContain("- Agents in the range whose end, not at done, removed their PRs and QA runs, which QA and PRs do not count: 1");
});

test("lander metrics takes the 7 days through today with no date, and only the Repo and the harness that it names", async () => {
  const world = await scene();
  agent(world, 1, "claude", at(20, 9), { issue: 1 });

  const { code, out } = metricsOf(world, ["--harness", "claude", "--repo", "data"], at(25, 15));

  expect(code).toBe(0);
  expect(out.split("\n")[0]).toBe("Metrics of the agents in the Repo data of the harness claude from 2026-12-19 through 2026-12-25, by harness and Repo.");
  expect(out.split("\n\n")[1]?.split("\n")).toEqual([
    "Agents: ended in the range, running at its end, and the duration of the agents that ended",
    "harness  Repo   ended  running  p50  p90  max",
    "claude   data   0      1        -    -    -",
    "claude   total  0      1        -    -    -",
  ]);
  expect(metricsOf(world, ["--harness", "openai"], at(25, 15)).out.split("\n\n")[1]?.split("\n").slice(2)).toEqual(["openai   total  0      0        -    -    -"]);
});

test("lander metrics writes no row and no file, also no log of telemetry", async () => {
  const world = await scene();
  agent(world, 1, "flywheel", at(2, 9), { issue: 1 });
  const changes = () => world.db.query<{ n: number }, []>("SELECT total_changes() AS n").get()?.n;
  const before = changes();

  expect(metricsOf(world, week).code).toBe(0);

  expect(changes()).toBe(before);
  expect(existsSync(join(world.home, ".local", "share", "lander", "telemetry.log"))).toBe(false);
});

test("lander metrics exits with 1 and prints the reason and the usage for a wrong date, a range that ends before it starts, an unknown Repo or harness, and an unknown flag", async () => {
  const world = await scene();
  const usage = "Usage: lander metrics [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--repo <repo>] [--harness <harness>]";
  const cases: [string[], string][] = [
    [["--from", "2026-02-30"], "--from 2026-02-30 is not a date of the form YYYY-MM-DD, for example 2026-12-01."],
    [["--to", "12/07/2026"], "--to 12/07/2026 is not a date of the form YYYY-MM-DD, for example 2026-12-01."],
    [["--from", "2026-12-07", "--to", "2026-12-01"], "--to 2026-12-01 is before --from 2026-12-07."],
    [["--repo", "web"], "No Repo of the config has the name web. The Repos are data."],
    [["--harness", "fable"], "No harness has the name fable. The harnesses are flywheel, claude, openai."],
  ];
  for (const [args, reason] of cases) {
    const { code, out, err } = metricsOf(world, args);
    expect({ code, out, err: err.split("\n").slice(0, 2) }).toEqual({ code: 1, out: "", err: [reason, usage] });
  }
  for (const args of [["--week"], ["data"]]) {
    const { code, err } = metricsOf(world, args);
    expect({ code, usage: err.includes(usage) }).toEqual({ code: 1, usage: true });
  }
});

test("the lander binary runs lander metrics with no database file and makes none, and on a database of an older build exits with 1 and the reason, checks the options first, and changes nothing in the file", async () => {
  const home = scratchFolder("lander-home-");
  await configureRepos(home, { data: "rungs = []\n" });
  const lander = join(import.meta.dir, "..", "..", "..", "dist", "lander");
  const run = (...args: string[]) => {
    const result = Bun.spawnSync([lander, "metrics", ...args], { env: { ...process.env, HOME: home } });
    return { code: result.exitCode, out: result.stdout.toString(), err: result.stderr.toString() };
  };

  const empty = run("--from", "2026-12-01", "--to", "2026-12-07");
  expect({ code: empty.code, first: empty.out.split("\n")[0], err: empty.err }).toEqual({ code: 0, first: "Metrics of the agents from 2026-12-01 through 2026-12-07, by harness and Repo.", err: "" });
  expect(existsSync(dataFolder(home))).toBe(false);

  mkdirSync(dataFolder(home), { recursive: true });
  const older = connectDatabase(userDatabaseFile(home));
  older.exec(schema.slice(0, schema.indexOf("PRAGMA user_version = 29;\n") + "PRAGMA user_version = 29;\n".length));
  older.close();
  const before = readFileSync(userDatabaseFile(home));
  const wrong = run("--from", "2026-02-30");
  expect({ code: wrong.code, out: wrong.out, reason: wrong.err.split("\n")[0] }).toEqual({ code: 1, out: "", reason: "--from 2026-02-30 is not a date of the form YYYY-MM-DD, for example 2026-12-01." });
  expect(run()).toEqual({
    code: 1,
    out: "",
    err: "The database of Lander lacks a migration of this build, and lander metrics changes no file. Run lander status, which migrates it, and then lander metrics again.\n",
  });
  expect(readFileSync(userDatabaseFile(home)).equals(before)).toBe(true);
});
