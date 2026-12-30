import type { Database } from "bun:sqlite";
import type { IssueRow } from "./agent.ts";
import { type ConfigRepos, repoNames } from "./config/load.ts";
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

/**
 * The Project whose title or URL is the reference and that has an Issue in one of the Repos. No such Project, and a title of more than one
 * Project, throw the reason, which names the URL of each.
 */
export function findProject(db: Database, reference: string, repos: ConfigRepos): ProjectRow {
  const [project, ...others] = db
    .query<ProjectRow, [string, string]>(
      `SELECT id, title, url FROM project WHERE (title = ?1 OR url = ?1)
        AND EXISTS (SELECT 1 FROM issue_project JOIN issue ON issue.id = issue_project.issue_id JOIN repo ON repo.id = issue.repo_id WHERE issue_project.project_id = project.id AND repo.name IN (SELECT value FROM json_each(?2)))
      ORDER BY id`,
    )
    .all(reference, repoNames(repos));
  if (project === undefined) throw new Error(`No Project has the title or the URL ${reference}.`);
  if (others.length > 0) throw new Error(`${others.length + 1} Projects have the title ${reference}. Give the URL of one: ${[project, ...others].map(({ url }) => url).join(", ")}.`);
  return project;
}

/** The open Issues of the Project in the Repos of the config that no agent has, oldest first. */
export function projectIssues(db: Database, projectId: number, repos: ConfigRepos): ProjectIssue[] {
  return db
    .query<Omit<ProjectIssue, "blockers" | "ready">, [number, string]>(
      `SELECT issue.id, repo.name AS repo, issue.key, issue.title, issue.body, issue.url FROM issue JOIN repo ON repo.id = issue.repo_id
      WHERE EXISTS (SELECT 1 FROM issue_project WHERE issue_project.issue_id = issue.id AND issue_project.project_id = ?) AND issue.state = 'open' AND repo.name IN (SELECT value FROM json_each(?)) AND NOT EXISTS (SELECT 1 FROM work WHERE work.issue_id = issue.id)
      ORDER BY issue.id`,
    )
    .all(projectId, repoNames(repos))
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
