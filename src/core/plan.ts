import type { Database } from "bun:sqlite";
import type { TrackerName } from "./config/user-file.ts";
import { type ConfigRepos, findIssues, type IssueRow, readPlans, repoNames } from "./agent.ts";

/** An Issue that a plan agent can plan, with the agent that executes it, and the plan agent that runs for it. */
export type PlannedIssue = IssueRow & { kind: "issue"; plan_id: number | null };

/** A Project in one Repo that a plan agent can plan, with its Issues in that Repo, and the plan agent that runs for it there. */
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
 * The Issues of the Repos whose key or URL is the reference, and the Projects whose URL or title is the reference. A Project is one match
 * for each of the Repos that has its Issues, or only for the Repo `repo` when it is given.
 */
export function findPlanTargets(db: Database, reference: string, repo: string | undefined, repos: ConfigRepos): (PlannedIssue | PlannedProject)[] {
  const plans = readPlans(db);
  const issues = findIssues(db, reference, repos).map((issue): PlannedIssue => ({ kind: "issue", ...issue, plan_id: plans.find((plan) => plan.issue_id === issue.id)?.agent_id ?? null }));
  const issuesOf = db.query<PlannedProject["issues"][number], [number, number]>(
    "SELECT issue.key, issue.title, issue.url FROM issue JOIN issue_project ON issue_project.issue_id = issue.id WHERE issue_project.project_id = ? AND issue.repo_id = ? ORDER BY issue.id",
  );
  const projects = db
    .query<Omit<PlannedProject, "kind" | "issues" | "plan_id"> & { repo_id: number }, [string, string | null, string]>(
      `SELECT DISTINCT project.id, repo.id AS repo_id, repo.name AS repo, project.tracker, project.title, project.url
      FROM project JOIN issue_project ON issue_project.project_id = project.id JOIN issue ON issue.id = issue_project.issue_id JOIN repo ON repo.id = issue.repo_id
      WHERE (project.url = ?1 OR project.title = ?1) AND (?2 IS NULL OR repo.name = ?2) AND repo.name IN (SELECT value FROM json_each(?3))
      ORDER BY project.id, repo.name`,
    )
    .all(reference, repo ?? null, repoNames(repos))
    .map(({ repo_id, ...project }): PlannedProject => {
      const plan = plans.find((row) => row.project_id === project.id && row.repo_id === repo_id);
      return { kind: "project", ...project, issues: issuesOf.all(project.id, repo_id), plan_id: plan?.agent_id ?? null };
    });
  return [...issues, ...projects];
}
