import type { Database } from "bun:sqlite";
import { findIssue } from "../agent.ts";
import type { Config } from "../config/load.ts";
import { checkPhrase, type CommandEnd, readWorkRows, type RungName } from "../rows.ts";
import { recordSignal } from "../signal.ts";
import { type Climb, stage } from "../stage.ts";

/** One command that the QA ran, and its output. */
export type Evidence = { command: string; output: string };

/** The QA report of an agent: the Issue by its key or its URL, the rung, the result, and one or more items of evidence. */
export type QaReport = { reference: string; rung: RungName; result: "pass" | "fail"; evidence: readonly [Evidence, ...Evidence[]] };

type Repo = Config["repos"][number];
/** The Repos of the config, each with the QA check of each of its rungs. */
type QaRepos = readonly (Pick<Repo, "name"> & { rungs: readonly Pick<Repo["rungs"][number], "name" | "qa_check">[] })[];

/**
 * Writes one `qa_run` row for the merge commit that is live on the rung, and one `evidence` row for each command. Lander takes the
 * report only for an Issue of the Repos, and only while the stage of the Issue is QA on that rung: a `deployment` row puts the merge
 * commit there, and the commit has no QA report there yet. Each other report throws the reason. The row keeps the `qa_check` that the
 * rung names in the Repos now, so a later change of the config does not change what the report needs. `reportedAt` is the time of the
 * report. It gives the key of the Issue and the commit.
 */
export function recordQaReport(
  db: Database,
  { reference, rung, result, evidence }: QaReport,
  repos: QaRepos,
  reportedAt: number,
): { key: string; commit: string } {
  const issue = findIssue(db, reference, repos);
  const work = db.query<{ id: number }, [number]>("SELECT id FROM work WHERE issue_id = ?").get(issue.id);
  if (work === null) throw new Error(`No agent has the Issue ${issue.key}, so no merge commit of it is live on ${rung}.`);
  const now = stage(readWorkRows(db, work.id));
  if (now.kind !== "qa" || now.rung !== rung) {
    throw new Error(`Lander takes a QA report for ${rung} only while the merge commit of ${issue.key} is live there and has no report. ${issue.key} is now: ${now.reason}.`);
  }
  const { climb } = now;
  const qaCheck = repos.find(({ name }) => name === issue.repo)?.rungs.find(({ name }) => name === rung)?.qa_check ?? null;
  db.transaction(() => {
    const { lastInsertRowid } = db
      .query<never, [number, number, string, QaReport["result"], string | null, number]>(
        "INSERT INTO qa_run (work_id, rung_id, commit_sha, result, qa_check, reported_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(work.id, climb.rung.id, climb.commit, result, qaCheck, reportedAt);
    const insert = db.query<never, [number, string, string]>("INSERT INTO evidence (qa_run_id, command, output) VALUES (?, ?, ?)");
    for (const { command, output } of evidence) insert.run(Number(lastInsertRowid), command, output);
  }).immediate();
  return { key: issue.key, commit: climb.commit };
}

/** The QA check of a passing QA report that waits for its run: the ID of the `qa_run` row, the climb of the report, and the PR of the merge commit. */
type QaCheck = { qa_run_id: number; climb: Climb; pullRequest: { number: number; url: string } };

/**
 * Writes the one `qa_check_run` row of the report, with how its QA check ended at the time `ranAt`, and the fact for the agent. A second
 * write for the same report changes nothing, so a QA check never runs twice.
 */
export function recordQaCheck(db: Database, { qa_run_id, climb, pullRequest }: QaCheck, end: CommandEnd, ranAt: number): void {
  const { changes } = db
    .query<never, [number, number | null, CommandEnd["failure"], number]>("INSERT INTO qa_check_run (qa_run_id, exit_code, failure, ran_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING")
    .run(qa_run_id, end.exit_code, end.failure, ranAt);
  if (changes === 0) return;
  recordSignal(db, {
    source_id: `qa_check:${qa_run_id}`,
    observed_at: ranAt,
    pull_request_id: climb.pull_request_id,
    issue_id: null,
    origin: "Lander",
    fact: `the QA check ${checkPhrase(end, climb.rung.name)} for the merge commit ${climb.commit.slice(0, 7)} of PR ${pullRequest.number}`,
    action: end.exit_code === 0 ? "Nothing now: the next rung or the end of the work follows" : "Find the cause, and open a fix PR",
    url: pullRequest.url,
    step: "qa",
  });
}
