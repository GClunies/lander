import type { Database } from "bun:sqlite";
import { type ConfigRepos, findIssue } from "./agent.ts";
import { readWorkRows, type RungName } from "./rows.ts";
import { stage } from "./stage.ts";

/** One command that the QA ran, and its output. */
export type Evidence = { command: string; output: string };

/** The QA report of an agent: the Issue by its key or its URL, the rung, the result, and one or more items of evidence. */
export type QaReport = { reference: string; rung: RungName; result: "pass" | "fail"; evidence: readonly [Evidence, ...Evidence[]] };

/**
 * Writes one `qa_run` row for the merge commit that is live on the rung, and one `evidence` row for each command. Lander takes the
 * report only for an Issue of the Repos, and only while the stage of the Issue is QA on that rung: a `deployment` row puts the merge
 * commit there, and the commit has no QA report there yet. Each other report throws the reason. `reportedAt` is the time of the report.
 * It gives the key of the Issue and the commit.
 */
export function recordQaReport(db: Database, { reference, rung, result, evidence }: QaReport, repos: ConfigRepos, reportedAt: number): { key: string; commit: string } {
  const issue = findIssue(db, reference, repos);
  const work = db.query<{ id: number }, [number]>("SELECT id FROM work WHERE issue_id = ?").get(issue.id);
  if (work === null) throw new Error(`No agent has the Issue ${issue.key}, so no merge commit of it is live on ${rung}.`);
  const now = stage(readWorkRows(db, work.id));
  if (now.kind !== "qa" || now.rung !== rung) {
    throw new Error(`Lander takes a QA report for ${rung} only while the merge commit of ${issue.key} is live there and has no report. ${issue.key} is now: ${now.reason}.`);
  }
  const { climb } = now;
  db.transaction(() => {
    const { lastInsertRowid } = db
      .query<never, [number, number, string, QaReport["result"], number]>("INSERT INTO qa_run (work_id, rung_id, commit_sha, result, reported_at) VALUES (?, ?, ?, ?, ?)")
      .run(work.id, climb.rung.id, climb.commit, result, reportedAt);
    const insert = db.query<never, [number, string, string]>("INSERT INTO evidence (qa_run_id, command, output) VALUES (?, ?, ?)");
    for (const { command, output } of evidence) insert.run(Number(lastInsertRowid), command, output);
  }).immediate();
  return { key: issue.key, commit: climb.commit };
}
