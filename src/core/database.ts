import { Database } from "bun:sqlite";
import schema from "./schema.sql" with { type: "text" };

/** The migrations of schema.sql, in order. Each one ends with the line that raises `PRAGMA user_version` to its number. */
const migrations = schema.split(/(?<=^PRAGMA user_version = \d+;\n)/m);

/** Opens the database, and runs each migration that the database does not have yet. */
export function openDatabase(path: string): Database {
  const db = new Database(path, { strict: true });
  db.exec("PRAGMA foreign_keys = ON");
  const version = db.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version ?? 0;
  for (const migration of migrations.slice(version)) db.transaction(() => db.exec(migration))();
  return db;
}
