import type { Database } from "bun:sqlite";
import { gateSettingOf, type Gates } from "./config/gates.ts";
import { type Config, type ConfigRepos, repoNames } from "./config/load.ts";
import { ownerOf, type TrackerName } from "./config/user-file.ts";
import { type AgentEnd, type AgentRow, type EndReason, type IssueRow, readAgents, undeliveredSignals } from "./agent.ts";
import { doneAt } from "./done.ts";
import { type MergeAction, mergeKindOf } from "./merge.ts";
import { withPromoteGate } from "./promote.ts";
import { type CiState, readIssueRows, type RungName, rungNames, readWorkRows, type UnstartedRows, type WorkRows } from "./rows.ts";
import type { SignalStep } from "./signal.ts";
import { ciOf, type Counted, newestPullRequest, olderPullRequestOpen, openBlockers, stage, type Stage } from "./stage.ts";
import type { MergeWorkflowRun } from "./sync/rerun.ts";
import { estimateLabel, type Phase } from "./sync/values.ts";
import { type CreateWrite, readWrites } from "./sync/write.ts";

/** A Repo with the owner of `ownerOf`, which `config.toml` gives. */
type Repo = { id: number; name: string; owner: string | null };

/** A Project of a Tracker. */
export type ProjectRow = { id: number; title: string; url: string };

