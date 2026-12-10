import type { Database } from "bun:sqlite";
import type { Config } from "../../core/config/load.ts";
import { readPayloadRows } from "../../core/rows.ts";
import { recordSignal, type Signal } from "../../core/signal.ts";
import { isFinal, stage } from "../../core/stage.ts";
import { type GitHub, GitHubError } from "../github.ts";
import { githubIssues } from "./github-issues.ts";
import { type Linear, LinearRequestError } from "./linear.ts";
import { linearIssues } from "./linear-issues.ts";
import { linkPullRequest } from "../pull-request.ts";
import type { Tracker, TrackerIssue } from "./tracker.ts";

type Poll = { db: Database; github: GitHub; warn: (message: string) => void; now: () => number };
type TrackerName = Tracker["name"];
/** A source of Issues, a GitHub repository or a Linear team, with the ID of the row of its Repo. */
type Source = { source: string; repo_id: number };
/** The row of an Issue. `labels` is the JSON array of the names of its labels. */
type IssueRow = { id: number; repo_id: number; project_id: number | null; key: string; title: string; body: string; url: string; state: "open" | "closed"; labels: string };

const issueColumns = ["repo_id", "project_id", "key", "title", "body", "url", "state", "labels"] as const;

/**
 * The part of the ID of a signal that names the new values of a row: the time of the change in the Tracker, and a
 * digest of the values, because a Tracker can change a value, for example the Project of an Issue, with no new time.
 */
function version(updatedAt: string, values: Record<string, string | number | null>): string {
  return `${updatedAt}:${Bun.hash(JSON.stringify(values)).toString(36)}`;
}

