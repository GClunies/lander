import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { connectDatabase, lacksMigration, NewerDatabase, openDatabase, openReadOnlyDatabase, openUserDatabase, userDatabaseFile, watchDatabase } from "../../../src/core/database.ts";
import schema from "../../../src/core/schema.sql" with { type: "text" };
import { recordSignal } from "../../../src/core/signal.ts";
import { scratchFolder } from "../../scratch.ts";
import { holdLock } from "../../lock.ts";

const brief = [
  "repo",
  "rung",
  "project",
  "issue",
  "blocked_by",
  "agent",
  "work",
  "pull_request",
  "check_run",
  "review",
  "thread",
  "comment",
  "deployment",
  "qa_run",
  "evidence",
  "signal",
  "delivery",
];

function tables(db: ReturnType<typeof openDatabase>) {
  return db
    .query<{ name: string; strict: number }, []>("SELECT name, strict FROM pragma_table_list WHERE schema = 'main' AND name NOT LIKE 'sqlite_%'")
    .all();
}

test("the migrations create the tables of the Brief, the promotion link, the GitHub facts of commits, the tables of the review queue, the tables of the sync with the Trackers, the end records and the history of agents, the claims of starts, the merge answers of the user, the runs of QA checks, and the follow-ups of agents, each one STRICT", () => {
  const found = tables(openDatabase(":memory:"));
  expect(found.map((t) => t.name).toSorted()).toEqual([...brief, "promotion_work", "workflow_run", "workflow_rerun", "github_deployment", "required_check", "review_candidate", "review_skip", "review_agent", "promote_yes", "review_claim", "issue_project", "option", "write", "draft", "agent_end", "agent_state", "agent_resume", "issue_claim", "takeover_claim", "merge_answer", "merge_repo_yes", "qa_check_run", "follow_up"].toSorted());
  expect(found.filter((t) => t.strict !== 1)).toEqual([]);
});

test("each column that holds the ID of another row is a foreign key, and no column holds a stage or a status, apart from the status of an Issue in its Tracker and the stage name of a history row", () => {
  const db = openDatabase(":memory:");
  const columns = tables(db).flatMap(({ name }) => {
    const foreign = new Set(db.query<{ from: string }, [string]>("SELECT \"from\" FROM pragma_foreign_key_list(?)").all(name).map((f) => f.from));
    return db
      .query<{ name: string }, [string]>("SELECT name FROM pragma_table_info(?)")
      .all(name)
      .map((column) => ({ column: `${name}.${column.name}`, reference: column.name.endsWith("_id") && column.name !== "source_id", foreign: foreign.has(column.name) }));
  });
  expect(columns.filter((c) => c.reference !== c.foreign)).toEqual([]);
  // ARCH-DATA-MODEL-003: the status of an Issue is a value of its Tracker, which no other row gives, and a history row holds the name of a
  // stage that was. No code reads either to decide a stage.
  expect(columns.filter((c) => /\.(stage|status)$/.test(c.column)).map(({ column }) => column).toSorted()).toEqual(["agent_state.stage", "issue.status"]);
});

test("the database refuses a row that names a row that does not exist", () => {
  const db = openDatabase(":memory:");
  expect(() => db.run("INSERT INTO rung (repo_id, name) VALUES (99, 'dev')")).toThrow(expect.objectContaining({ code: "SQLITE_CONSTRAINT_FOREIGNKEY" }));
});

test("a new database uses WAL on disk and keeps its memory journal in memory", () => {
  const file = openDatabase(join(scratchFolder("lander-db-"), "lander.db"));
  const memory = openDatabase(":memory:");
  expect(file.query("PRAGMA journal_mode").get()).toEqual({ journal_mode: "wal" });
  expect(memory.query("PRAGMA journal_mode").get()).toEqual({ journal_mode: "memory" });
  file.close();
  memory.close();
});

test("a second open switches a current database from delete to WAL and keeps its rows and schema version", () => {
  const path = join(scratchFolder("lander-db-"), "lander.db");
  const first = openDatabase(path);
  expect(first.query("PRAGMA journal_mode = DELETE").get()).toEqual({ journal_mode: "delete" });
  first.run("INSERT INTO repo (name) VALUES ('lander')");
  first.close();
  const second = openDatabase(path);
  expect(second.query("PRAGMA journal_mode").get()).toEqual({ journal_mode: "wal" });
  expect(second.query("SELECT name FROM repo").all()).toEqual([{ name: "lander" }]);
  expect(second.query("PRAGMA user_version").get()).toEqual({ user_version: 41 });
  expect(second.query("PRAGMA foreign_key_check").all()).toEqual([]);
  second.close();
});

