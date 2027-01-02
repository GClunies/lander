import type { Database } from "bun:sqlite";
import type { IssueRow } from "./agent.ts";
import { type ConfigRepos, repoNames } from "./config/load.ts";
import { readIssueRows } from "./rows.ts";
import { hasSignal, recordSignal } from "./signal.ts";
import { openBlockers } from "./stage.ts";

/** A Project of a Tracker. */
export type ProjectRow = { id: number; title: string; url: string };

/**
 * An Issue of a new Project agent, with the name of its Repo, the keys of the Issues that block it in the Tracker,
 * and whether it is ready: no open Issue with no merged PR blocks it now.
 */
export type ProjectIssue = Omit<IssueRow, "agent_id"> & { blockers: string[]; ready: boolean };

type Link = { issue_id: number; prefix: string; active: number; blocker: string; key: string; url: string; tracker: "github" | "linear"; ready_candidate: number };

/** The blocked-by pairs and their eligibility, shared by the write and delivery of signals. */
const links = `SELECT issue.id AS issue_id, issue.key, issue.url, issue.tracker, blocker.key AS blocker,
  'blocked_by:' || issue.tracker || ':' || issue.source_id || ':' || blocker.source_id || ':' AS prefix,
  blocker.state = 'open' AND NOT EXISTS (SELECT 1 FROM work JOIN pull_request ON pull_request.work_id = work.id
    WHERE work.issue_id = blocker.id AND pull_request.state = 'merged') AS active,
  issue.state = 'open' AND NOT EXISTS (SELECT 1 FROM pull_request WHERE work_id = work.id) AS ready_candidate
  FROM blocked_by JOIN issue ON issue.id = blocked_by.issue_id JOIN issue AS blocker ON blocker.id = blocked_by.blocker_id
  JOIN work ON work.issue_id = issue.id WHERE NOT EXISTS (SELECT 1 FROM agent_end WHERE agent_id = work.agent_id)`;

/** A pending start or wait applies only to the latest transition of the Issue or blocker pair. */
export const currentBlockerAction = `(signal.source_id NOT GLOB 'ready:*' OR (
    issue.state = 'open' AND NOT EXISTS (SELECT 1 FROM pull_request WHERE work_id = work.id)
    AND NOT EXISTS (SELECT 1 FROM (${links}) AS link WHERE link.issue_id = issue.id AND link.active)
    AND signal.id = (SELECT max(id) FROM signal WHERE issue_id = issue.id AND source_id GLOB 'ready:*')))
  AND (signal.source_id NOT GLOB 'blocked_by:*' OR EXISTS (
    SELECT 1 FROM (${links}) AS link WHERE link.issue_id = issue.id AND link.active
      AND signal.id = (SELECT max(id) FROM signal WHERE source_id GLOB link.prefix || '*')))`;

export const blockerAction = "Do not start it before its blocker is done, and ask the user if you started it already";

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

/** A transition can repeat after a reopen. Old ready IDs ended with PR IDs rather than a count. */
function nextSignal(db: Database, prefix: string): string {
  const count = db.query<{ n: number }, [string]>("SELECT count(*) AS n FROM signal WHERE source_id GLOB ?").get(`${prefix}*`)?.n ?? 0;
  let next = count + 1;
  while (hasSignal(db, `${prefix}${next}`)) next++;
  return `${prefix}${next}`;
}

/**
 * Compares blocker pairs around one write. A new link gets its signal from the Tracker writer. An existing link can
 * start blocking again when its blocker reopens. Only losing the last active link makes an unstarted Issue ready.
 */
export function recordUnblocked<T>(db: Database, now: () => number, run: () => T): T {
  const pairs = db.query<Link, []>(`${links} ORDER BY issue.id, blocker.id`);
  return db.transaction(() => {
    const before = new Map(pairs.all().map((link) => [link.prefix, link]));
    const result = run();
    if (before.size === 0) return result;
    const lost = new Set([...before.values()].filter((link) => link.active && link.ready_candidate).map((link) => link.issue_id));
    for (const { issue_id, prefix, active, blocker, key, url, tracker } of pairs.all()) {
      if (!active) continue;
      lost.delete(issue_id);
      if (before.get(prefix)?.active !== 0) continue;
      recordSignal(db, {
        source_id: nextSignal(db, `${prefix}reopened:`),
        observed_at: now(),
        pull_request_id: null,
        issue_id,
        origin: tracker === "github" ? "GitHub" : "Linear",
        fact: `${blocker} blocks ${key}`,
        action: blockerAction,
        url,
        step: "ready",
      });
    }
    for (const id of lost) {
      const issue = db.query<{ key: string; url: string }, [number]>(
        `SELECT issue.key, issue.url FROM issue JOIN work ON work.issue_id = issue.id WHERE issue.id = ? AND issue.state = 'open'
        AND NOT EXISTS (SELECT 1 FROM pull_request WHERE work_id = work.id)`,
      ).get(id);
      if (issue === null) continue;
      const { key, url } = issue;
      recordSignal(db, {
        source_id: nextSignal(db, `ready:${id}:`),
        observed_at: now(),
        pull_request_id: null,
        issue_id: id,
        origin: "Lander",
        fact: `${key} is ready, because no Issue blocks it now`,
        action: "Start it",
        url,
        step: "ready",
      });
    }
    return result;
  }).immediate();
}