/** Inserts a row, or updates the row `id`, and gives the ID of the row. The names of `values` are columns of the table. */
function save(db: Database, table: "project" | "issue", id: number | null, values: Record<string, string | number | null>): number {
  const columns = Object.keys(values);
  if (id === null) {
    return Number(db.query(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map((column) => `$${column}`).join(", ")})`).run(values).lastInsertRowid);
  }
  db.query(`UPDATE ${table} SET ${columns.map((column) => `${column} = $${column}`).join(", ")} WHERE id = $id`).run({ ...values, id });
  return id;
}

function writeRepo(db: Database, name: string): number {
  const old = db.query<{ id: number }, [string]>("SELECT id FROM repo WHERE name = ?").get(name);
  return old?.id ?? Number(db.run("INSERT INTO repo (name) VALUES (?)", [name]).lastInsertRowid);
}

/** Writes the signal of a change of a Tracker, in the transaction of the write of its row. */
function signal(poll: Poll, change: Omit<Signal, "observed_at" | "pull_request_id">): void {
  recordSignal(poll.db, { ...change, observed_at: poll.now(), pull_request_id: null });
}

/** Writes a Project, and gives the ID of its row. A new or a changed Project gets a signal. */
function writeProject(poll: Poll, tracker: TrackerName, project: NonNullable<TrackerIssue["project"]>): number {
  const old = poll.db
    .query<{ id: number; title: string; url: string }, [string, string]>("SELECT id, title, url FROM project WHERE tracker = ? AND source_id = ?")
    .get(tracker, project.source_id);
  if (old !== null && old.title === project.title && old.url === project.url) return old.id;
  const values = { title: project.title, url: project.url };
  const id = save(poll.db, "project", old?.id ?? null, { ...values, tracker, source_id: project.source_id });
  signal(poll, {
    source_id: `project:${tracker}:${project.source_id}:${version(project.updated_at, values)}`,
    issue_id: null,
    fact: old === null ? `found the Project ${project.title}` : `the Project ${project.title} changed`,
    url: project.url,
  });
  return id;
}

/** Writes an Issue and its Project, and gives the ID of the row of the Issue. A new or a changed Issue gets a signal. */
function writeIssue(poll: Poll, tracker: TrackerName, issue: TrackerIssue, repo_id: number): number {
  const row = {
    repo_id,
    project_id: issue.project === null ? null : writeProject(poll, tracker, issue.project),
    key: issue.key,
    title: issue.title,
    body: issue.body,
    url: issue.url,
    state: issue.state,
    labels: JSON.stringify(issue.labels),
  };
  const old = poll.db
    .query<IssueRow, [string, string]>("SELECT id, repo_id, project_id, key, title, body, url, state, labels FROM issue WHERE tracker = ? AND source_id = ?")
    .get(tracker, issue.source_id);
  if (old !== null && issueColumns.every((column) => old[column] === row[column])) return old.id;
  const id = save(poll.db, "issue", old?.id ?? null, { ...row, tracker, source_id: issue.source_id });
  signal(poll, {
    source_id: `issue:${tracker}:${issue.source_id}:${version(issue.updated_at, row)}`,
    issue_id: id,
    fact: old === null || old.state !== row.state ? `${issue.key} is ${issue.state}` : `${issue.key} changed`,
    url: issue.url,
  });
  return id;
}

/**
 * Writes the blocked-by links of an Issue to each of its blockers that has a row. A blocker with no row is in no source
 * of the config, or it closed before telemetry saw it, so it blocks nothing. A new link and a removed link get a signal.
 */
function writeBlockers(poll: Poll, tracker: TrackerName, issue: TrackerIssue, id: number): void {
  const rowOf = poll.db.query<{ id: number; key: string; source_id: string }, [string, string]>("SELECT id, key, source_id FROM issue WHERE tracker = ? AND source_id = ?");
  const wanted = [...new Set(issue.blockers)].flatMap((blocker) => rowOf.get(tracker, blocker) ?? []);
  const linked = poll.db
    .query<{ id: number; key: string; source_id: string }, [number]>(
      "SELECT issue.id, issue.key, issue.source_id FROM blocked_by JOIN issue ON issue.id = blocked_by.blocker_id WHERE blocked_by.issue_id = ?",
    )
    .all(id);
  const link = (blocker: { key: string; source_id: string }, change: "added" | "removed", fact: string) =>
    signal(poll, { source_id: `blocked_by:${tracker}:${issue.source_id}:${blocker.source_id}:${change}:${issue.updated_at}`, issue_id: id, fact, url: issue.url });
  for (const blocker of wanted.filter((row) => !linked.some((other) => other.id === row.id))) {
    poll.db.run("INSERT INTO blocked_by (issue_id, blocker_id) VALUES (?, ?)", [id, blocker.id]);
    link(blocker, "added", `${blocker.key} blocks ${issue.key}`);
  }
  for (const blocker of linked.filter((row) => !wanted.some((other) => other.id === row.id))) {
    poll.db.run("DELETE FROM blocked_by WHERE issue_id = ? AND blocker_id = ?", [id, blocker.id]);
    link(blocker, "removed", `${blocker.key} no longer blocks ${issue.key}`);
  }
}

/** Runs one read of a Tracker. A GitHubError or a LinearRequestError gives a warning, and the poll goes on. */
async function attempt<T>(poll: Poll, read: () => Promise<T>): Promise<T | undefined> {
  try {
    return await read();
  } catch (error) {
    if (!(error instanceof GitHubError || error instanceof LinearRequestError)) throw error;
    poll.warn(error.message);
    return undefined;
  }
}

/** Writes each new PR of each Issue that has a payload, so that telemetry follows the PR. An Issue with no payload has no PR row. */
async function linkPullRequests(poll: Poll, tracker: TrackerName, issues: TrackerIssue[]): Promise<void> {
  const payloadOf = poll.db.query<{ id: number }, [string, string]>(
    "SELECT payload.id FROM payload JOIN issue ON issue.id = payload.issue_id WHERE issue.tracker = ? AND issue.source_id = ?",
  );
  const known = poll.db.query<{ id: number }, [string, number]>("SELECT id FROM pull_request WHERE github_repo = ? AND number = ?");
  for (const issue of issues) {
    const payload = payloadOf.get(tracker, issue.source_id);
    if (payload === null) continue;
    for (const ref of issue.pullRequests) {
      if (known.get(ref.github_repo, ref.number) === null) await attempt(poll, () => linkPullRequest(poll.db, poll.github, poll.now, payload.id, ref));
    }
  }
}

async function pollTracker(poll: Poll, tracker: Tracker, sources: Source[]): Promise<void> {
  const repoOf = new Map(sources.map(({ source, repo_id }) => [source.toLowerCase(), repo_id]));
  const open: TrackerIssue[] = [];
  for (const { source } of sources) open.push(...((await attempt(poll, () => tracker.open(source))) ?? []));
  // An Issue that was open, and that the Tracker no longer gives as open, closed or moved. Its read tells which. A closed Issue whose
  // payload is not in a final stage is read too, because its next PR, for example a fix PR after a QA failure, links to it.
  const seen = new Set(open.map((issue) => issue.source_id));
  const gone = poll.db
    .query<{ source_id: string; state: "open" | "closed"; payload_id: number | null }, [string, string]>(
      "SELECT issue.source_id, issue.state, payload.id AS payload_id FROM issue LEFT JOIN payload ON payload.issue_id = issue.id WHERE issue.tracker = ? AND issue.repo_id IN (SELECT value FROM json_each(?)) AND (issue.state = 'open' OR payload.id IS NOT NULL)",
    )
    .all(tracker.name, JSON.stringify([...new Set(repoOf.values())]))
    .filter(({ source_id, state, payload_id }) => !seen.has(source_id) && (state === "open" || (payload_id !== null && !isFinal(stage(readPayloadRows(poll.db, payload_id))))))
    .map((row) => row.source_id);
  const current = gone.length === 0 ? [] : ((await attempt(poll, () => tracker.current(gone))) ?? []);
  const issues = [...open, ...current].flatMap((issue) => {
    const repo_id = repoOf.get(issue.source.toLowerCase());
    return repo_id === undefined ? [] : [{ issue, repo_id }];
  });
  poll.db.transaction(() => {
    const written = issues.map(({ issue, repo_id }) => ({ issue, id: writeIssue(poll, tracker.name, issue, repo_id) }));
    for (const { issue, id } of written) writeBlockers(poll, tracker.name, issue, id);
  })();
  await linkPullRequests(poll, tracker.name, issues.map(({ issue }) => issue));
}

/**
 * Reads the open Issues of each GitHub repository and each Linear team of each Repo, and writes the Repos, the
 * Projects, the Issues with their labels, the blocked-by links, and the PRs of each Issue that has a payload. Each row
 * that changed gets one signal, so a poll that sees no change writes nothing. RateLimited of GitHub stops the poll.
 */
export async function pollIssues(
  db: Database,
  clients: { github: GitHub; linear: Linear },
  repos: Pick<Config["repos"][number], "name" | "github" | "linear">[],
  warn: (message: string) => void,
  now: () => number,
): Promise<void> {
  const poll: Poll = { db, github: clients.github, warn, now };
  const rows = repos.map((repo) => ({ repo, id: writeRepo(db, repo.name) }));
  for (const tracker of [githubIssues(clients.github), linearIssues(clients.linear)]) {
    const sources = rows.flatMap(({ repo, id }) => repo[tracker.name].map((source) => ({ source, repo_id: id })));
    if (sources.length > 0) await pollTracker(poll, tracker, sources);
  }
}