test("an issue row holds its labels as a JSON array", () => {
  const db = openDatabase(":memory:");
  db.exec("INSERT INTO repo (id, name) VALUES (1, 'lander')");
  db.run(
    "INSERT INTO issue (repo_id, tracker, source, source_id, key, title, body, url, state, labels) VALUES (1, 'github', 'acme/data', 'i1', '#33', 't', '', 'u', 'open', ?)",
    [JSON.stringify(["lander", "config"])],
  );
  expect(db.query("SELECT value FROM issue, json_each(issue.labels)").all()).toEqual([{ value: "lander" }, { value: "config" }]);
  const refused = expect.objectContaining({ code: "SQLITE_CONSTRAINT_CHECK" });
  expect(() => db.run("INSERT INTO issue (repo_id, tracker, source, source_id, key, title, body, url, state, labels) VALUES (1, 'github', 'acme/data', 'i2', '#34', 't', '', 'u', 'open', 'lander')")).toThrow(refused);
  expect(() => db.run("INSERT INTO issue (repo_id, tracker, source, source_id, key, title, body, url, state, labels) VALUES (1, 'github', 'acme/data', 'i3', '#35', 't', '', 'u', 'open', '{}')")).toThrow(refused);
});

test("an agent row has its tab, its folder, and its start time, or none of them, and a session only with a tab", () => {
  const db = openDatabase(":memory:");
  db.exec("INSERT INTO repo (id, name) VALUES (1, 'lander')");
  db.run("INSERT INTO agent (repo_id, harness, session, block, folder, started_at) VALUES (1, 'flywheel', 's1', 'block:1', '/tmp/lander-14', 5)");
  db.run("INSERT INTO agent (repo_id, harness, block, folder, started_at) VALUES (1, 'openai', 'block:2', '/tmp/lander-15', 6)");
  db.run("INSERT INTO agent (repo_id, harness) VALUES (1, 'flywheel')");
  expect(db.query("SELECT session, block, folder, started_at FROM agent ORDER BY id").all()).toEqual([
    { session: "s1", block: "block:1", folder: "/tmp/lander-14", started_at: 5 },
    { session: null, block: "block:2", folder: "/tmp/lander-15", started_at: 6 },
    { session: null, block: null, folder: null, started_at: null },
  ]);
  const refused = expect.objectContaining({ code: "SQLITE_CONSTRAINT_CHECK" });
  expect(() => db.run("INSERT INTO agent (repo_id, harness, session, block) VALUES (1, 'flywheel', 's2', 'block:3')")).toThrow(refused);
  expect(() => db.run("INSERT INTO agent (repo_id, harness, session) VALUES (1, 'flywheel', 's3')")).toThrow(refused);
});

test("a review_candidate row holds its teams and its paths as JSON arrays, and a review_agent row names an agent", () => {
  const db = openDatabase(":memory:");
  const insert = (teams: string) =>
    db.run(
      "INSERT INTO review_candidate (github_repo, number, title, author, url, opened_at, mine, requested, reviewed_at, teams, paths) VALUES ('acme/data', 1, 't', 'mona', 'u', 0, 0, 0, NULL, ?, '[]')",
      [teams],
    );
  expect(() => insert("acme/data-eng")).toThrow(expect.objectContaining({ code: "SQLITE_CONSTRAINT_CHECK" }));
  insert('["acme/data-eng"]');
  expect(db.query("SELECT value FROM review_candidate, json_each(review_candidate.teams)").all()).toEqual([{ value: "acme/data-eng" }]);
  expect(() => db.run("INSERT INTO review_agent (agent_id, github_repo, number) VALUES (99, 'acme/data', 1)")).toThrow(
    expect.objectContaining({ code: "SQLITE_CONSTRAINT_FOREIGNKEY" }),
  );
});

