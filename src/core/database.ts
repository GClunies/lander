import { Database } from "bun:sqlite";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import schema from "./schema.sql" with { type: "text" };

/** The migrations of schema.sql, in order. Each one ends with the line that raises `PRAGMA user_version` to its number. */
const migrations = schema.split(/(?<=^PRAGMA user_version = \d+;\n)/m);

/**
 * Opens a connection to the database file, read-only when `readonly` is true, and runs no migration. Each connection of Lander opens
 * here, so each one has the busy timeout: the board reads the file while telemetry writes it, and a read, a write, and a commit wait for
 * the lock of another connection to end.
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
  const db = connectDatabase(path);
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
 * Opens the database, and runs each migration that the database does not have yet. A migration can rebuild a table that other tables
 * reference, and SQLite drops such a table only with the foreign keys off. So each migration runs with the foreign keys off, and it
 * commits only when `PRAGMA foreign_key_check` finds no row that names a row that does not exist. Then the foreign keys are on.
 * Each migration runs in its own immediate transaction, and that transaction reads `PRAGMA user_version` again under the write lock to
 * pick the migration. So when two processes open the database at the same time, the one that waits for the lock sees the version that the
 * other one committed, and runs only the migrations that are still missing. The commit of a write lock waits for each read of another
 * process to end, and a rollback does not. So a database with no missing migration opens with no write lock, and a transaction that finds
 * no missing migration under the lock rolls back. A database of a newer build throws `NewerDatabase` before any write, also when the other
 * process that this one waits for is a newer build, and then the transaction rolls back.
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
 */
export function watchDatabase(db: Database, onChange: () => void, onNewer: (error: NewerDatabase) => void): () => void {
  const version = db.query<{ data_version: number }, []>("PRAGMA data_version");
  let seen = version.get()?.data_version;
  const timer = setInterval(() => {
    const now = version.get()?.data_version;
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
