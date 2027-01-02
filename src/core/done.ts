import type { Database } from "bun:sqlite";
import { type ConfigRepos, repoNames } from "./config/load.ts";
import type { Evidence } from "./rungs/qa.ts";
import { type CiState, type CommandEnd, type PullRequestRow, readWorkRows, rungNames, type RungName } from "./rows.ts";
import { pullSourceId, recordSignal } from "./signal.ts";
import { type FinalStage, isFinal, newestPullRequest, stage } from "./stage.ts";

/** A row of work with the first Issue URL of its agent, in the same order as the first prompt. */
type RunningWork = { id: number; key: string | null; issue_url: string | null; count: number };

/** The final stage of a done Issue or request, and its newest PR, which merged. */
type Done = { stage: FinalStage; merged: Extract<PullRequestRow, { state: "merged" }> & { github_repo: string } };

/** The final stage of the row of `work` with the ID, and its newest PR, or undefined while the Issue or request is not done. */
function doneOf(db: Database, workId: number): Done | undefined {
  const rows = readWorkRows(db, workId);
  const result = stage(rows);
  const merged = newestPullRequest(rows.pullRequests);
  if (!isFinal(result) || merged?.state !== "merged") return undefined;
  const github = db.query<{ github_repo: string }, [number]>("SELECT github_repo FROM pull_request WHERE id = ?").get(merged.id);
  if (github === null) throw new Error(`No PR has the ID ${merged.id}.`);
  return { stage: result, merged: { ...merged, github_repo: github.github_repo } };
}

/**
 * Writes the done fact of each Issue or request of an agent that has not ended and whose stage is final: it names the Issue or request, its
 * merged PR, and why the stage is final, for example `#14 is done: PR 12 merged, and the Repo has no QA rungs` or `#14 is landed: PR 12
 * merged, and QA passed on prod`. The merge commit is part of the source ID, so each poll writes the fact one time, and a fix PR that lands
 * again gives a new fact. The fact belongs to the merged PR, so it comes after the fact of the merge.
 */
export function recordDoneFacts(db: Database, now: () => number): void {
  const work = db
    .query<RunningWork, []>(
      `SELECT work.id, issue.key, first_value(issue.url) OVER (PARTITION BY work.agent_id ORDER BY work.id) AS issue_url,
        count(*) OVER (PARTITION BY work.agent_id) AS count FROM work LEFT JOIN issue ON issue.id = work.issue_id
      WHERE NOT EXISTS (SELECT 1 FROM agent_end WHERE agent_end.agent_id = work.agent_id) ORDER BY work.id`,
    )
    .all();
  for (const { id, key, issue_url, count } of work) {
    const done = doneOf(db, id);
    if (done === undefined) continue;
    const { stage: result, merged } = done;
    const why = result.kind === "landed" ? `PR ${merged.number} merged, and ${result.reason}` : `PR ${merged.number} ${result.reason}`;
    const url = `https://github.com/${merged.github_repo}/pull/${merged.number}`;
    recordSignal(db, {
      source_id: `done:${id}:${merged.merge_sha}`,
      observed_at: now(),
      pull_request_id: merged.id,
      issue_id: null,
      origin: "Lander",
      fact: `${key ?? "The request"} is ${result.kind === "landed" ? "landed" : "done"}: ${why}`,
      action: `${count > 1 ? "When every Issue is done, run" : "Run"} the after-merge steps, write the closing report, and end with \`lander end ${issue_url ?? url}\`, as the first prompt says`,
      url,
      step: "done",
    });
  }
}

/** The run of the QA check of a QA report: the command that the rung named at the time of the report, how it ended, and when telemetry ran it. */
type QaCheckRun = CommandEnd & { command: string; ran_at: number };

/**
 * The QA report of a merge commit on one rung, with the evidence of each command that the QA ran, in the order of the report, and the run of
 * its QA check, or null when the rung named no QA check.
 */
type RungReport = { name: RungName; live: boolean; qa: { result: "pass" | "fail"; reported_at: number; evidence: Evidence[]; check: QaCheckRun | null } };

