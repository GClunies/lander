import type { Database } from "bun:sqlite";
import { type AgentRow, type IssueRow, projectReviewAgents } from "./agent.ts";
import { type ConfigRepos, repoNames } from "./config/load.ts";
import type { Claim } from "./review-queue.ts";
import { readIssueRows, type PullRequestRow } from "./rows.ts";
import { newestPullRequest, openBlockers } from "./stage.ts";

/** A Project of a Tracker. */
export type ProjectRow = { id: number; title: string; url: string };

/**
 * An Issue of a new Project agent, with the name of its Repo, the keys of the Issues that block it in the Tracker,
 * and whether it is ready: no open Issue with no merged PR blocks it now.
 */
export type ProjectIssue = Omit<IssueRow, "agent_id"> & { blockers: string[]; ready: boolean };

type ReadyIssue = { id: number; key: string; url: string };

/** A merged change PR or fix PR of an agent, with its link and its merge commit. */
type MergedPullRequest = { id: number; github_repo: string; number: number; url: string; merge_sha: string };

/** An Issue of a Project review with its merged PRs. A closed Issue with no merged PR of an agent has none. */
type ReviewedIssue = { id: number; key: string; title: string; url: string; pullRequests: MergedPullRequest[] };

/**
 * A review of how the merged changes of the Issues of a Project in one Repo fit together as one result. It is offered while it has no
 * agent, and then its Issues are the Issues of the Project in the Repo now, each with its merged PRs. It runs while its agent runs, and
 * then each Issue of the Project in the Repo and each Issue of a PR that it covers has only the merged PRs that it covers.
 */
export type ProjectReview = { project: ProjectRow; repo: string; issues: ReviewedIssue[]; agent: AgentRow | undefined };

/** One Issue of a Project in a Repo, as the offer of a Project review reads it: whether it is closed, and its change PRs and fix PRs. */
export type MemberRows = { closed: boolean; pullRequests: readonly Pick<PullRequestRow, "id" | "opened_at" | "state">[] };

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

/**
 * The IDs of the merged PRs that a Project review of a Project in a Repo is offered for, or undefined when none is offered. The Project is
 * done in the Repo when the newest change PR or fix PR of each of its Issues there merged, or the Issue is closed and its newest PR is not
 * open, so a fix PR of a closed Issue keeps the Project not done. Then each merged PR of its Issues is the set of merges, and a review is
 * offered when the set has a PR and no Project review of the Project in the Repo, `reviewed`, covers each PR of the set.
 */
export function offeredSet(issues: readonly MemberRows[], reviewed: readonly ReadonlySet<number>[]): number[] | undefined {
  const done = issues.every(({ closed, pullRequests }) => {
    const newest = newestPullRequest(pullRequests)?.state;
    return newest === "merged" || (closed && newest !== "open");
  });
  const merged = issues.flatMap(({ pullRequests }) => pullRequests.flatMap(({ id, state }) => (state === "merged" ? [id] : [])));
  if (!done || merged.length === 0 || reviewed.some((set) => merged.every((id) => set.has(id)))) return undefined;
  return merged;
}

/** The IDs of the merged PRs of the Project review. */
export function pullRequestIdsOf({ issues }: Pick<ProjectReview, "issues">): number[] {
  return issues.flatMap(({ pullRequests }) => pullRequests.map(({ id }) => id));
}

type IssueFields = Omit<ReviewedIssue, "pullRequests">;
type IssuePullRequest = Pick<PullRequestRow, "id" | "number" | "opened_at" | "state" | "merge_sha"> & { github_repo: string; url: string };

/** A row of `project_review`, with the IDs of the merged PRs that it covers. */
type ReviewRow = { id: number; project: ProjectRow; repo: string; agent_id: number | null; covers: ReadonlySet<number> };

/** The change PRs and fix PRs of each Issue of the Repos, by the ID of the Issue, oldest first. */
function pullRequestsByIssue(db: Database, names: string): Map<number, IssuePullRequest[]> {
  const rows = db
    .query<IssuePullRequest & { issue_id: number }, [string]>(
      `SELECT pull_request.id, pull_request.github_repo, pull_request.number, pull_request.opened_at, pull_request.state, pull_request.merge_sha, work.issue_id,
        'https://github.com/' || pull_request.github_repo || '/pull/' || pull_request.number AS url
      FROM pull_request JOIN work ON work.id = pull_request.work_id JOIN issue ON issue.id = work.issue_id JOIN repo ON repo.id = issue.repo_id
      WHERE repo.name IN (SELECT value FROM json_each(?)) ORDER BY pull_request.id`,
    )
    .all(names);
  return Map.groupBy(rows, ({ issue_id }) => issue_id);
}

