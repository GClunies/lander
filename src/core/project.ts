import type { Database } from "bun:sqlite";
import type { IssueRow } from "./agent.ts";
import { readIssueRows } from "./rows.ts";
import { openBlockers } from "./stage.ts";

/** A Project of a Tracker. */
export type ProjectRow = { id: number; title: string; url: string };

/**
 * An Issue of a new Project agent, with the name of its Repo, the keys of the Issues that block it in the Tracker,
 * and whether it is ready: no open Issue with no merged PR blocks it now.
 */
export type ProjectIssue = Omit<IssueRow, "agent_id"> & { blockers: string[]; ready: boolean };

type ReadyIssue = { id: number; key: string; url: string };

/** The Projects whose title or URL is the reference. */
export function findProjects(db: Database, reference: string): ProjectRow[] {
  return db.query<ProjectRow, [string]>("SELECT id, title, url FROM project WHERE title = ?1 OR url = ?1 ORDER BY id").all(reference);
}

/** The open Issues of the Project that no agent has, oldest first. */
export function projectIssues(db: Database, projectId: number): ProjectIssue[] {
  return db
    .query<Omit<ProjectIssue, "blockers" | "ready">, [number]>(
      "SELECT issue.id, repo.name AS repo, issue.tracker, issue.key, issue.title, issue.body, issue.url FROM issue JOIN repo ON repo.id = issue.repo_id WHERE issue.project_id = ? AND issue.state = 'open' AND NOT EXISTS (SELECT 1 FROM work WHERE work.issue_id = issue.id) ORDER BY issue.id",
    )
    .all(projectId)
    .map((issue) => {
      const { blockers } = readIssueRows(db, issue.id);
      const keys = blockers.toSorted((a, b) => a.issue.id - b.issue.id).map((blocker) => blocker.issue.key);
      return { ...issue, blockers: keys, ready: openBlockers({ blockers }).length === 0 };
    });
}

/**
 * The Issues that the merge of the PR makes ready: each Issue of an agent with no PR that the Issue of the PR blocks, when no
 * other Issue blocks it now. Call it after the write of the merge.
 */
export function readyAfterMerge(db: Database, pullRequestId: number): ReadyIssue[] {
  return db
    .query<ReadyIssue, [number]>(
      `SELECT issue.id, issue.key, issue.url FROM pull_request
        JOIN work AS merged ON merged.id = pull_request.work_id
        JOIN blocked_by ON blocked_by.blocker_id = merged.issue_id
        JOIN issue ON issue.id = blocked_by.issue_id
        JOIN work ON work.issue_id = issue.id
      WHERE pull_request.id = ? AND NOT EXISTS (SELECT 1 FROM pull_request AS other WHERE other.work_id = work.id)
      ORDER BY issue.id`,
    )
    .all(pullRequestId)
    .filter(({ id }) => openBlockers(readIssueRows(db, id)).length === 0);
}
