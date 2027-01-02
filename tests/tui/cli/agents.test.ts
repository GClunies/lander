import { expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openDatabase, userDatabaseFile } from "../../../src/core/database.ts";
import { perfRecordSchema } from "../../../src/core/perf/schema.ts";
import { gitAuthor, repoWithOrigin } from "../../telemetry/scene.ts";
import { scratchFolder } from "../../scratch.ts";
import { ends, openScreen } from "../screen.ts";

const lander = join(import.meta.dir, "..", "..", "..", "dist", "lander");

const flywheel = join(import.meta.dir, "..", "..", "harness", "flywheel", "bin", "flywheel");

/**
 * A fake rex. As in the real Rex, the program of each tab runs until its tab closes, so `rex wait` and `rex events` run until the process
 * that started them stops them. The OSC 7501 root record of each tab is idle. Each tab is in the window `window-12` of the session
 * `session-data`. `rex block focus` writes the block, and the client action `session.select` writes its arguments, to the file `focused`
 * in the folder of the fake, and `rex block close` writes the block to the file `closed`. The server runs, and it has no session, so a new
 * tab makes a session whose one tab is `block-new`.
 */
const rex = `#!/bin/sh
case "$1 $5" in
  "--autostart=false ") ;;
  "api ") case "$3" in
      session.list) echo '{"sessions":[]}' ;;
      session.create) echo '{"initial_windows":[{"block_ids":["block-new"]}]}' ;;
      *) exit 1 ;;
    esac ;;
  "api com.superlogical.terminal.process") echo '{"child":{"pid":1}}' ;;
  "api com.superlogical.terminal.program_status") echo '{"records":[{"state":"idle","updated_at":"2026-12-11T00:00:00Z"}]}' ;;
  "wait "*) while :; do sleep 0.1; done ;;
  "events "*) echo '{"connected":true}'; while :; do sleep 0.1; done ;;
  "block "*) case "$2" in
      focus) echo "$5" >> "$(dirname "$0")/focused" ;;
      inspect) echo '{"session_id":"session-data","block":{"block_id":"'"$5"'","window_id":"window-12"}}' ;;
      close) echo "$5" >> "$(dirname "$0")/closed" ;;
      *) exit 1 ;;
    esac ;;
  "do "*) echo "$2 $3 $4" >> "$(dirname "$0")/focused" ;;
  *) exit 1 ;;
esac
`;

type Harness = "flywheel" | "claude" | "openai";
const harnesses: Harness[] = ["flywheel", "claude", "openai"];

/**
 * A home folder with the Repo `data` of the GitHub repositories `github`, and one agent of the harness for #14. Its `bin` folder holds
 * the fake rex and a link to the recorded Flywheel, so the command line of each process of a fake program holds the path of that folder.
 */
