import type { Database } from "bun:sqlite";

/** A pending write as telemetry reads it. */
type Pending = { id: number; field: string; kind: string; value: string };

/** What telemetry does with a pending write: settles it with an outcome, and for a create, first writes the row of the new Issue. */
export type Settle = (db: Database, write: Pending) => { outcome: "done" } | { outcome: "skipped" | "failed"; reason: string };

export const done: Settle = () => ({ outcome: "done" });

/** Settles each pending write with `settle` while the command runs, as telemetry does, and gives when the command exits. */
export async function settleWhile(db: Database, run: Bun.Subprocess, settle: Settle): Promise<void> {
  while (run.exitCode === null) {
    for (const write of db.query<Pending, []>("SELECT id, field, kind, value FROM write WHERE outcome IS NULL").all()) {
      const settled = settle(db, write);
      db.query("UPDATE write SET outcome = ?, reason = ?, settled_at = 1 WHERE id = ?").run(settled.outcome, "reason" in settled ? settled.reason : null, write.id);
    }
    await Bun.sleep(25);
  }
}
