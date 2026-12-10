import type { Database } from "bun:sqlite";
import type { TrackerName } from "./config/user-file.ts";
import { findIssues, type IssueRow, readPlans } from "./mission.ts";

/** An Issue that a plan mission can plan, with the mission that executes it, and the plan mission that runs for it. */
export type PlannedIssue = IssueRow & { kind: "issue"; plan_id: number | null };

/** A Project in one Repo that a plan mission can plan, with its Issues in that Repo, and the plan mission that runs for it there. */
export type PlannedProject = {
  kind: "project";
  id: number;
  repo: string;
  tracker: TrackerName;
  title: string;
  url: string;
  issues: { key: string; title: string; url: string }[];
  plan_id: number | null;
};

/**
 * The Issues whose key or URL is the reference, and the Projects whose URL or title is the reference. A Project is one match for each
 * Repo that has its Issues, or only for the Repo `repo` when it is given.
 */
export function findPlanTargets(db: Database, reference: string, repo: string | undefined): (PlannedIssue | PlannedProject)[] {
  const plans = readPlans(db);
  const issues = findIssues(db, reference).map((issue): PlannedIssue => ({ kind: "issue", ...issue, plan_id: plans.find((plan) => plan.issue_id === issue.id)?.mission_id ?? null }));
  const issuesOf = db.query<PlannedProject["issues"][number], [number, number]>("SELECT key, title, url FROM issue WHERE project_id = ? AND repo_id = ? ORDER BY id");
  const projects = db
    .query<Omit<PlannedProject, "kind" | "issues" | "plan_id"> & { repo_id: number }, [string, string | null]>(
      `SELECT DISTINCT project.id, repo.id AS repo_id, repo.name AS repo, project.tracker, project.title, project.url
      FROM project JOIN issue ON issue.project_id = project.id JOIN repo ON repo.id = issue.repo_id
      WHERE (project.url = ?1 OR project.title = ?1) AND (?2 IS NULL OR repo.name = ?2) ORDER BY project.id, repo.name`,
    )
    .all(reference, repo ?? null)
    .map(({ repo_id, ...project }): PlannedProject => {
      const plan = plans.find((row) => row.project_id === project.id && row.repo_id === repo_id);
      return { kind: "project", ...project, issues: issuesOf.all(project.id, repo_id), plan_id: plan?.mission_id ?? null };
    });
  return [...issues, ...projects];
}
