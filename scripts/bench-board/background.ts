import { connectDatabase } from "../../src/core/database.ts";

export const scrollTag = "[scroll]";

// A full reload can block the board's event loop for seconds. Use a separate clock and keep the row count fixed.
if (import.meta.main) {
  const db = connectDatabase(process.argv[2]!);
  const tick = db.query("UPDATE check_run SET state = CASE state WHEN 'running' THEN 'passed' ELSE 'running' END WHERE id = 1");
  let markIssue: number | undefined;
  process.on("message", (id) => {
    if (typeof id === "number") markIssue = id;
  });
  const timer = setInterval(() => {
    if (markIssue !== undefined) {
      db.run("UPDATE issue SET title = ? || ' ' || title WHERE id = ?", [scrollTag, markIssue]);
      markIssue = undefined;
    } else tick.run();
    process.send!("commit");
  }, Number(process.argv[3]));
  process.on("disconnect", () => {
    clearInterval(timer);
    db.close();
  });
  process.send!("ready");
}

/** Start a timed SQLite writer, reporting each commit. Disposal waits for shutdown and rejects on failure. */
export async function startConcurrentWriter(dbPath: string, intervalMs: number) {
  const ready = Promise.withResolvers<void>();
  let commits = 0;
  const child = Bun.spawn([process.execPath, import.meta.path, dbPath, String(intervalMs)], {
    ipc(message) {
      if (message === "ready") ready.resolve();
      if (message === "commit") commits++;
    },
    onExit: () => ready.reject(new Error("The background writer stopped before the benchmark started.")),
    stderr: "inherit",
  });
  await ready.promise;
  return {
    commitCount: () => commits,
    markNextCommit: (issueId: number) => child.send(issueId),
    async [Symbol.asyncDispose]() {
      child.disconnect();
      if (await child.exited !== 0) throw new Error("The background writer failed.");
    },
  };
}
