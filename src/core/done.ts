import type { Database } from "bun:sqlite";
import { readWorkRows } from "./rows.ts";
import { recordSignal } from "./signal.ts";
import { isFinal, newestPullRequest, stage } from "./stage.ts";

/** A row of `work` of an agent that has not ended: its ID, and the key of its Issue, or null for a request. */
type RunningWork = { id: number; key: string | null };

/**
 * Writes the done fact of each Issue or request of an agent that has not ended and whose stage is final: it names the Issue or request, its
 * merged PR, and why the stage is final, for example `#14 is done: PR 12 merged, and the Repo has no QA rungs` or `#14 is landed: PR 12
 * merged, and QA passed on prod`. The merge commit is part of the source ID, so each poll writes the fact one time, and a fix PR that lands
 * again gives a new fact. The fact belongs to the merged PR, so it comes after the fact of the merge.
 */
export function recordDoneFacts(db: Database, now: () => number): void {
  const work = db
    .query<RunningWork, []>(
      `SELECT work.id, issue.key FROM work LEFT JOIN issue ON issue.id = work.issue_id
      WHERE NOT EXISTS (SELECT 1 FROM agent_end WHERE agent_end.agent_id = work.agent_id) ORDER BY work.id`,
    )
    .all();
  const repoOf = db.query<{ github_repo: string }, [number]>("SELECT github_repo FROM pull_request WHERE id = ?");
  for (const { id, key } of work) {
    const rows = readWorkRows(db, id);
    const result = stage(rows);
    const merged = newestPullRequest(rows.pullRequests);
    if (!isFinal(result) || merged?.state !== "merged") continue;
    const github = repoOf.get(merged.id)?.github_repo;
    const why = result.kind === "landed" ? `PR ${merged.number} merged, and ${result.reason}` : `PR ${merged.number} ${result.reason}`;
    recordSignal(db, {
      source_id: `done:${id}:${merged.merge_sha}`,
      observed_at: now(),
      pull_request_id: merged.id,
      issue_id: null,
      fact: `${key ?? "The request"} is ${result.kind === "landed" ? "landed" : "done"}: ${why}`,
      url: `https://github.com/${github}/pull/${merged.number}`,
    });
  }
}