/**
 * One done Issue or request, as `lander landed` shows it. Each fact is of the merge commit of the newest PR: its check runs and workflow
 * runs, with empty lists when telemetry saw no CI of that commit, and for each rung of the Repo in the order of the climb whether telemetry
 * saw the commit live there and the QA report of this Issue or request for it. The time is the QA report on the last rung for a landed Issue or
 * request, with that rung, and the time that telemetry saw the merge in a Repo with no QA rungs, which has no rungs. Times are milliseconds
 * since the Unix epoch.
 */
export type DoneRecord = Subject & {
  repo: string;
  stage: FinalStage;
  time: { kind: "qa-report"; rung: RungName; at: number } | { kind: "merge-observed"; at: number };
  pull_request: { github_repo: string; number: number; url: string };
  merge_sha: string;
  ci: { checks: { name: string; state: CiState }[]; workflows: { workflow: string; state: CiState }[] };
  rungs: RungReport[];
};

/** The Issue of a row of `work`, with its key, its title, and its URL, or its request. */
type Subject = { issue: { key: string; title: string; url: string }; request: null } | { issue: null; request: string };

/** A range of time in milliseconds since the Unix epoch, from `from` up to `to`, which is not in the range. */
export type TimeRange = { from: number; to: number };

/** A row of `work` of a Repo, with its request, or with the key, the title, and the URL of its Issue. */
type WorkOfRepo = { id: number; repo: string } & ({ request: null; key: string; title: string; url: string } | { request: string; key: null; title: null; url: null });

/** A QA report of the merge commit on one rung, before its evidence: the ID of its row, whether telemetry saw the commit live there, and the run of its QA check. */
type QaReport = { id: number; name: RungName; live: 0 | 1; result: "pass" | "fail"; reported_at: number; check: QaCheckRun | null };

/** A QA report as SQLite gives it, with the columns of the run of its QA check, which are null when the check has not run. */
type QaReportRow = Omit<QaReport, "check"> & { qa_check: string | null; exit_code: number | null; failure: CommandEnd["failure"]; ran_at: number | null };

/**
 * The run of the QA check of the report, or null when the rung named no QA check. A done climb has a run of each QA check that it names, and
 * a `qa_check_run` row has an exit code or a failure, never both.
 */
function checkRunOf({ qa_check, exit_code, failure, ran_at }: QaReportRow): QaCheckRun | null {
  if (qa_check === null || ran_at === null) return null;
  return exit_code !== null ? { command: qa_check, exit_code, failure: null, ran_at } : failure !== null ? { command: qa_check, exit_code: null, failure, ran_at } : null;
}

/** A done Issue or request, with the QA reports of its merge commit in the order of the climb, and the time that the record shows. */
type Dated = { done: Done; reports: QaReport[]; time: DoneRecord["time"] };

/** The time that telemetry saw the merge of the PR. Telemetry writes the signal of the merge with the row of the merge, so a merged PR has it. */
function mergeObservedAt(db: Database, { github_repo, number, merge_sha }: Done["merged"]): number {
  const merge = db.query<{ observed_at: number }, [string]>("SELECT observed_at FROM signal WHERE source_id = ?").get(pullSourceId(github_repo, number, "merged", merge_sha));
  if (merge === null) throw new Error(`The merged PR ${number} has no signal of its merge.`);
  return merge.observed_at;
}

/**
 * The row of `work` with its time, or undefined while it is not done. A done climb has a QA report of its merge commit for this Issue or request
 * on each rung of the Repo, and the report on the last rung gives the time. A Repo with no QA rungs has no report, and the merge gives the time.
 */
