import type { Database } from "bun:sqlite";

/** A plan mission that runs, and what it plans: one Issue, or the Issues of one Project in the Repo of the mission. */
export type PlanRow = { mission_id: number; repo_id: number } & ({ issue_id: number; project_id: null } | { issue_id: null; project_id: number });

type Tracker = "github" | "linear";

/** An Issue that a plan mission can plan, with the name of its Repo, the mission that executes it, and the plan mission that runs for it. */
export type PlannedIssue = {
  kind: "issue";
  id: number;
  repo: string;
  tracker: Tracker;
  key: string;
  title: string;
  body: string;
  url: string;
  mission_id: number | null;
  plan_id: number | null;
};

/** A Project in one Repo that a plan mission can plan, with its Issues in that Repo, and the plan mission that runs for it there. */
export type PlannedProject = {
  kind: "project";
  id: number;
  repo: string;
  tracker: Tracker;
  title: string;
  url: string;
  issues: { key: string; title: string; url: string }[];
  plan_id: number | null;
};

/**
 * The plan missions that run, oldest first. A plan mission runs until a later mission executes the Issue that it plans, or an Issue of
 * the Project that it plans in its Repo. A later mission has a higher ID.
 */
export function readPlans(db: Database): PlanRow[] {
  return db
    .query<PlanRow, []>(
      `SELECT plan.mission_id, mission.repo_id, plan.issue_id, plan.project_id FROM plan JOIN mission ON mission.id = plan.mission_id
      WHERE NOT EXISTS (
        SELECT 1 FROM payload JOIN issue ON issue.id = payload.issue_id
        WHERE payload.mission_id > plan.mission_id AND (issue.id = plan.issue_id OR (issue.project_id = plan.project_id AND issue.repo_id = mission.repo_id)))
      ORDER BY plan.mission_id`,
    )
    .all();
}

/**
 * The Issues whose key or URL is the reference, and the Projects whose URL or title is the reference. A Project is one match for each
 * Repo that has its Issues, or only for the Repo `repo` when it is given.
 */
export function findPlanTargets(db: Database, reference: string, repo: string | undefined): (PlannedIssue | PlannedProject)[] {
  const plans = readPlans(db);
  const issues = db
    .query<Omit<PlannedIssue, "kind" | "plan_id">, [string]>(
      "SELECT issue.id, repo.name AS repo, issue.tracker, issue.key, issue.title, issue.body, issue.url, payload.mission_id FROM issue JOIN repo ON repo.id = issue.repo_id LEFT JOIN payload ON payload.issue_id = issue.id WHERE issue.key = ?1 OR issue.url = ?1 ORDER BY issue.id",
    )
    .all(reference)
    .map((issue): PlannedIssue => ({ kind: "issue", ...issue, plan_id: plans.find((plan) => plan.issue_id === issue.id)?.mission_id ?? null }));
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