/** The Issue with each of its merged PRs that `kept` keeps. */
function reviewedIssue(issue: IssueFields, pullRequests: readonly IssuePullRequest[], kept: (id: number) => boolean): ReviewedIssue {
  const merged = pullRequests.flatMap(({ id, github_repo, number, url, merge_sha }) => (merge_sha === null || !kept(id) ? [] : [{ id, github_repo, number, url, merge_sha }]));
  return { id: issue.id, key: issue.key, title: issue.title, url: issue.url, pullRequests: merged };
}

/** Each row of `project_review`, oldest first: a skip, a review that runs, or a review that the user ended. */
function reviewRows(db: Database): ReviewRow[] {
  const links = db.query<{ project_review_id: number; pull_request_id: number }, []>("SELECT project_review_id, pull_request_id FROM project_review_pull_request").all();
  const covers = Map.groupBy(links, ({ project_review_id }) => project_review_id);
  return db
    .query<Omit<ReviewRow, "project" | "covers"> & { project_id: number; title: string; url: string }, []>(
      `SELECT project_review.id, project.id AS project_id, project.title, project.url, repo.name AS repo, project_review.agent_id
      FROM project_review JOIN project ON project.id = project_review.project_id JOIN repo ON repo.id = project_review.repo_id ORDER BY project_review.id`,
    )
    .all()
    .map(({ project_id, title, url, ...row }) => ({ ...row, project: { id: project_id, title, url }, covers: new Set((covers.get(row.id) ?? []).map(({ pull_request_id }) => pull_request_id)) }));
}

/** Each Project review of the Repos that runs, oldest first, with its row. */
function runningRows(db: Database, repos: ConfigRepos, rows: readonly ReviewRow[]): { row: ReviewRow; agent: AgentRow }[] {
  const agents = projectReviewAgents(db, repos);
  return rows.flatMap((row) => {
    const agent = agents.find(({ id }) => id === row.agent_id);
    return agent === undefined ? [] : [{ row, agent }];
  });
}

/**
 * The Project reviews of the Repos, by the title of the Project and the name of the Repo: of one Project in one Repo, each one that runs,
 * oldest first, with each Issue of the Project in the Repo and each Issue of a PR that it covers, each with only the merged PRs that it
 * covers, and then the one that is offered, with each Issue of the Project in the Repo. So a review that starts keeps the place of its
 * offer. Each Issue counts for each Project that it belongs to, not only for its first Project. Nothing stores an offer, so a second read
 * of the same rows gives the same offers.
 */
export function readProjectReviews(db: Database, repos: ConfigRepos): ProjectReview[] {
  const names = repoNames(repos);
  const pullRequests = pullRequestsByIssue(db, names);
  const rows = reviewRows(db);
  const coveredIssues = db.query<IssueFields, [number]>(
    `SELECT DISTINCT issue.id, issue.key, issue.title, issue.url FROM project_review_pull_request
      JOIN pull_request ON pull_request.id = project_review_pull_request.pull_request_id JOIN work ON work.id = pull_request.work_id JOIN issue ON issue.id = work.issue_id
    WHERE project_review_pull_request.project_review_id = ? ORDER BY issue.id`,
  );
  const members = db
    .query<IssueFields & { project_id: number; repo: string; state: "open" | "closed" }, [string]>(
      `SELECT issue_project.project_id, repo.name AS repo, issue.id, issue.key, issue.title, issue.url, issue.state
      FROM issue_project JOIN issue ON issue.id = issue_project.issue_id JOIN repo ON repo.id = issue.repo_id
      WHERE repo.name IN (SELECT value FROM json_each(?)) ORDER BY issue.id`,
    )
    .all(names);
  const groups = db
    .query<ProjectRow & { repo: string }, [string]>(
      `SELECT DISTINCT project.id, project.title, project.url, repo.name AS repo
      FROM issue_project JOIN project ON project.id = issue_project.project_id JOIN issue ON issue.id = issue_project.issue_id JOIN repo ON repo.id = issue.repo_id
      WHERE repo.name IN (SELECT value FROM json_each(?))`,
    )
    .all(names);
  const groupOf = (projectId: number, repo: string) => members.filter((member) => member.project_id === projectId && member.repo === repo);
  // A review that runs lists each Issue of the Project in the Repo now, so a closed Issue with no PR of an agent stays on its line, and each
  // Issue of a PR that it covers. Nothing stores the Issues of a start, so its count of Issues follows the Project in the Tracker.
  const running = runningRows(db, repos, rows).map(({ row, agent }): ProjectReview => {
    const group = groupOf(row.project.id, row.repo);
    const issues = [...group, ...coveredIssues.all(row.id).filter(({ id }) => !group.some((member) => member.id === id))].toSorted((a, b) => a.id - b.id);
    return { project: row.project, repo: row.repo, issues: issues.map((issue) => reviewedIssue(issue, pullRequests.get(issue.id) ?? [], (id) => row.covers.has(id))), agent };
  });
  const offered = groups.flatMap(({ repo, ...project }): ProjectReview[] => {
    const group = groupOf(project.id, repo);
    const issueRows = group.map((member) => ({ closed: member.state === "closed", pullRequests: pullRequests.get(member.id) ?? [] }));
    const reviewed = rows.filter((row) => row.project.id === project.id && row.repo === repo).map(({ covers }) => covers);
    const set = offeredSet(issueRows, reviewed);
    if (set === undefined) return [];
    const offers = new Set(set);
    return [{ project, repo, issues: group.map((member) => reviewedIssue(member, pullRequests.get(member.id) ?? [], (id) => offers.has(id))), agent: undefined }];
  });
  return [...running, ...offered].toSorted(
    (a, b) => a.project.title.localeCompare(b.project.title) || a.repo.localeCompare(b.repo) || a.project.id - b.project.id,
  );
}