test("a second write of the same signal changes nothing", () => {
  const db = openDatabase(":memory:");
  const signal = { source_id: "check_run:41:failed", observed_at: 1, pull_request_id: null, issue_id: null, origin: "GitHub", fact: "check `test` failed on PR 12", action: "Find out why it failed, and get it to pass", url: "https://github.com/GClunies/lander/pull/12", step: "ci" } as const;
  recordSignal(db, signal);
  const before = db.query("SELECT * FROM signal").all();
  recordSignal(db, { ...signal, observed_at: 2 });
  expect(db.query("SELECT * FROM signal").all()).toEqual(before);
  expect(before).toEqual([{ id: 1, ...signal, wait_rung_id: null, head_sha: null }]);
});

test("the database of the user is a file in the home folder, with its folder made on the first open", async () => {
  const home = scratchFolder("lander-home-");
  openUserDatabase(home).run("INSERT INTO repo (name) VALUES ('lander')");
  expect(existsSync(join(home, ".local", "share", "lander", "lander.db"))).toBe(true);
  expect(openUserDatabase(home).query("SELECT name FROM repo").all()).toEqual([{ name: "lander" }]);
});

test("the watch calls back once after each commit of another connection, and not after the watch stops", async () => {
  const home = scratchFolder("lander-home-");
  const board = openUserDatabase(home);
  const telemetry = openUserDatabase(home);
  let changes = 0;
  const versions: unknown[] = [];
  const stop = watchDatabase(board, () => changes++, () => {
    throw new Error("The database is not newer.");
  }, (read) => {
    const version = read();
    versions.push(version);
    return version;
  });
  const initial = versions.slice();
  await Bun.sleep(600);
  const idleSamples = versions.length;
  expect(changes).toBe(0);
  telemetry.run("INSERT INTO repo (name) VALUES ('lander')");
  await Bun.sleep(600);
  expect(changes).toBe(1);
  stop();
  expect(initial).toEqual([expect.any(Number)]);
  expect(idleSamples).toBeGreaterThan(1);
  expect(versions.at(-1)).not.toBe(versions[0]);
  const samples = versions.length;
  telemetry.run("INSERT INTO repo (name) VALUES ('data')");
  await Bun.sleep(600);
  expect(changes).toBe(1);
  expect(versions).toHaveLength(samples);
});

/** The schema version of the migrations of this build. */
function latestVersion(): number {
  const db = openDatabase(":memory:");
  const version = db.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version ?? 0;
  db.close();
  return version;
}

const newerMessage = (version: number, known: number) =>
  `The database has the schema version ${version}, and this build of Lander knows the schema versions up to ${known}. Run a newer build of Lander.`;

test("the watch stops after a newer build migrates the database, calls onNewer once in place of onChange, and the connection then takes no write", async () => {
  const home = scratchFolder("lander-home-");
  const board = openUserDatabase(home);
  const newer = openUserDatabase(home);
  const latest = latestVersion();
  let changes = 0;
  const errors: NewerDatabase[] = [];
  const stop = watchDatabase(board, () => changes++, (error) => errors.push(error));
  newer.exec(`PRAGMA user_version = ${latest + 1}`);
  await Bun.sleep(600);
  newer.run("INSERT INTO repo (name) VALUES ('data')");
  await Bun.sleep(600);
  stop();
  expect(changes).toBe(0);
  expect(errors.map(({ version, known, message }) => ({ version, known, message }))).toEqual([{ version: latest + 1, known: latest, message: newerMessage(latest + 1, latest) }]);
  expect(() => board.run("INSERT INTO repo (name) VALUES ('lander')")).toThrow(expect.objectContaining({ code: "SQLITE_READONLY" }));
});

test("an open and the check for a missing migration refuse a database of a newer build with both schema versions, and change nothing in the file", () => {
  const home = scratchFolder("lander-home-");
  const db = openUserDatabase(home);
  const latest = latestVersion();
  db.exec("PRAGMA journal_mode = DELETE");
  db.run("INSERT INTO repo (name) VALUES ('lander')");
  db.exec(`PRAGMA user_version = ${latest + 1}`);
  db.close();
  const file = userDatabaseFile(home);
  const before = readFileSync(file);
  for (const open of [() => openDatabase(file), () => lacksMigration(file), () => openUserDatabase(home)]) {
    expect(open).toThrow(NewerDatabase);
    expect(open).toThrow(newerMessage(latest + 1, latest));
  }
  expect(readFileSync(file).equals(before)).toBe(true);
});

