import type { Database } from "bun:sqlite";
import { type Config, repoNames } from "./config/load.ts";
import { ownerOf } from "./config/user-file.ts";
import { type AgentEnd, type AgentRow, readAgentEnd, readAgents, undeliveredSignals } from "./agent.ts";
import { type MergeAction, mergeKindOf } from "./merge.ts";
import { withPromoteGate } from "./promote.ts";
import { readIssueRows, readWorkRows, type UnstartedRows, type WorkRows } from "./rows.ts";
import { olderPullRequestOpen, stage, type Stage } from "./stage.ts";
import { estimateLabel } from "./sync/values.ts";
import { type CreateWrite, readWrites } from "./sync/write.ts";

/** A Repo with the owner of `ownerOf`, which `config.toml` gives. */
type Repo = { id: number; name: string; owner: string | null };
type Project = { id: number; title: string; url: string };

/** One Issue, with its stage and the time of its last change. */
export type IssueWork = {
  id: number;
  repo_id: number;
  /** The first Project of the Issue, in the order of the Tracker, which the board shows the Issue under, or null when it has none. */
  project_id: number | null;
  key: string;
  title: string;
  /**
   * The status that the Tracker gives the Issue: the name of its Linear workflow state, or the name of the Status of its first GitHub
   * Project, the Project of `project_id`, or null when that Project gives it no Status or it has no Project. The status of a Linear Issue
   * with an estimate ends with the label of the estimate, for example `Triage · 3`. It never decides the stage.
   */
  status: string | null;
  url: string;
  stage: Stage;
  /** Whether a change PR or fix PR of the Issue other than its newest one is open. */
  older_open: boolean;
  /** The kind of the merge action of the PR of a mergeable stage, or null for each other stage. */
  merge: MergeAction["kind"] | null;
  /** The time of the newest signal of the Issue or of its PRs, or null when it has no signal. */
  changed_at: number | null;
  /** The agent of the Issue, or null when no agent has the Issue. */
  agent_id: number | null;
  /** Whether the newest write of Lander to the Issue is pending: telemetry has not settled it yet. */
  write_pending: boolean;
};

/** One request: its text, its stage, whether an older PR of it is open, its merge action, the time of the newest signal of its PRs, and its agent. */
export type RequestWork = Pick<IssueWork, "id" | "repo_id" | "stage" | "older_open" | "merge" | "changed_at"> & { request: string; agent_id: number };

/**
 * The work: each Repo of the config and each Project, each Issue of these Repos that is open or has an agent, so that a closed
 * Issue that climbs its rungs stays, the stage of each Issue, each request of these Repos, each
 * pending create of an Issue in these Repos, and the agents of these Repos that run, with each agent of an Issue of the work, so that the board watches it. The rows
 * of a Repo that left the config stay in the database, and the work has none of them.
 */
export type Work = {
  repos: Repo[];
  projects: Project[];
  issues: IssueWork[];
  requests: RequestWork[];
  /** Each create of an Issue in these Repos that telemetry has not settled yet. A done create links to its Issue. */
  creates: CreateWrite[];
  agents: AgentRow[];
  /** The IDs of the agents of `agents` that have a signal whose delivery did not finish. */
  undelivered: ReadonlySet<number>;
};

/**
 * The PRs of one Issue with the promotion PRs that carry it, the signals of the Issue and of these PRs, the account of the approach of
 * its agent: the first text that the agent of the Issue posted on the Issue, or null when it posted none yet or the Issue has no agent,
 * and the end of its agent when the agent ended and keeps its rows, with the closing report of a done end.
 */
export type IssueDetail = {
  pullRequests: { number: number; url: string; state: "open" | "closed" | "merged" }[];
  signals: { observed_at: number; fact: string; url: string }[];
  approach: { posted_at: number; body: string } | null;
  end: AgentEnd | undefined;
};

/** The SQL that selects the PRs of an Issue: its change PRs, its fix PRs, and the promotion PRs that carry it. `issueId` is the SQL of the ID of the Issue. */
function pullRequestsOf(issueId: string): string {
  return `SELECT pull_request.id FROM pull_request JOIN work ON work.id = pull_request.work_id WHERE work.issue_id = ${issueId}
    UNION SELECT promotion_work.pull_request_id FROM promotion_work JOIN work ON work.id = promotion_work.work_id WHERE work.issue_id = ${issueId}`;
}

/**
 * The SQL of the condition that the board shows the row `issue`: it is in a Repo of the JSON array of Repo IDs that its one parameter
 * gives, and it is open or has a `work` row, so that a closed Issue that climbs its rungs stays.
 */
export const shownIssue = "issue.repo_id IN (SELECT value FROM json_each(?)) AND (issue.state = 'open' OR EXISTS (SELECT 1 FROM work WHERE work.issue_id = issue.id))";

/** The SQL of the value `column` of the link of the row `issue` to its first Project in the order of the Tracker, or null when it has no Project. */
function firstProject(column: string): string {
  return `(SELECT ${column} FROM issue_project WHERE issue_project.issue_id = issue.id ORDER BY position LIMIT 1)`;
}

/** The SQL of the ID of the Project that the board shows the row `issue` under: its first Project in the order of the Tracker, or null. */
export const shownProject = firstProject("project_id");

/** The SQL of the status of the row `issue`, which `IssueWork` describes. */
const status = `CASE issue.tracker WHEN 'linear' THEN json_extract(issue.workflow_state, '$.name') || coalesce(' · ' || ${estimateLabel}, '') ELSE ${firstProject("json_extract(status_option, '$.name')")} END`;

