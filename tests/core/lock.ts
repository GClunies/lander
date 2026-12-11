import { openDatabase } from "../../src/core/database.ts";

/**
 * Starts a process that opens the database file as Lander does, with its busy timeout, runs `sql` to take a lock, for example `BEGIN IMMEDIATE` as the claim of a second
 * telemetry process does, and commits after `ms` milliseconds. The promise gives the process when it holds the lock. The process exits
 * with 0 when its commit succeeds.
 */
export async function holdLock(file: string, sql: string, ms: number) {
  const holder = Bun.spawn([process.execPath, import.meta.path, file, sql, String(ms)], { stdout: "pipe" });
  await holder.stdout.getReader().read();
  return holder;
}

if (import.meta.main) {
  const [file = "", sql = "", ms = "0"] = Bun.argv.slice(2);
  const db = openDatabase(file);
  db.exec(sql);
  console.log("locked");
  await Bun.sleep(Number(ms));
  db.exec("COMMIT");
}
