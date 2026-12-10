import type { Database } from "bun:sqlite";
import type { Config } from "./config/load.ts";
import { autoQueue, type MissionRow, readMissions } from "./mission.ts";
import { type PlanRow, readPlans } from "./plan.ts";
import { readIssueRows, readPayloadRows } from "./rows.ts";
import { stage, type Stage } from "./stage.ts";

type Repo = { id: number; name: string };
type Project = { id: number; title: string; url: string };

/** One Issue, with its stage and the time of its last change. */
export type IssueWork = {
  id: number;
  repo_id: number;
  project_id: number | null;
  key: string;
  title: string;
  body: string;
  url: string;
  stage: Stage;
  /** The time of the newest signal of the Issue or of its PRs, or null when it has no signal. */
  changed_at: number | null;
  /** The mission of the payload of the Issue, or null when no mission has the Issue. */
  mission_id: number | null;
  /** The plan mission that runs for the Issue, or null. A mission that executes the Issue ends its plan, so only one of the two has a value. */
  plan_id: number | null;
};

/** One payload with no Issue: its request, its stage, the time of the newest signal of its PRs, and its mission. */
export type RequestWork = { id: number; repo_id: number; request: string; stage: Stage; changed_at: number | null; mission_id: number };

/**
 * The planned work: each Repo, Project, and Issue, the stage of each Issue, each payload with no Issue, the blocked-by links, the
 * missions that run, and the plan missions that run.
 */
export type Work = {
  repos: Repo[];
  projects: Project[];
  issues: IssueWork[];
  requests: RequestWork[];
  blockedBy: { issue_id: number; blocker_id: number }[];
  missions: MissionRow[];
  plans: PlanRow[];
};

/** The PRs of the payload of one Issue, and the signals of the Issue and of its PRs. */
export type IssueDetail = {
  pullRequests: { number: number; url: string; state: "open" | "closed" | "merged" }[];
  signals: { observed_at: number; fact: string; url: string }[];
};

/** The SQL that selects the change PRs and the fix PRs of an Issue. `issueId` is the SQL of the ID of the Issue. */
function pullRequestsOf(issueId: string): string {
  return `SELECT pull_request.id FROM pull_request JOIN payload ON payload.id = pull_request.payload_id WHERE payload.issue_id = ${issueId}`;
}

/** The stage of each Issue that waits for an auto slot: each Issue of the queue after the free slots. */
function waitingForSlots(db: Database, mission: Config["mission"]): Map<number, Stage> {
  if (mission.auto_start_label === undefined) return new Map();
  const { ready, running } = autoQueue(db, mission.auto_start_label);
  const waiting: Stage = { kind: "planned", reason: `waiting for an auto slot (${running}/${mission.max_auto_missions})` };
  return new Map(ready.slice(Math.max(0, mission.max_auto_missions - running)).map(({ id }) => [id, waiting]));
}

const planning: Stage = { kind: "planned", reason: "planning" };

/** The planned work. An Issue that a plan mission plans shows the reason `planning`, and an Issue that waits for an auto slot of `mission` shows that reason. */
export function readWork(db: Database, mission: Config["mission"]): Work {
  const waiting = waitingForSlots(db, mission);
  const plans = readPlans(db);
  const planOf = new Map(plans.flatMap((plan) => (plan.issue_id === null ? [] : [[plan.issue_id, plan.mission_id]])));
  const issues = db
    .query<Omit<IssueWork, "stage" | "plan_id">, []>(
      `SELECT id, repo_id, project_id, key, title, body, url,
        (SELECT max(observed_at) FROM signal WHERE signal.issue_id = issue.id OR signal.pull_request_id IN (${pullRequestsOf("issue.id")})) AS changed_at,
        (SELECT mission_id FROM payload WHERE payload.issue_id = issue.id) AS mission_id
      FROM issue`,
    )
    .all();
  return {
    repos: db.query<Repo, []>("SELECT id, name FROM repo").all(),
    projects: db.query<Project, []>("SELECT id, title, url FROM project").all(),
    issues: issues.map((issue) => {
      const plan_id = planOf.get(issue.id) ?? null;
      return { ...issue, plan_id, stage: plan_id === null ? (waiting.get(issue.id) ?? stage(readIssueRows(db, issue.id))) : planning };
    }),
    requests: db
      .query<Omit<RequestWork, "stage">, []>(
        `SELECT payload.id, mission.repo_id, payload.request, payload.mission_id,
          (SELECT max(observed_at) FROM signal WHERE signal.pull_request_id IN (SELECT id FROM pull_request WHERE pull_request.payload_id = payload.id)) AS changed_at
        FROM payload JOIN mission ON mission.id = payload.mission_id WHERE payload.request IS NOT NULL ORDER BY payload.id`,
      )
      .all()
      .map((request) => ({ ...request, stage: stage(readPayloadRows(db, request.id)) })),
    blockedBy: db.query<Work["blockedBy"][number], []>("SELECT issue_id, blocker_id FROM blocked_by").all(),
    missions: readMissions(db),
    plans,
  };
}

/** The PRs and the signals of one Issue, newest first. */
export function readIssueDetail(db: Database, issueId: number): IssueDetail {
  return {
    pullRequests: db
      .query<IssueDetail["pullRequests"][number], [number]>(
        "SELECT number, 'https://github.com/' || github_repo || '/pull/' || number AS url, state FROM pull_request JOIN payload ON payload.id = pull_request.payload_id WHERE payload.issue_id = ? ORDER BY opened_at DESC, pull_request.id DESC",
      )
      .all(issueId),
    signals: db
      .query<IssueDetail["signals"][number], [number]>(
        `SELECT observed_at, fact, url FROM signal WHERE issue_id = ?1 OR pull_request_id IN (${pullRequestsOf("?1")}) ORDER BY observed_at DESC, id DESC`,
      )
      .all(issueId),
  };
}
