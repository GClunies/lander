import { Database, SQLiteError } from "bun:sqlite";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import schema from "./schema.sql" with { type: "text" };

/** The migrations of schema.sql, in order. Each one ends with the line that raises `PRAGMA user_version` to its number. */
const migrations = schema.split(/(?<=^PRAGMA user_version = \d+;\n)/m);

/**
 * Opens a connection, read-only when `readonly` is true, without running migrations or changing the journal mode.
 * Each connection has a five-second busy timeout because even in WAL mode only one writer can hold the write lock at a time.
 */
export function connectDatabase(path: string, readonly = false): Database {
  const db = new Database(path, { strict: true, readonly });
  db.exec("PRAGMA busy_timeout = 5000");
  return db;
}

/** The error of a database whose schema version is newer than each migration of this build, because a newer build of Lander migrated it. */
export class NewerDatabase extends Error {
  constructor(
    /** The `PRAGMA user_version` of the database. */
    readonly version: number,
    /** The newest schema version that this build knows: the count of its migrations. */
    readonly known: number,
  ) {
    super(`The database has the schema version ${version}, and this build of Lander knows the schema versions up to ${known}. Run a newer build of Lander.`);
  }
}

/** The schema version of the database, `PRAGMA user_version`. Throws `NewerDatabase` for a version that this build does not know, so no SQL of this build runs on that schema. */
function knownVersion(db: Database): number {
  const version = db.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version ?? 0;
  if (version > migrations.length) throw new NewerDatabase(version, migrations.length);
  return version;
}

/** The next migration that the database does not have yet, or undefined when it has each one. Throws `NewerDatabase` for a database of a newer build. */
function nextMigration(db: Database): string | undefined {
  return migrations[knownVersion(db)];
}

/**
 * Whether the database file exists and does not have each migration of this build yet. Reads the file, and runs no migration. Throws
 * `NewerDatabase` when a newer build migrated the file.
 */
export function lacksMigration(path: string): boolean {
  if (!existsSync(path)) return false;
  const db = connectDatabase(path, true);
  try {
    return nextMigration(db) !== undefined;
  } finally {
    db.close();
  }
}

/**
 * Opens the database file read-only, and runs no migration, when the file exists and has the schema version of this build, so each query
 * of this build runs on the schema that it knows. Gives undefined for a missing file, for a file that lacks a migration of this build, and
 * for a file of a newer build. The caller closes the connection.
 */
export function openReadOnlyDatabase(path: string): Database | undefined {
  if (!existsSync(path)) return undefined;
  const db = connectDatabase(path, true);
  if (db.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version === migrations.length) return db;
  db.close();
  return undefined;
}

/**
 * Switches a file-backed database to WAL mode. When processes open a legacy `delete`-mode database at the same time, SQLite refuses the
 * lock upgrade with `SQLITE_BUSY` without waiting for `busy_timeout`, so this retries until WAL is active or the timeout expires. A read
 * after the switch initializes the `-wal` and `-shm` sidecars so later native read-only opens succeed without writing.
 */
function enableWal(db: Database): void {
  const mode = db.query<{ journal_mode: string }, []>("PRAGMA journal_mode");
  const deadline = Date.now() + 5000;
  for (;;) {
    try {
      const current = mode.get()?.journal_mode;
      if (current === "wal" || current === "memory") break;
      if (db.query<{ journal_mode: string }, []>("PRAGMA journal_mode = WAL").get()?.journal_mode === "wal") break;
    } catch (error) {
      if (!(error instanceof SQLiteError && error.code === "SQLITE_BUSY") || Date.now() >= deadline) throw error;
    }
    if (Date.now() >= deadline) throw new Error("Timed out switching the database to WAL mode.");
    Bun.sleepSync(10);
  }
  db.query("PRAGMA user_version").get();
}

/**
 * Opens the database and runs each missing migration in its own immediate transaction. Each transaction checks the schema version
 * again under the write lock in case another process migrated the file while this one waited. Migrations can rebuild referenced
 * tables with foreign keys off, so each must pass `PRAGMA foreign_key_check` before it commits.
 *
 * A newer schema throws `NewerDatabase` before this build changes the file, including its journal mode. Once the schema is current,
 * file databases use WAL so telemetry can commit while the board reads. In-memory databases keep their memory journal.
 * The returned connection enforces foreign keys. The caller closes it.
 */
export function openDatabase(path: string): Database {
  const db = connectDatabase(path);
  const next = () => nextMigration(db);
  const broken = db.query<{ table: string; parent: string }, []>("PRAGMA foreign_key_check");
  while (next() !== undefined) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const migration = next();
      if (migration === undefined) break;
      db.exec(migration);
      const rows = broken.all();
      if (rows.length > 0) throw new Error(`A migration left ${rows.length} rows that name a row that does not exist, for example in ${rows[0]?.table}.`);
      db.exec("COMMIT");
    } finally {
      if (db.inTransaction) db.exec("ROLLBACK");
    }
  }
  enableWal(db);
  db.exec("PRAGMA foreign_keys = ON");
  return db;
}

/** The folder of the data of Lander in the home folder: the database, and the worktree of each agent. */
export function dataFolder(home: string): string {
  return join(home, ".local", "share", "lander");
}

/** The database file of the user, `lander.db` in the data folder. */
export function userDatabaseFile(home: string): string {
  return join(dataFolder(home), "lander.db");
}

/** Opens the database of the user. The first open makes the file and its folder. */
export function openUserDatabase(home: string): Database {
  const file = userDatabaseFile(home);
  mkdirSync(dirname(file), { recursive: true });
  return openDatabase(file);
}

/**
 * Calls `onChange` after each commit of another connection to the database, for example a write of telemetry. The returned function stops
 * the watch. When a commit of a newer build of Lander migrates the database, the watch stops, the connection takes no more writes, so no
 * write of this process commits on a schema that it does not know, and `onNewer` gets the error in place of `onChange`.
 * `measureVersion` wraps the initial read of `data_version` and each poll, and must return the result of the read.
 */
export function watchDatabase(
  db: Database,
  onChange: () => void,
  onNewer: (error: NewerDatabase) => void,
  measureVersion: <T>(read: () => T) => T = (read) => read(),
): () => void {
  const version = db.query<{ data_version: number }, []>("PRAGMA data_version");
  const read = () => version.get()?.data_version;
  let seen = measureVersion(read);
  const timer = setInterval(() => {
    const now = measureVersion(read);
    if (now === seen) return;
    seen = now;
    try {
      knownVersion(db);
    } catch (error) {
      if (!(error instanceof NewerDatabase)) throw error;
      clearInterval(timer);
      db.exec("PRAGMA query_only = ON");
      onNewer(error);
      return;
    }
    onChange();
  }, 250);
  return () => clearInterval(timer);
}
