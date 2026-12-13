import type { Database } from "bun:sqlite";
import type { Config } from "./config/load.ts";
import { withMergeGate } from "./merge.ts";
import { autoQueue, type MissionRow, type PlanRow, readMissions, readPlans } from "./mission.ts";
import { withPromoteGate } from "./promote.ts";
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
 * The planned work: each Repo and Project, each Issue that is open or has a payload, so that a closed Issue whose payload climbs its
 * rungs stays, the stage of each Issue, each payload with no Issue, the blocked-by links between these Issues, the missions that
 * run, and the plan missions that run.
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

/** The PRs of the payload of one Issue with the promotion PRs that carry it, and the signals of the Issue and of these PRs. */
export type IssueDetail = {
  pullRequests: { number: number; url: string; state: "open" | "closed" | "merged" }[];
  signals: { observed_at: number; fact: string; url: string }[];
};

/** The SQL that selects the PRs of an Issue: its change PRs, its fix PRs, and the promotion PRs that carry it. `issueId` is the SQL of the ID of the Issue. */
function pullRequestsOf(issueId: string): string {
  return `SELECT pull_request.id FROM pull_request JOIN payload ON payload.id = pull_request.payload_id WHERE payload.issue_id = ${issueId}
    UNION SELECT promotion_payload.pull_request_id FROM promotion_payload JOIN payload ON payload.id = promotion_payload.payload_id WHERE payload.issue_id = ${issueId}`;
}

/** The stage of the rows with the merge gate and the gate `promote_prod` of the Repo. */
function gated(db: Database, config: Config, result: Stage): Stage {
  return withPromoteGate(db, config, withMergeGate(db, config, result));
}

/** The stage of each Issue that waits for an auto slot: each Issue of the queue after the free slots. */
function waitingForSlots(db: Database, mission: Config["mission"]): Map<number, Stage> {
  if (mission.auto_start_label === undefined) return new Map();
  const { ready, running } = autoQueue(db, mission.auto_start_label);
  const waiting: Stage = { kind: "planned", waits: "slot", reason: `waiting for an auto slot (${running}/${mission.max_auto_missions})` };
  return new Map(ready.slice(Math.max(0, mission.max_auto_missions - running)).map(({ id }) => [id, waiting]));
}

const planning: Stage = { kind: "planned", waits: "plan", reason: "planning" };

/**
 * The planned work. An Issue that a plan mission plans shows the reason `planning`, an Issue that waits for an auto slot shows that
 * reason, and so does a mergeable PR or a promotion to prod that waits for the yes of the user.
 */
export function readWork(db: Database, config: Config): Work {
  const waiting = waitingForSlots(db, config.mission);
  const plans = readPlans(db);
  const planOf = new Map(plans.flatMap((plan) => (plan.issue_id === null ? [] : [[plan.issue_id, plan.mission_id]])));
  const issues = db
    .query<Omit<IssueWork, "stage" | "plan_id">, []>(
      `SELECT id, repo_id, project_id, key, title, body, url,
        (SELECT max(observed_at) FROM signal WHERE signal.wait_rung_id IS NULL AND (signal.issue_id = issue.id OR signal.pull_request_id IN (${pullRequestsOf("issue.id")}))) AS changed_at,
        (SELECT mission_id FROM payload WHERE payload.issue_id = issue.id) AS mission_id
      FROM issue WHERE issue.state = 'open' OR EXISTS (SELECT 1 FROM payload WHERE payload.issue_id = issue.id)`,
    )
    .all();
  const shown = new Set(issues.map((issue) => issue.id));
  return {
    repos: db.query<Repo, []>("SELECT id, name FROM repo").all(),
    projects: db.query<Project, []>("SELECT id, title, url FROM project").all(),
    issues: issues.map((issue) => {
      const plan_id = planOf.get(issue.id) ?? null;
      return { ...issue, plan_id, stage: plan_id === null ? (waiting.get(issue.id) ?? gated(db, config, stage(readIssueRows(db, issue.id)))) : planning };
    }),
    requests: db
      .query<Omit<RequestWork, "stage">, []>(
        `SELECT payload.id, mission.repo_id, payload.request, payload.mission_id,
          (SELECT max(observed_at) FROM signal WHERE signal.wait_rung_id IS NULL AND signal.pull_request_id IN (SELECT id FROM pull_request WHERE pull_request.payload_id = payload.id)) AS changed_at
        FROM payload JOIN mission ON mission.id = payload.mission_id WHERE payload.request IS NOT NULL ORDER BY payload.id`,
      )
      .all()
      .map((request) => ({ ...request, stage: gated(db, config, stage(readPayloadRows(db, request.id))) })),
    blockedBy: db
      .query<Work["blockedBy"][number], []>("SELECT issue_id, blocker_id FROM blocked_by")
      .all()
      .filter((link) => shown.has(link.issue_id) && shown.has(link.blocker_id)),
    missions: readMissions(db, config),
    plans,
  };
}

/** One text that a mission posted: where it is, for example "PR 12" or "a thread on PR 12", its time, and its body. */
export type MissionText = { place: string; posted_at: number; body: string };

/** The last texts that the mission posted, newest first. */
export function readMissionTexts(db: Database, missionId: number, limit = 20): MissionText[] {
  return db
    .query<MissionText, [number, number]>(
      `SELECT CASE WHEN comment.thread_id IS NULL THEN 'PR ' || pull_request.number ELSE 'a thread on PR ' || pull_request.number END AS place, comment.posted_at, comment.body
      FROM comment LEFT JOIN thread ON thread.id = comment.thread_id JOIN pull_request ON pull_request.id = coalesce(comment.pull_request_id, thread.pull_request_id)
      WHERE comment.mission_id = ? ORDER BY comment.posted_at DESC, comment.id DESC LIMIT ?`,
    )
    .all(missionId, limit);
}

/** The PRs and the signals of one Issue, newest first. Of the facts of the wait of a PR for one rung, only the newest one shows. */
export function readIssueDetail(db: Database, issueId: number): IssueDetail {
  return {
    pullRequests: db
      .query<IssueDetail["pullRequests"][number], [number]>(
        `SELECT number, 'https://github.com/' || github_repo || '/pull/' || number AS url, state FROM pull_request WHERE id IN (${pullRequestsOf("?1")}) ORDER BY opened_at DESC, id DESC`,
      )
      .all(issueId),
    signals: db
      .query<IssueDetail["signals"][number], [number]>(
        `SELECT observed_at, fact, url FROM signal WHERE (issue_id = ?1 OR pull_request_id IN (${pullRequestsOf("?1")}))
          AND (wait_rung_id IS NULL OR id = (SELECT max(id) FROM signal AS wait WHERE wait.pull_request_id = signal.pull_request_id AND wait.wait_rung_id = signal.wait_rung_id))
        ORDER BY observed_at DESC, id DESC`,
      )
      .all(issueId),
  };
}