function agentHome(harness: Harness, github: string[] = []) {
  const folder = scratchFolder("lander-home-");
  const repo = join(folder, "data");
  mkdirSync(repo);
  writeFileSync(join(repo, ".lander.toml"), "rungs = []\n");
  mkdirSync(join(folder, ".config", "lander"), { recursive: true });
  writeFileSync(join(folder, ".config", "lander", "config.toml"), `[agent]\nharness = "${harness}"\n\n[[repos]]\npath = "${repo}"\ngithub = ${JSON.stringify(github)}\n`);
  const bin = join(folder, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "rex"), rex);
  chmodSync(join(bin, "rex"), 0o755);
  symlinkSync(flywheel, join(bin, "flywheel"));
  mkdirSync(join(folder, ".local", "share", "lander"), { recursive: true });
  const db = openDatabase(userDatabaseFile(folder));
  db.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES (1, 1, 'github', 'acme/data', 'i14', '#14', 'One agent for one Issue', '', 'https://github.com/acme/data/issues/14', 'open');
    INSERT INTO agent (id, repo_id, harness, session, block, folder, started_at) VALUES (1, 1, '${harness}', 'session-14', 'block-14', '${repo}', 1000);
    INSERT INTO work (agent_id, issue_id) VALUES (1, 1);
  `);
  db.close();
  /** The process ID of each process of a fake program. */
  const processes = () => Bun.spawnSync(["pgrep", "-f", `${bin}/`]).stdout.toString().split("\n").filter((line) => line !== "");
  return {
    folder,
    bin,
    path: `${bin}:${process.env.PATH}`,
    processes,
    /** Waits up to 1 second for each fake program to end, as a process does after a signal, and gives the processes that still run. */
    async left(): Promise<string[]> {
      for (const deadline = Date.now() + 1000; processes().length > 0 && Date.now() < deadline; ) await Bun.sleep(50);
      return processes();
    },
    /** Stops each process of a fake program, so a failed test leaves none. */
    stop: () => Bun.spawnSync(["pkill", "-f", `${bin}/`]),
  };
}

/** Waits up to 5 seconds for the exit of the process after `end`, and gives its exit code and the time to the exit in milliseconds. */
async function exitAfter(process: { exited: Promise<number> }, end: () => void) {
  const ended = Date.now();
  end();
  const code = await Promise.race([process.exited, Bun.sleep(5000).then(() => "runs")]);
  return { code, fast: Date.now() - ended <= 2000 };
}

test.each(harnesses.flatMap((harness) => ends.map((end) => [harness, end] as const)))(
  "a board that watches a %s agent exits with a perf summary in 2 seconds after %s, and leaves no process",
  async (harness, end) => {
    const world = agentHome(harness);
    await using screen = await openScreen(world.folder, { wrapper: ["env", `PATH=${world.path}`] });
    try {
      // The row of #14 shows the state of its agent: idle with each fact while the agent has the stage, so it needs the user.
      await screen.waitFor((lines) => lines[6]?.includes("■ needs you") === true);
      expect(world.processes()).not.toEqual([]);
      expect(await exitAfter(screen.board, () => (end === "q" ? screen.press("q") : screen.board.kill(end)))).toEqual({ code: 0, fast: true });
      expect(await world.left()).toEqual([]);
      const log = join(world.folder, ".local", "share", "lander", "board-perf.jsonl");
      const records = readFileSync(log, "utf8").trimEnd().split("\n").map((line) => perfRecordSchema.parse(JSON.parse(line)));
      const summary = records.at(-1);
      expect(summary).toMatchObject({ kind: "summary", reason: "exit", pid: screen.board.pid, build: expect.stringMatching(/^[0-9a-f]{12}$/) });
      if (summary?.kind !== "summary") throw new Error("Missing exit summary.");
      expect(summary.renderer.native_frame_count).toBeGreaterThan(0);
      for (const span of ["db.reload", "db.data_version", "memo.items", "memo.states", "memo.detail", "memo.column_widths"] as const) {
        expect(summary.spans[span]?.count).toBeGreaterThan(0);
      }
    } finally {
      // A board that still runs would hold the end of the screen.
      screen.board.kill("SIGKILL");
      world.stop();
    }
  },
  { timeout: 30_000 },
);

test(
  "on a board of 84 columns, each Repo line underlines the headings, each value stands under its heading, and the blockers, the PR, and the agent stay whole",
  async () => {
    const world = agentHome("flywheel");
    const db = openDatabase(userDatabaseFile(world.folder));
    db.exec(`
      UPDATE issue SET status = '{"id":"IS_kgAE","name":"In progress"}', status_position = 3, phase = 'started' WHERE id = 1;
      INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state, status, status_position, phase) VALUES
        (2, 1, 'github', 'acme/data', 'i15', '#15', 'A second Issue', '', 'https://github.com/acme/data/issues/15', 'open', '{"id":"IS_kgAD","name":"Todo"}', 2, 'planned');
      INSERT INTO blocked_by (issue_id, blocker_id) VALUES (2, 1);
      INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state) VALUES (1, 'acme/data', 12, 'change', 1, 1, 'h1', 1, 'open');
      INSERT INTO check_run (pull_request_id, commit_sha, name, state) VALUES (1, 'h1', 'test', 'failed');
      INSERT INTO signal (origin, action, source_id, step, observed_at, pull_request_id, fact, url) VALUES ('GitHub', 'Find out why it failed, and get it to pass', 's1', 'ci', ${Date.now()}, 1, 'check test failed on PR 12 at h1', 'https://github.com/acme/data/pull/12');
    `);
    db.close();
    await using screen = await openScreen(world.folder, { cols: 84, wrapper: ["env", `PATH=${world.path}`] });
    try {
      // The agent has the signal of its PR to get, so it works. The status shrinks and the time leaves, because the title keeps 20 cells.
      const frame = await screen.waitFor((lines) => lines[6]?.includes("● working") === true);
      expect(frame.slice(4, 8).map((line) => line.trimEnd())).toEqual([
        "   data  2 Issues                    Phase  Status   Blockers  PR         Agent",
        "     No Project  ━━━━━━━━━━  0/2",
        "       #14  One agent for one Issue    ◑    In pro…            CI failed  ● working",
        "       #15  A second Issue             ◔    Todo     #14",
      ]);
      expect(frame.map((_, y) => screen.underlined(y)).filter((texts) => texts.length > 0)).toEqual([["Phase", "Status", "Blockers", "PR", "Agent"]]);
    } finally {
      world.stop();
    }
  },
  { timeout: 30_000 },
);

test(
  "a board whose Flywheel agent for an Issue started and runs its first turn exits with 0 in 2 seconds after q, leaves no process, and keeps the agent and its tab",
  async () => {
    const world = agentHome("flywheel");
    // A start fetches the default branch of its Repo for its worktree, and the checks of `lander doctor` need a gh that is signed in.
    await repoWithOrigin(join(world.folder, "data"));
    writeFileSync(join(world.bin, "gh"), '#!/bin/sh\n[ "$1 $2" = "auth status" ]\n');
    chmodSync(join(world.bin, "gh"), 0o755);
    const db = openDatabase(userDatabaseFile(world.folder));
    db.exec("INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES (2, 1, 'github', 'acme/data', 'i15', '#15', 'A second Issue', '', 'https://github.com/acme/data/issues/15', 'open')");
    // The TUI of the new tab makes the chat, and the ACP agent takes the first prompt with no answer, so the turn runs.
    const facts = join(world.folder, "facts.jsonl");
    writeFileSync(facts, `${JSON.stringify({ source: "store", type: "chat.tree.created", sessionId: "0613aca13bd7" })}\n`);
    const acp = [`LANDER_EVENTS=${facts}`, `LANDER_ACP_TAKES=${facts}`, `LANDER_ACP_TRANSCRIPT=${join(flywheel, "..", "..", "fixtures", "acp-turn-runs.jsonl")}`];
    await using screen = await openScreen(world.folder, { wrapper: ["env", `PATH=${world.path}`, ...acp] });
    const agent = () => db.query("SELECT id, session, block FROM agent WHERE id = 2").get();
    // The start writes the session when the chat took the first prompt.
    const started = { id: 2, session: "0613aca13bd7", block: "block-new" };
    try {
      await screen.waitFor((lines) => lines.some((line) => line.includes("#15")));
      screen.press("jjjj");
      await screen.waitFor((lines) => lines.some((line) => line.startsWith(" ›") && line.includes("#15")));
      // shift+enter, in the keyboard protocol of kitty.
      screen.press("\x1b[13;2u");
      for (const deadline = Date.now() + 10_000; !Bun.deepEquals(agent(), started) && Date.now() < deadline; ) await Bun.sleep(50);
      expect(agent()).toEqual(started);
      expect(await exitAfter(screen.board, () => screen.press("q"))).toEqual({ code: 0, fast: true });
      expect(await world.left()).toEqual([]);
      expect(existsSync(join(world.bin, "closed"))).toBe(false);
      expect(agent()).toEqual(started);
    } finally {
      screen.board.kill("SIGKILL");
      world.stop();
      db.close();
    }
  },
  { timeout: 30_000 },
);

test.each(harnesses)(
  "telemetry that watches a %s agent exits with 0 in 2 seconds after SIGTERM, and leaves no process",
  async (harness) => {
    const world = agentHome(harness);
    const telemetry = Bun.spawn([lander, "telemetry"], { env: { ...process.env, HOME: world.folder, PATH: world.path }, stdout: "pipe" });
    try {
      await telemetry.stdout.getReader().read();
      // Telemetry starts the watch of the agent after its first line.
      for (const deadline = Date.now() + 10_000; world.processes().length === 0 && Date.now() < deadline; ) await Bun.sleep(50);
      expect(world.processes()).not.toEqual([]);
      expect(await exitAfter(telemetry, () => telemetry.kill("SIGTERM"))).toEqual({ code: 0, fast: true });
      expect(await world.left()).toEqual([]);
    } finally {
      telemetry.kill("SIGKILL");
      world.stop();
    }
  },
  { timeout: 30_000 },
);

test(
  "lander review of a PR whose review agent runs in a Flywheel tab with no session goes to that tab at once",
  async () => {
    const world = agentHome("flywheel", ["acme/data"]);
    const db = openDatabase(userDatabaseFile(world.folder));
    db.exec(`
      INSERT INTO review_candidate (github_repo, number, title, author, url, opened_at, mine, requested, reviewed_at, teams, paths)
        VALUES ('acme/data', 12, 'Export', 'mona', 'https://github.com/acme/data/pull/12', 0, 0, 0, NULL, '[]', '[]');
      INSERT INTO agent (id, repo_id, harness, block, folder, started_at) VALUES (2, 1, 'flywheel', 'block-12', '${join(world.folder, "data")}', 2000);
      INSERT INTO review_agent (agent_id, github_repo, number, by_hand) VALUES (2, 'acme/data', 12, 1);
    `);
    db.close();
    const review = Bun.spawn([lander, "review", "acme/data#12"], { env: { ...process.env, HOME: world.folder, PATH: world.path }, stdout: "pipe", stderr: "pipe" });
    try {
      expect(await exitAfter(review, () => undefined)).toEqual({ code: 0, fast: true });
      expect(await review.stdout.text()).toBe("acme/data#12 has the review agent 2 already, in the Rex tab block-12.\n");
      expect(readFileSync(join(world.bin, "focused"), "utf8")).toBe("block-12\nsession.select session_id=session-data window_id=window-12\n");
      expect(await world.left()).toEqual([]);
    } finally {
      review.kill("SIGKILL");
      world.stop();
    }
  },
  { timeout: 30_000 },
);

/** The home of `agentHome` whose Repo is a Git repo with `origin/HEAD` at its first commit and one commit after it, the worktree of the agent of #14. */
async function endHome(state: "open" | "closed") {
  const world = agentHome("flywheel");
  const repo = join(world.folder, "data");
  await repoWithOrigin(repo);
  await Bun.$`git -C ${repo} ${gitAuthor} commit -q --allow-empty -m ${"Write the agent row"}`;
  const sha = (await Bun.$`git -C ${repo} rev-parse --short HEAD`.text()).trim();
  const db = openDatabase(userDatabaseFile(world.folder));
  db.run("UPDATE issue SET state = ? WHERE id = 1", [state]);
  const rows = () => ({
    agents: db.query("SELECT id FROM agent").all(),
    work: db.query("SELECT id FROM work").all(),
    ends: db.query("SELECT agent_id, issue_id, reason FROM agent_end").all(),
    broken: db.query("PRAGMA foreign_key_check").all(),
  });
  const run = (...args: string[]) => {
    const result = Bun.spawnSync([lander, ...args], { env: { ...process.env, HOME: world.folder, PATH: world.path }, stdin: "ignore" });
    return { exitCode: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
  };
  const question = `End agent 1 of #14? Lander closes its Rex tab, which ends its session. Lander keeps its worktree ${repo}, which has 1 commit that is not on origin/HEAD: ${sha} Write the agent row.`;
  return { ...world, db, rows, run, question };
}