test("a writer waits for another process to commit before taking the write lock", async () => {
  const home = scratchFolder("lander-home-");
  const board = openUserDatabase(home);
  expect(board.query("PRAGMA busy_timeout").get()).toEqual({ timeout: 5000 });
  const writer = await holdLock(userDatabaseFile(home), "BEGIN IMMEDIATE; INSERT INTO repo (name) VALUES ('lander')", 500);
  board.exec("BEGIN IMMEDIATE; INSERT INTO repo (name) VALUES ('data'); COMMIT");
  expect(await writer.exited).toBe(0);
  expect(board.query("SELECT name FROM repo ORDER BY id").all()).toEqual([{ name: "lander" }, { name: "data" }]);
  board.close();
});

test("a read-only connection reads a freshly opened WAL database, sees committed rows, and never checkpoints or writes", () => {
  const file = join(scratchFolder("lander-db-"), "lander.db");
  openDatabase(file).close();
  expect(existsSync(`${file}-wal`)).toBe(true);
  expect(existsSync(`${file}-shm`)).toBe(true);
  const idle = openReadOnlyDatabase(file);
  expect(idle?.query("SELECT name FROM repo").all()).toEqual([]);
  expect(() => idle?.run("INSERT INTO repo (name) VALUES ('nope')")).toThrow(expect.objectContaining({ code: "SQLITE_READONLY" }));
  idle?.close();
  expect(lacksMigration(file)).toBe(false);

  const writer = openDatabase(file);
  const reader = openReadOnlyDatabase(file);
  writer.run("INSERT INTO repo (name) VALUES ('lander')");
  expect(reader?.query("SELECT name FROM repo").all()).toEqual([{ name: "lander" }]);
  reader?.close();
  writer.close();

  // A writer that exits abruptly leaves committed frames in the WAL; read-only opens read them without checkpointing `lander.db`.
  Bun.spawnSync([
    process.execPath,
    "-e",
    `
      import { openDatabase } from ${JSON.stringify(join(import.meta.dir, "../../../src/core/database.ts"))};
      const db = openDatabase(${JSON.stringify(file)});
      db.exec("PRAGMA wal_autocheckpoint = 0");
      db.run("INSERT INTO repo (name) VALUES ('crashed')");
      process.kill(process.pid, "SIGKILL");
    `,
  ]);
  const before = readFileSync(file);
  const afterCrash = openReadOnlyDatabase(file);
  expect(afterCrash?.query("SELECT name FROM repo ORDER BY id").all()).toEqual([{ name: "lander" }, { name: "crashed" }]);
  afterCrash?.close();
  expect(lacksMigration(file)).toBe(false);
  expect(readFileSync(file).equals(before)).toBe(true);
});

test("processes that open a current delete-mode database at the same time all switch to WAL without SQLITE_BUSY", async () => {
  const file = join(scratchFolder("lander-db-"), "lander.db");
  const initial = openDatabase(file);
  expect(initial.query("PRAGMA journal_mode = DELETE").get()).toEqual({ journal_mode: "delete" });
  initial.run("INSERT INTO repo (name) VALUES ('lander')");
  initial.close();
  const script = `
    import { readSync } from "node:fs";
    import { openDatabase } from ${JSON.stringify(join(import.meta.dir, "../../../src/core/database.ts"))};
    console.log("ready");
    readSync(0, Buffer.alloc(1));
    const db = openDatabase(${JSON.stringify(file)});
    db.close();
  `;
  const openers = [0, 1, 2].map(() => Bun.spawn([process.execPath, "-e", script], { stdin: "pipe", stdout: "pipe", stderr: "pipe" }));
  await Promise.all(openers.map((opener) => opener.stdout.getReader().read()));
  for (const opener of openers) {
    opener.stdin.write("\n");
    opener.stdin.end();
  }
  const results = await Promise.all(openers.map(async (opener) => ({ code: await opener.exited, stderr: await new Response(opener.stderr).text() })));
  expect(results.map(({ code }) => code), results.map(({ stderr }) => stderr).join("\n")).toEqual([0, 0, 0]);
  const db = openReadOnlyDatabase(file);
  expect(db?.query("PRAGMA journal_mode").get()).toEqual({ journal_mode: "wal" });
  expect(db?.query("SELECT name FROM repo").all()).toEqual([{ name: "lander" }]);
  db?.close();
});

