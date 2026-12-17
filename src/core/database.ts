import { Database } from "bun:sqlite";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import schema from "./schema.sql" with { type: "text" };

/** The migrations of schema.sql, in order. Each one ends with the line that raises `PRAGMA user_version` to its number. */
const migrations = schema.split(/(?<=^PRAGMA user_version = \d+;\n)/m);

/**
 * Opens a connection to the database file, and runs no migration. Each connection of Lander opens here, so each one has the busy timeout:
 * the board reads the file while telemetry writes it, and a read, a write, and a commit wait for the lock of another connection to end.
 */
export function connectDatabase(path: string): Database {
  const db = new Database(path, { strict: true });
  db.exec("PRAGMA busy_timeout = 5000");
  return db;
}

/** The next migration that the database does not have yet, or undefined when it has each one. */
function nextMigration(db: Database): string | undefined {
  return migrations[db.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version ?? 0];
}

/** Whether the database file exists and does not have each migration of this build yet. Reads the file, and runs no migration. */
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
 * Opens the database, and runs each migration that the database does not have yet. A migration can rebuild a table that other tables
 * reference, and SQLite drops such a table only with the foreign keys off. So each migration runs with the foreign keys off, and it
 * commits only when `PRAGMA foreign_key_check` finds no row that names a row that does not exist. Then the foreign keys are on.
 * Each migration runs in its own immediate transaction, and that transaction reads `PRAGMA user_version` again under the write lock to
 * pick the migration. So when two processes open the database at the same time, the one that waits for the lock sees the version that the
 * other one committed, and runs only the migrations that are still missing. The commit of a write lock waits for each read of another
 * process to end, and a rollback does not. So a database with no missing migration opens with no write lock, and a transaction that finds
 * no missing migration under the lock rolls back.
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

/** Calls `onChange` after each commit of another connection to the database, for example a write of telemetry. The returned function stops the watch. */
export function watchDatabase(db: Database, onChange: () => void): () => void {
  const version = db.query<{ data_version: number }, []>("PRAGMA data_version");
  let seen = version.get()?.data_version;
  const timer = setInterval(() => {
    const now = version.get()?.data_version;
    if (now === seen) return;
    seen = now;
    onChange();
  }, 250);
  return () => clearInterval(timer);
}