test("lander end with --yes ends the agent of an open Issue: it prints the question, closes the tab, writes one end record by hand, and the Issue is ready again", async () => {
  const world = await endHome("open");
  try {
    const ended = world.run("end", "#14", "--yes");
    expect(ended).toEqual({ exitCode: 0, stdout: `${world.question}\nEnded agent 1 of #14. ${world.question.split("session. ")[1]}\n`, stderr: "" });
    expect(readFileSync(join(world.bin, "closed"), "utf8")).toBe("block-14\n");
    expect(world.rows()).toEqual({ agents: [{ id: 1 }], work: [], ends: [{ agent_id: 1, issue_id: 1, reason: "by_hand" }], broken: [] });
    expect(world.run("status").stdout).toContain("#14 One agent for one Issue · ready · no agent yet");
    expect(world.run("end", "https://github.com/acme/data/issues/14", "--yes")).toEqual({ exitCode: 1, stdout: "", stderr: "#14 has no agent.\n" });
  } finally {
    world.db.close();
    world.stop();
  }
}, 30_000);

test("lander end of a closed Issue removes it from lander status, and off a terminal with no --yes it ends nothing", async () => {
  const world = await endHome("closed");
  try {
    expect(world.run("end", "#14")).toEqual({ exitCode: 1, stdout: "", stderr: `${world.question}\nOff a terminal Lander cannot ask, so give --yes to end agent 1.\n` });
    expect(world.rows().agents).toEqual([{ id: 1 }]);
    expect(world.run("status").stdout).toContain("#14");
    expect(world.run("end", "#14", "--now")).toEqual({ exitCode: 1, stdout: "", stderr: "Usage: lander end <issue> [--yes]\n         The end asks for a yes on a terminal, and --yes skips the question. Off a terminal the end needs --yes.\n       lander end <issue>|<PR>, with the closing report on stdin\n         An agent at done ends itself so, with no --yes. Telemetry then removes its tab, its worktree, and its branch.\n" });
    expect(world.run("end", "#14", "--yes").exitCode).toBe(0);
    expect(world.rows().ends).toEqual([{ agent_id: 1, issue_id: 1, reason: "by_hand" }]);
    expect(world.run("status").stdout).not.toContain("#14");
  } finally {
    world.db.close();
    world.stop();
  }
}, 30_000);