test("a read transaction keeps its snapshot while a writer commits without waiting", () => {
  const file = join(scratchFolder("lander-db-"), "lander.db");
  const reader = openDatabase(file);
  const writer = openDatabase(file);
  const repos = reader.query("SELECT name FROM repo");
  reader.exec("BEGIN");
  expect(repos.all()).toEqual([]);
  writer.exec("PRAGMA busy_timeout = 0; BEGIN IMMEDIATE; INSERT INTO repo (name) VALUES ('lander'); COMMIT");
  expect(repos.all()).toEqual([]);
  reader.exec("COMMIT");
  expect(repos.all()).toEqual([{ name: "lander" }]);
  reader.close();
  writer.close();
});

/** Makes a database file at version 12, which has migrations still to run. */
function databaseOfVersion12() {
  const file = join(scratchFolder("lander-db-"), "lander.db");
  const old = connectDatabase(file);
  old.exec(schema.slice(0, schema.indexOf("PRAGMA user_version = 12;\n") + "PRAGMA user_version = 12;\n".length));
  old.close();
  return file;
}

/**
 * Starts a process that opens the database file. The process prints a line after its first read of `PRAGMA user_version`, which takes no
 * lock, and waits for a line on stdin before it goes on. The promise gives the process when it has printed the line.
 */
async function pausedOpener(file: string) {
  const open = `
    import { Database } from "bun:sqlite";
    import { readSync } from "node:fs";
    import { openDatabase } from ${JSON.stringify(join(import.meta.dir, "../../../src/core/database.ts"))};
    const query = Database.prototype.query;
    let paused = false;
    Database.prototype.query = function (sql) {
      const statement = query.call(this, sql);
      if (sql !== "PRAGMA user_version") return statement;
      const get = statement.get;
      statement.get = function () {
        const row = get.call(this);
        if (!paused) (paused = true, console.log("read the version"), readSync(0, Buffer.alloc(1)));
        return row;
      };
      return statement;
    };
    openDatabase(${JSON.stringify(file)});
  `;
  const opener = Bun.spawn([process.execPath, "-e", open], { stdin: "pipe", stdout: "pipe", stderr: "pipe" });
  await opener.stdout.getReader().read();
  return {
    goOn: () => (opener.stdin.write("\n"), opener.stdin.end()),
    result: async () => ({ code: await opener.exited, stderr: await new Response(opener.stderr).text() }),
  };
}

test("two processes that open a database of an old version at the same time both open it, and each migration runs once", async () => {
  const file = databaseOfVersion12();
  const openers = await Promise.all([pausedOpener(file), pausedOpener(file)]);
  for (const opener of openers) opener.goOn();
  const results = await Promise.all(openers.map((opener) => opener.result()));
  expect(results.map(({ code }) => code), results.map(({ stderr }) => stderr).join("\n")).toEqual([0, 0]);
  const db = connectDatabase(file);
  const latest = openDatabase(":memory:");
  expect(db.query("PRAGMA user_version").get()).toEqual(latest.query("PRAGMA user_version").get());
  expect(db.query("PRAGMA foreign_key_check").all()).toEqual([]);
  latest.close();
  db.close();
});

test("a process that finds the migrations done under the write lock opens the database while another process reads", async () => {
  const file = databaseOfVersion12();
  const opener = await pausedOpener(file);
  const db = openDatabase(file);
  db.exec("BEGIN");
  db.query("SELECT count(*) FROM repo").get();
  opener.goOn();
  const { code, stderr } = await opener.result();
  db.exec("COMMIT");
  expect(code, stderr).toBe(0);
  db.close();
}, 10_000);

test("a process that waits for the write lock while a newer build migrates the database refuses it, and changes nothing in the file", async () => {
  const file = databaseOfVersion12();
  const opener = await pausedOpener(file);
  const newer = connectDatabase(file);
  newer.exec(`PRAGMA user_version = ${latestVersion() + 1}`);
  newer.close();
  const before = readFileSync(file);
  opener.goOn();
  const { code, stderr } = await opener.result();
  expect(code).toBe(1);
  expect(stderr).toContain(newerMessage(latestVersion() + 1, latestVersion()));
  expect(readFileSync(file).equals(before)).toBe(true);
});