/** The work. A promotion to prod that waits for the yes of the user shows that reason, and a mergeable stage comes with the merge action of its PR. */
export function readWork(db: Database, config: Config): Work {
  const named = db.query<Omit<Repo, "owner">, [string]>("SELECT id, name FROM repo WHERE name IN (SELECT value FROM json_each(?))").all(repoNames(config.repos));
  const repos = config.repos.flatMap((entry): Repo[] => named.filter(({ name }) => name === entry.name).map((row) => ({ ...row, owner: ownerOf(entry) })));
  const repoIds = JSON.stringify(repos.map(({ id }) => id));
  /** Where the Issue or request is, from its rows. */
  const progress = (rows: WorkRows | UnstartedRows) => {
    const now = withPromoteGate(db, config, stage(rows));
    return { stage: now, older_open: "pullRequests" in rows && olderPullRequestOpen(rows.pullRequests), merge: mergeKindOf(db, config, now) };
  };
  const issues = db
    .query<Omit<IssueWork, "stage" | "older_open" | "merge" | "write_pending"> & { write_pending: number }, [string]>(
      `SELECT id, repo_id, ${shownProject} AS project_id, key, title, ${status} AS status, url,
        (SELECT max(observed_at) FROM signal WHERE signal.wait_rung_id IS NULL AND (signal.issue_id = issue.id OR signal.pull_request_id IN (${pullRequestsOf("issue.id")}))) AS changed_at,
        (SELECT agent_id FROM work WHERE work.issue_id = issue.id) AS agent_id,
        coalesce((SELECT outcome IS NULL FROM write WHERE write.issue_id = issue.id AND write.value IS NOT NULL ORDER BY write.id DESC LIMIT 1), 0) AS write_pending
      FROM issue WHERE ${shownIssue}`,
    )
    .all(repoIds);
  const shownAgents = new Set(issues.map((issue) => issue.agent_id));
  const agents = readAgents(db, config).filter((agent) => repos.some(({ name }) => name === agent.repo) || shownAgents.has(agent.id));
  return {
    repos,
    projects: db.query<Project, []>("SELECT id, title, url FROM project").all(),
    issues: issues.map((issue) => ({ ...issue, write_pending: issue.write_pending === 1, ...progress(readIssueRows(db, issue.id)) })),
    requests: db
      .query<Omit<RequestWork, "stage" | "older_open" | "merge">, [string]>(
        `SELECT work.id, agent.repo_id, work.request, work.agent_id,
          (SELECT max(observed_at) FROM signal WHERE signal.wait_rung_id IS NULL AND signal.pull_request_id IN (SELECT id FROM pull_request WHERE pull_request.work_id = work.id)) AS changed_at
        FROM work JOIN agent ON agent.id = work.agent_id WHERE work.request IS NOT NULL AND agent.repo_id IN (SELECT value FROM json_each(?)) ORDER BY work.id`,
      )
      .all(repoIds)
      .map((request) => ({ ...request, ...progress(readWorkRows(db, request.id)) })),
    creates: readWrites(db, "pending").flatMap((write) => (write.kind === "create" && repos.some(({ id }) => id === write.repo_id) ? [write] : [])),
    agents,
    undelivered: new Set(agents.flatMap(({ id }) => (undeliveredSignals(db, id).length > 0 ? [id] : []))),
  };
}

/** One text that an agent posted: where it is, for example "PR 12", "a thread on PR 12", or "Issue DATA-41", its time, and its body. */
export type AgentText = { place: string; posted_at: number; body: string };

/** The last texts that the agent posted, newest first. */
export function readAgentTexts(db: Database, agentId: number, limit = 20): AgentText[] {
  return db
    .query<AgentText, [number, number]>(
      `SELECT CASE WHEN comment.issue_id IS NOT NULL THEN 'Issue ' || issue.key WHEN comment.thread_id IS NULL THEN 'PR ' || pull_request.number ELSE 'a thread on PR ' || pull_request.number END AS place,
        comment.posted_at, comment.body
      FROM comment LEFT JOIN issue ON issue.id = comment.issue_id LEFT JOIN thread ON thread.id = comment.thread_id
        LEFT JOIN pull_request ON pull_request.id = coalesce(comment.pull_request_id, thread.pull_request_id)
      WHERE comment.agent_id = ? ORDER BY comment.posted_at DESC, comment.id DESC LIMIT ?`,
    )
    .all(agentId, limit);
}

/**
 * The PRs and the signals of one Issue, newest first, the account of the approach of its agent, and the end of its agent. Of the
 * facts of the wait of a PR for one rung, only the newest one shows.
 */
export function readIssueDetail(db: Database, issueId: number): IssueDetail {
  const agentOf = db.query<{ agent_id: number }, [number]>("SELECT agent_id FROM work WHERE issue_id = ?").get(issueId);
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
    approach: db
      .query<NonNullable<IssueDetail["approach"]>, [number]>(
        "SELECT comment.posted_at, comment.body FROM comment JOIN work ON work.issue_id = comment.issue_id AND work.agent_id = comment.agent_id WHERE comment.issue_id = ? ORDER BY comment.posted_at, comment.id LIMIT 1",
      )
      .get(issueId),
    end: agentOf === null ? undefined : readAgentEnd(db, agentOf.agent_id),
  };
}