test("lander end with a closing report on stdin refuses while the work is not done, then ends the agent at done, keeps each of its rows, and the agent of a request ends by its PR", async () => {
  const world = await endHome("open");
  const report = "Done\nLanded: PR 12 merged.\nLeft for you: nothing.\n";
  const end = (reference: string, text = report) => {
    const result = Bun.spawnSync([lander, "end", reference], { env: { ...process.env, HOME: world.folder, PATH: world.path }, stdin: Buffer.from(text) });
    return { exitCode: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
  };
  try {
    expect(end("#14")).toEqual({ exitCode: 1, stdout: "", stderr: "Agent 1 cannot end, because its work is not done. #14 is not done yet: the agent has opened no PR. End after the done fact of each Issue or request.\n" });
    world.db.exec(`
      INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state, merge_sha, push_runs_read) VALUES (1, 'acme/data', 12, 'change', 1, 1500, 'h1', 1500, 'merged', 'm1', 1);
      INSERT INTO check_run (pull_request_id, commit_sha, name, state) VALUES (1, 'h1', 'test', 'passed');
      INSERT INTO agent (id, repo_id, harness, session, block, folder, started_at) VALUES (2, 1, 'flywheel', 'session-r', 'block-r', '/tmp/data-r', 1000);
      INSERT INTO work (id, agent_id, request) VALUES (2, 2, 'Fix the typo');
      INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state, merge_sha, push_runs_read) VALUES (2, 'acme/data', 13, 'change', 2, 1500, 'h2', 1500, 'merged', 'm2', 1);
    `);
    const telemetry = "When its turn ends, telemetry closes its Rex tab, removes its worktree, and deletes its branch.";
    expect(end("#14", "no\n")).toEqual({ exitCode: 1, stdout: "", stderr: "A closing report starts with the line Done, so Lander ended no agent.\n" });
    expect(end("#14")).toEqual({ exitCode: 0, stdout: `Agent 1 ended. ${telemetry}\n`, stderr: "" });
    expect(end("#14")).toEqual({ exitCode: 1, stdout: "", stderr: "Agent 1 ended already.\n" });
    expect(end("https://github.com/acme/data/pull/13")).toEqual({ exitCode: 0, stdout: `Agent 2 ended. ${telemetry}\n`, stderr: "" });
    expect(end("acme/data#99")).toEqual({ exitCode: 1, stdout: "", stderr: "Lander follows no PR acme/data#99 of an agent.\n" });
    expect(world.db.query("SELECT agent_id, issue_id, reason, report, cleaned_at FROM agent_end ORDER BY agent_id").all()).toEqual([
      { agent_id: 1, issue_id: null, reason: "done", report: report.trim(), cleaned_at: null },
      { agent_id: 2, issue_id: null, reason: "done", report: report.trim(), cleaned_at: null },
    ]);
    // A done end keeps the agent, its work, its merged PR, and its checks, and no end by hand runs for it again.
    expect(world.db.query("SELECT id FROM agent ORDER BY id").all()).toEqual([{ id: 1 }, { id: 2 }]);
    expect(world.db.query("SELECT id FROM work ORDER BY id").all()).toEqual([{ id: 1 }, { id: 2 }]);
    expect(world.rows().broken).toEqual([]);
    expect(world.db.query("SELECT number, state FROM pull_request ORDER BY id").all()).toEqual([{ number: 12, state: "merged" }, { number: 13, state: "merged" }]);
    expect(world.db.query("SELECT name, state FROM check_run").all()).toEqual([{ name: "test", state: "passed" }]);
    expect(world.run("end", "#14", "--yes")).toEqual({ exitCode: 1, stdout: "", stderr: "Agent 1 ended already.\n" });
    expect(existsSync(join(world.bin, "closed"))).toBe(false);
  } finally {
    world.db.close();
    world.stop();
  }
}, 30_000);

test("lander follow-up adds an item of the agent that runs on the Issue, with the body from stdin or a file, and adds none for an empty title, an unknown Issue, and an Issue with no agent that runs", () => {
  const world = agentHome("flywheel");
  const db = openDatabase(userDatabaseFile(world.folder));
  const followUp = (reference: string, title: string, bodyFile: string, input = "", ...flags: string[]) => {
    const args = [lander, "follow-up", reference, "--title", title, "--body-file", bodyFile, ...flags];
    const result = Bun.spawnSync(args, { env: { ...process.env, HOME: world.folder, PATH: world.path }, stdin: Buffer.from(input) });
    return { exitCode: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
  };
  const refused = (reason: string) => ({ exitCode: 1, stdout: "", stderr: `${reason}\n` });
  const added = { exitCode: 0, stdout: "Lander added the follow-up to #14. The detail pane of #14 shows it after the end of its agent.\n", stderr: "" };
  try {
    db.exec("INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES (2, 1, 'github', 'acme/data', 'i15', '#15', 'A second Issue', '', 'https://github.com/acme/data/issues/15', 'open')");
    const file = join(world.folder, "open.md");
    writeFileSync(file, "The export has no test.\n");
    expect(followUp("https://github.com/acme/data/issues/14", "--json: describe the export", "-", "The guide does not describe the export.\n")).toEqual(added);
    expect(followUp("#14", "Test the export", file, "", "--action", "start")).toEqual(added);
    expect(followUp("#14", "Fix the import", "-", "The import fails.", "--action", "create")).toEqual(added);
    expect(followUp("#14", " ", "-", "The export has no test.")).toEqual(refused("The title of a follow-up cannot be empty."));
    expect(followUp("#14", "Test the export", join(world.folder, "none.md"))).toEqual(refused(`There is no file ${join(world.folder, "none.md")} for --body-file.`));
    expect(followUp("#99", "Test the export", "-", "The export has no test.")).toEqual(refused("No Issue has the key or the URL #99."));
    expect(followUp("#15", "Test the export", "-", "The export has no test.")).toEqual(refused("#15 has no agent that runs, so Lander added no follow-up."));
    db.exec("INSERT INTO agent_end (agent_id, reason, ended_at) VALUES (1, 'upgrade', 2000)");
    expect(followUp("#14", "Test the export", "-", "The export has no test.")).toEqual(refused("#14 has no agent that runs, so Lander added no follow-up."));
    expect(db.query("SELECT issue_id, agent_id, title, body, action FROM follow_up ORDER BY id").all()).toEqual([
      { issue_id: 1, agent_id: 1, title: "--json: describe the export", body: "The guide does not describe the export.", action: "create" },
      { issue_id: 1, agent_id: 1, title: "Test the export", body: "The export has no test.", action: "start" },
      { issue_id: 1, agent_id: 1, title: "Fix the import", body: "The import fails.", action: "create" },
    ]);
  } finally {
    db.close();
    world.stop();
  }
}, 30_000);