/** One Issue, with its stage and the time of its last change. */
export type IssueWork = {
  id: number;
  repo_id: number;
  /** The first Project of the Issue, in the order of the Tracker, which the board shows the Issue under, or null when it has none. */
  project_id: number | null;
  key: string;
  title: string;
  state: "open" | "closed";
  /** The name of the status of the Issue itself, or null for a GitHub Issue with none. It never decides the stage. */
  status: string | null;
  /** The short name that `[linear.status_names]` gives the status of a Linear Issue, which only the list and the filter of the board use, or null with none. */
  short_status: string | null;
  /** The place of the status among the statuses of its phase in the Tracker, where a later place is further, or null with no status. */
  status_position: number | null;
  /** The phase, or null for an Issue that Lander has not read since migration 34. */
  phase: Phase | null;
  /** The label of the estimate of a Linear Issue, or null. */
  estimate: string | null;
  /** The names of the people that the Issue is assigned to. */
  assignees: string[];
  /** The names of the labels. */
  labels: string[];
  /** The keys of the open blockers of an open Issue, oldest first. */
  blockers: string[];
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

/** Where an Issue is: its stage, with what the board needs to show who acts on it. */
type Progress = Pick<IssueWork, "stage" | "older_open" | "merge">;

/** An Issue that closed in its Tracker and that has no `work` row, so it has no stage. */
export type ClosedIssue = Omit<IssueWork, "stage"> & { stage: null };

/** One request: its text, its stage, whether an older PR of it is open, its merge action, the time of the newest signal of its PRs, and its agent. */
export type RequestWork = Pick<IssueWork, "id" | "repo_id" | "stage" | "older_open" | "merge" | "changed_at"> & { request: string; agent_id: number };

/**
 * The work: each Repo of the config and each Project, each Issue of these Repos that is open or has an agent, so that a closed
 * Issue that climbs its rungs stays, the stage of each Issue, each other closed Issue of these Repos, each request of these Repos, each
 * pending create of an Issue in these Repos, and the agents of these Repos that run, with each agent of an Issue of the work, so that the board watches it. The rows
 * of a Repo that left the config stay in the database, and the work has none of them.
 */
export type Work = {
  repos: Repo[];
  projects: ProjectRow[];
  issues: IssueWork[];
  /** The closed Issues with no `work` row that are in a closed phase. A row whose Issue was deleted, trashed, or moved while it was open keeps its open phase. */
  closed: ClosedIssue[];
  requests: RequestWork[];
  /** Each create of an Issue in these Repos that telemetry has not settled yet. A done create links to its Issue. */
  creates: CreateWrite[];
  agents: AgentRow[];
  /** The IDs of the agents of `agents` that have a signal whose delivery did not finish. */
  undelivered: ReadonlySet<number>;
};

/** Why and when an agent of an Issue ended. */
type LastEnd = { reason: EndReason | AgentEnd["reason"]; ended_at: number };

/** A check or a workflow run that decides the stage, or a rung: queued before the merge commit is live there, and running until its QA ended. */
export type NamedRun = Counted | { kind: "rung"; name: RungName; state: CiState };

/**
 * The name of the Repo of one Issue and its URL, where the Issue is, its PRs with the promotion PRs that carry it, the signals of the Issue
 * and of these PRs, and the start and the last end of its agent.
 */
export type IssueDetail = (Progress | Pick<ClosedIssue, keyof Progress>) & {
  agent_id: number | null;
  repo: string;
  close_issue: Gates["close_issue"];
  url: string;
  pullRequests: { number: number; url: string; state: "open" | "closed" | "merged" }[];
  /** The keys of the open blockers of an open Issue, oldest first. */
  blockers: string[];
  /**
   * The newest change PR or fix PR, which decides the stage, or null with no PR. `ci` has the runs that decide CI of its head commit. `merge_runs`
   * has the workflow runs that its merge started, and `rungs` has each rung of its climb in order, both empty before the merge. `threads` is the
   * count of its review threads, and `qa_at` is the time of the newest QA report of its merge commit.
   */
  newest: {
    number: number;
    head_sha: string;
    merge_sha: string | null;
    base_branch: string | null;
    ci: NamedRun[];
    merge_runs: MergeWorkflowRun[];
    rungs: NamedRun[];
    threads: number;
    qa_at: number | null;
  } | null;
  /** Oldest first. */
  signals: { step: SignalStep; observed_at: number; fact: string; url: string }[];
  /** The start of the agent of the Issue, or null with no agent or for an agent with no start time. */
  started_at: number | null;
  /** When the Issue was done, from `doneAt`, or null before. */
  done_at: number | null;
  /** The last end of an agent of the Issue, also of one that kept no rows, or undefined while the Issue has an agent that did not end. */
  ended: LastEnd | undefined;
};

/** The SQL that selects the PRs of an Issue: its change PRs, its fix PRs, and the promotion PRs that carry it. `issueId` is the SQL of the ID of the Issue. */
function pullRequestsOf(issueId: string): string {
  return `SELECT pull_request.id FROM pull_request JOIN work ON work.id = pull_request.work_id WHERE work.issue_id = ${issueId}
    UNION SELECT promotion_work.pull_request_id FROM promotion_work JOIN work ON work.id = promotion_work.work_id WHERE work.issue_id = ${issueId}`;
}

/**
 * The SQL of the condition that the row `issue` has a stage on the board: it is in a Repo of the JSON array of Repo IDs that its one
 * parameter gives, and it is open or has a `work` row, so that a closed Issue that climbs its rungs stays.
 */
export const shownIssue = "issue.repo_id IN (SELECT value FROM json_each(?)) AND (issue.state = 'open' OR EXISTS (SELECT 1 FROM work WHERE work.issue_id = issue.id))";

/** The SQL of the ID of the Project that the board shows the row `issue` under: its first Project in the order of the Tracker, or null. */
export const shownProject = "(SELECT project_id FROM issue_project WHERE issue_project.issue_id = issue.id ORDER BY position LIMIT 1)";

/** Where the Issue or request of the rows is. A promotion to prod that waits for the yes of the user shows that reason, and a mergeable stage comes with the merge action of its PR. */
function progressOf(db: Database, config: Config, rows: WorkRows | UnstartedRows): Progress {
  const now = withPromoteGate(db, config, stage(rows));
  return { stage: now, older_open: "pullRequests" in rows && olderPullRequestOpen(rows.pullRequests), merge: mergeKindOf(db, config, now) };
}

type MergeRunRow = Omit<MergeWorkflowRun, "rerun"> & (
  | { rerun_id: number | null; outcome: null | "done"; reason: null }
  | { rerun_id: number; outcome: "skipped" | "failed"; reason: string }
);

function mergeRuns(db: Database, pullRequestId: number): MergeWorkflowRun[] {
  return db
    .query<MergeRunRow, [number]>(
      `SELECT 'workflow' AS kind, run.id, run.source_id, run.github_repo, run.workflow AS name, run.state, run.attempt, run.url,
        rerun.id AS rerun_id, rerun.outcome, rerun.reason
      FROM workflow_run AS run JOIN pull_request AS pr ON pr.github_repo = run.github_repo AND pr.merge_sha = run.commit_sha
      LEFT JOIN workflow_rerun AS rerun ON rerun.id = (
        SELECT id FROM workflow_rerun WHERE workflow_run_id = run.id AND (outcome IS NULL OR attempt = run.attempt) ORDER BY id DESC LIMIT 1
      )
      WHERE pr.id = ? AND run.event = 'push'`,
    )
    .all(pullRequestId)
    .map(({ rerun_id, outcome, reason, ...run }): MergeWorkflowRun => {
      const url = run.url || `https://github.com/${run.github_repo}/actions/runs/${run.source_id}`;
      if (rerun_id === null || outcome === "done") return { ...run, url, rerun: null };
      const rerun = reason === null ? { id: rerun_id, outcome: null, reason } : { id: rerun_id, outcome, reason };
      return { ...run, url, rerun };
    })
    .sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
}

/** The newest PR of the rows, as `IssueDetail` describes it. */
function newestOf(db: Database, rows: WorkRows | UnstartedRows): IssueDetail["newest"] {
  const newest = "pullRequests" in rows ? newestPullRequest(rows.pullRequests) : undefined;
  if (!("pullRequests" in rows) || newest === undefined) return null;
  const { id, number, head_sha, merge_sha, base_branch } = newest;
  const byName = (runs: NamedRun[]) => runs.toSorted((a, b) => a.name.localeCompare(b.name));
  const rungState = (rungId: number): CiState => {
    if (!rows.deployments.some((d) => d.rung_id === rungId && d.commit_sha === merge_sha)) return "queued";
    const qa = rows.qaRuns.find((q) => q.rung_id === rungId && q.commit_sha === merge_sha);
    if (qa === undefined || (qa.result === "pass" && qa.qa_check !== null && qa.check === null)) return "running";
    return qa.result === "fail" || (qa.check !== null && qa.check.exit_code !== 0) ? "failed" : "passed";
  };
  return {
    number,
    head_sha,
    merge_sha,
    base_branch,
    ci: byName(ciOf(rows, newest)),
    merge_runs: merge_sha === null || newest.push_runs_read === null ? [] : mergeRuns(db, id),
    rungs: merge_sha === null ? [] : rows.rungs.toSorted((a, b) => rungNames.indexOf(a.name) - rungNames.indexOf(b.name)).map((rung) => ({ kind: "rung", name: rung.name, state: rungState(rung.id) })),
    threads: rows.threads.filter((thread) => thread.pull_request_id === id).length,
    qa_at: db.query<{ at: number | null }, [number, string | null]>("SELECT max(reported_at) AS at FROM qa_run WHERE work_id = (SELECT work_id FROM pull_request WHERE id = ?) AND commit_sha = ?").get(id, merge_sha)?.at ?? null,
  };
}

/** The work. A promotion to prod that waits for the yes of the user shows that reason, and a mergeable stage comes with the merge action of its PR. */
export function readWork(db: Database, config: Config): Work {
  const named = db.query<Omit<Repo, "owner">, [string]>("SELECT id, name FROM repo WHERE name IN (SELECT value FROM json_each(?))").all(repoNames(config.repos));
  const repos = config.repos.flatMap((entry): Repo[] => named.filter(({ name }) => name === entry.name).map((row) => ({ ...row, owner: ownerOf(entry) })));
  const repoIds = JSON.stringify(repos.map(({ id }) => id));
  // One read gives the open and the closed Issues, so an Issue that closes at that time is in one of the two lists.
  const rows = db
    .query<Omit<IssueWork, "short_status" | "assignees" | "labels" | "blockers" | "stage" | "older_open" | "merge" | "write_pending"> & { tracker: TrackerName; assignees: string; labels: string; write_pending: number }, [string, string]>(
      `SELECT id, repo_id, tracker, ${shownProject} AS project_id, key, title, state, json_extract(status, '$.name') AS status, status_position, phase, ${estimateLabel} AS estimate, url, labels,
        (SELECT json_group_array(value ->> 'name') FROM json_each(issue.assignees)) AS assignees,
        (SELECT max(observed_at) FROM signal WHERE signal.wait_rung_id IS NULL AND (signal.issue_id = issue.id OR signal.pull_request_id IN (${pullRequestsOf("issue.id")}))) AS changed_at,
        (SELECT agent_id FROM work WHERE work.issue_id = issue.id) AS agent_id,
        coalesce((SELECT outcome IS NULL FROM write WHERE write.issue_id = issue.id AND write.value IS NOT NULL ORDER BY write.id DESC LIMIT 1), 0) AS write_pending
      FROM issue WHERE ${shownIssue} OR (issue.repo_id IN (SELECT value FROM json_each(?)) AND issue.phase IN ('completed', 'cancelled', 'duplicate'))`,
    )
    .all(repoIds, repoIds)
    .map(({ tracker, assignees, labels, ...issue }) => ({
      ...issue,
      short_status: tracker === "linear" && issue.status !== null ? (config.linear.status_names.get(issue.status) ?? null) : null,
      assignees: JSON.parse(assignees) as string[],
      labels: JSON.parse(labels) as string[],
      write_pending: issue.write_pending === 1,
    }));
  const hasStage = ({ state, agent_id }: (typeof rows)[number]) => state === "open" || agent_id !== null;
  const issues = rows.filter(hasStage);
  const shownAgents = new Set(issues.map((issue) => issue.agent_id));
  const agents = readAgents(db, config).filter((agent) => repos.some(({ name }) => name === agent.repo) || shownAgents.has(agent.id));
  return {
    repos,
    projects: db.query<ProjectRow, []>("SELECT id, title, url FROM project").all(),
    issues: issues.map((issue) => {
      const own = readIssueRows(db, issue.id);
      return { ...issue, blockers: issue.state === "open" ? openBlockers(own) : [], ...progressOf(db, config, own) };
    }),
    closed: rows.filter((issue) => !hasStage(issue)).map((issue) => ({ ...issue, blockers: [], stage: null, older_open: false, merge: null })),
    requests: db
      .query<Omit<RequestWork, "stage" | "older_open" | "merge">, [string]>(
        `SELECT work.id, agent.repo_id, work.request, work.agent_id,
          (SELECT max(observed_at) FROM signal WHERE signal.wait_rung_id IS NULL AND signal.pull_request_id IN (SELECT id FROM pull_request WHERE pull_request.work_id = work.id)) AS changed_at
        FROM work JOIN agent ON agent.id = work.agent_id WHERE work.request IS NOT NULL AND agent.repo_id IN (SELECT value FROM json_each(?)) ORDER BY work.id`,
      )
      .all(repoIds)
      .map((request) => ({ ...request, ...progressOf(db, config, readWorkRows(db, request.id)) })),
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
 * The detail of one Issue, also of an Issue that left the work, with its stage as `readWork` gives it, which is null for
 * a closed Issue that no agent has, its PRs newest first, and its signals oldest first, in one read of the database, because telemetry can end
 * the agent at that time. An ID with no Issue throws.
 */
export function readIssueDetail(db: Database, config: Config, issueId: number): IssueDetail {
  return db.transaction((): IssueDetail => {
    const issue = db.query<{ repo: string; url: string; state: IssueWork["state"] }, [number]>("SELECT repo.name AS repo, issue.url, issue.state FROM issue JOIN repo ON repo.id = issue.repo_id WHERE issue.id = ?").get(issueId);
    if (issue === null) throw new Error(`No Issue has the ID ${issueId}.`);
    const work = db
      .query<{ id: number; agent_id: number; started_at: number | null }, [number]>("SELECT work.id, work.agent_id, agent.started_at FROM work JOIN agent ON agent.id = work.agent_id WHERE work.issue_id = ?")
      .get(issueId);
    const rows = readIssueRows(db, issueId);
    return {
      repo: issue.repo,
      close_issue: gateSettingOf(config.gates, config.repos.find(({ name }) => name === issue.repo) ?? { github: [] }, "close_issue").mode,
      url: issue.url,
      ...(issue.state === "closed" && work === null ? { stage: null, older_open: false, merge: null } : progressOf(db, config, rows)),
      pullRequests: db
        .query<IssueDetail["pullRequests"][number], [number]>(
          `SELECT number, 'https://github.com/' || github_repo || '/pull/' || number AS url, state FROM pull_request WHERE id IN (${pullRequestsOf("?1")}) ORDER BY opened_at DESC, id DESC`,
        )
        .all(issueId),
      blockers: issue.state === "open" ? openBlockers(rows) : [],
      newest: newestOf(db, rows),
      signals: db
        .query<IssueDetail["signals"][number], [number]>(
          `SELECT step, observed_at, fact, url FROM signal WHERE issue_id = ?1 OR pull_request_id IN (${pullRequestsOf("?1")})
            ORDER BY observed_at, id`,
        )
        .all(issueId),
      agent_id: work?.agent_id ?? null,
      started_at: work?.started_at ?? null,
      done_at: work === null ? null : (doneAt(db, work.id) ?? null),
      ended:
        db
          .query<LastEnd, [number, number | null]>("SELECT reason, ended_at FROM agent_end WHERE CASE WHEN ?2 IS NULL THEN issue_id = ?1 ELSE agent_id = ?2 AND (issue_id IS NULL OR issue_id = ?1) END ORDER BY ended_at DESC, id DESC LIMIT 1")
          .get(issueId, work?.agent_id ?? null) ?? undefined,
    };
  })();
}

/**
 * An Issue of a new Project agent, with the name of its Repo, the keys of the Issues that block it in the Tracker,
 * and whether it is ready: no open Issue with no merged PR blocks it now.
 */
export type ProjectIssue = Omit<IssueRow, "agent_id"> & { blockers: string[]; ready: boolean };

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