/** Writes a Project review of the Project in the Repo with no agent, which covers the merged PRs of the review, so its offer ends. */
export function skipProjectReview(db: Database, review: Pick<ProjectReview, "project" | "repo" | "issues">, now: number): void {
  db.transaction(() => {
    const row = db
      .query<never, [number, number, number, string]>("INSERT INTO project_review (project_id, repo_id, made_at, ended_at) SELECT ?, id, ?, ? FROM repo WHERE name = ?")
      .run(review.project.id, now, now, review.repo);
    const link = db.query<never, [number, number]>("INSERT INTO project_review_pull_request (project_review_id, pull_request_id) VALUES (?, ?)");
    for (const id of pullRequestIdsOf(review)) link.run(Number(row.lastInsertRowid), id);
  }).immediate();
}

/** Ends the Project review of the agent, so the agent no longer runs for Lander. The merged PRs that it covers stay covered. */
export function endProjectReview(db: Database, agentId: number, now: number): void {
  db.query<never, [number, number]>("UPDATE project_review SET ended_at = ? WHERE agent_id = ? AND ended_at IS NULL").run(now, agentId);
}

/**
 * Claims the start of the Project review of the Project in the Repo for the process `pid`, before its tab opens, as `claimReview` claims
 * a PR. A Project review that runs and covers each merged PR of the review gets no claim, and the claim of a process that runs, as `alive`
 * tells, holds the Project in the Repo. The claim of a process that stopped during its start is stale, so the new claim replaces it.
 */
export function claimProjectReview(db: Database, repos: ConfigRepos, review: Pick<ProjectReview, "project" | "repo" | "issues">, pid: number, alive: (pid: number) => boolean): Claim {
  return db
    .transaction((): Claim => {
      const ids = pullRequestIdsOf(review);
      const running = runningRows(db, repos, reviewRows(db)).find(
        ({ row }) => row.project.id === review.project.id && row.repo === review.repo && ids.every((id) => row.covers.has(id)),
      );
      if (running !== undefined) return { kind: "running", agent: running.agent };
      const held = db
        .query<{ pid: number }, [number, string]>("SELECT pid FROM project_review_claim WHERE project_id = ? AND repo_id = (SELECT id FROM repo WHERE name = ?)")
        .get(review.project.id, review.repo);
      if (held !== null && alive(held.pid)) return { kind: "starting" };
      db.query<never, [number, number, string]>(
        "INSERT INTO project_review_claim (project_id, repo_id, pid) SELECT ?1, id, ?2 FROM repo WHERE name = ?3 ON CONFLICT (project_id, repo_id) DO UPDATE SET pid = excluded.pid",
      ).run(review.project.id, pid, review.repo);
      return { kind: "claimed" };
    })
    .immediate();
}

/** Removes the claim of the process `pid` on the Project in the Repo, when its start wrote the `agent` row or failed. */
export function releaseProjectReview(db: Database, review: Pick<ProjectReview, "project" | "repo">, pid: number): void {
  db.query<never, [number, string, number]>("DELETE FROM project_review_claim WHERE project_id = ? AND repo_id = (SELECT id FROM repo WHERE name = ?) AND pid = ?").run(
    review.project.id,
    review.repo,
    pid,
  );
}