function datedOf(db: Database, workId: number): Dated | undefined {
  const done = doneOf(db, workId);
  if (done === undefined) return undefined;
  const reports = db
    .query<QaReportRow, [number, string]>(
      `SELECT qa_run.id, rung.name, qa_run.result, qa_run.reported_at, qa_run.qa_check, qa_check_run.exit_code, qa_check_run.failure, qa_check_run.ran_at,
        EXISTS (SELECT 1 FROM deployment WHERE deployment.rung_id = rung.id AND deployment.commit_sha = qa_run.commit_sha) AS live
      FROM qa_run JOIN rung ON rung.id = qa_run.rung_id LEFT JOIN qa_check_run ON qa_check_run.qa_run_id = qa_run.id WHERE qa_run.work_id = ? AND qa_run.commit_sha = ?`,
    )
    .all(workId, done.merged.merge_sha)
    .map((row) => ({ id: row.id, name: row.name, live: row.live, result: row.result, reported_at: row.reported_at, check: checkRunOf(row) }))
    .toSorted((a, b) => rungNames.indexOf(a.name) - rungNames.indexOf(b.name));
  const last = reports.at(-1);
  const time: Dated["time"] = last === undefined ? { kind: "merge-observed", at: mergeObservedAt(db, done.merged) } : { kind: "qa-report", rung: last.name, at: last.reported_at };
  return { done, reports, time };
}

/**
 * The time when the Issue or request of the row of `work` was done, the one time of a done Issue or request that `lander landed` and
 * `lander metrics` show: its QA report on the last rung, or the time that telemetry saw the merge in a Repo with no QA rungs. Undefined
 * while it is not done.
 */
export function doneAt(db: Database, workId: number): number | undefined {
  return datedOf(db, workId)?.time.at;
}

/** The record of a done Issue or request, with the evidence of its QA reports and the CI of its merge commit. */
function recordOf(db: Database, { work, done: { stage: final, merged }, reports, time }: Dated & { work: WorkOfRepo }): DoneRecord {
  const evidenceOf = db.query<Evidence, [number]>("SELECT command, output FROM evidence WHERE qa_run_id = ? ORDER BY id");
  return {
    ...(work.key === null ? { issue: null, request: work.request } : { issue: { key: work.key, title: work.title, url: work.url }, request: null }),
    repo: work.repo,
    stage: final,
    time,
    pull_request: { github_repo: merged.github_repo, number: merged.number, url: `https://github.com/${merged.github_repo}/pull/${merged.number}` },
    merge_sha: merged.merge_sha,
    ci: {
      checks: db.query<{ name: string; state: CiState }, [number, string]>("SELECT name, state FROM check_run WHERE pull_request_id = ? AND commit_sha = ? ORDER BY name").all(merged.id, merged.merge_sha),
      workflows: db
        .query<{ workflow: string; state: CiState }, [string, string]>("SELECT workflow, state FROM workflow_run WHERE github_repo = ? AND commit_sha = ? ORDER BY workflow, id")
        .all(merged.github_repo, merged.merge_sha),
    },
    rungs: reports.map(({ id, name, live, result, reported_at, check }) => ({ name, live: live === 1, qa: { result, reported_at, evidence: evidenceOf.all(id), check } })),
  };
}

/**
 * Each done Issue and request of the Repos whose time is in the range, newest first, from the rows that Lander keeps, with the stage and the
 * newest PR that the board uses. An Issue comes under its Repo and a request under the Repo of its agent, as on the board. Two records of one
 * time come newest row of `work` first. The rows of a Repo that left the config stay, and the read gives none of them. Only the records in the
 * range read their evidence and CI.
 */
export function readDone(db: Database, repos: ConfigRepos, { from, to }: TimeRange): DoneRecord[] {
  return db
    .query<WorkOfRepo, [string]>(
      `SELECT work.id, repo.name AS repo, work.request, issue.key, issue.title, issue.url
      FROM work JOIN agent ON agent.id = work.agent_id LEFT JOIN issue ON issue.id = work.issue_id JOIN repo ON repo.id = coalesce(issue.repo_id, agent.repo_id)
      WHERE repo.name IN (SELECT value FROM json_each(?)) ORDER BY work.id DESC`,
    )
    .all(repoNames(repos))
    .flatMap((work) => {
      const dated = datedOf(db, work.id);
      return dated !== undefined && from <= dated.time.at && dated.time.at < to ? [{ ...dated, work }] : [];
    })
    .map((dated) => recordOf(db, dated))
    .toSorted((a, b) => b.time.at - a.time.at);
}
