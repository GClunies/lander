import { Database } from "bun:sqlite";
import schema from "./schema.sql" with { type: "text" };

export function openDatabase(path: string): Database {
  const db = new Database(path, { strict: true });
  db.exec("PRAGMA foreign_keys = ON");
  const version = db.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version ?? 0;
  if (version === 0) {
    db.transaction(() => {
      db.exec(schema);
      db.exec("PRAGMA user_version = 1");
    })();
  }
  return db;
}
