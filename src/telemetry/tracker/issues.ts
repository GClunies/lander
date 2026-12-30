import type { Database } from "bun:sqlite";
import type { Config } from "../../core/config/load.ts";
import type { TrackerName } from "../../core/config/user-file.ts";
import { followedId, readWorkRows } from "../../core/rows.ts";
import { deletedIssueSignal, recordSignal, type Signal } from "../../core/signal.ts";
import { isFinal, stage } from "../../core/stage.ts";
import type { Named } from "../../core/sync/values.ts";
import { shownIssue, shownProject } from "../../core/work.ts";
import { type GitHub, GitHubError } from "../github.ts";
import { githubIssues } from "./github-issues.ts";
import { type Linear, LinearRequestError } from "./linear.ts";
import { linearIssues } from "./linear-issues.ts";
import type { FailedRead } from "../process/background.ts";
import { agentOfText } from "../pull-request/facts.ts";
import { linkPullRequest, type Poll } from "../pull-request/pull-request.ts";
import type { Current, Tracker, TrackerComment, TrackerIssue, TrackerProject, TrackerProjectText } from "./tracker.ts";

/** What a write of a row needs: the database, and the clock of the signals. A poll and a send of a write both have them. */
type Writing = Pick<Poll, "db" | "now">;
/** What a poll of the Issues needs: the database, the GitHub client, the clock, and the way to report a read that failed. */
type Reading = Omit<Poll, "warn"> & { failed: (failure: FailedRead) => void };
/** A source of Issues, a GitHub repository or a Linear team, with the ID of the row of its Repo. */
type Source = { source: string; repo_id: number };
const issueColumns = ["repo_id", "source", "key", "title", "body", "url", "state", "labels", "assignees", "milestone", "workflow_state", "priority", "due_date", "estimate"] as const;
/** The row of an Issue. `labels` is the JSON array of the names of its labels, and each other value of a Tracker with its ID is JSON. */
type IssueRow = { id: number } & Record<(typeof issueColumns)[number], string | number | null>;

/** An Issue that a poll writes, with the ID of the row of its Repo, and the fact of its signal when the row is new or its state changes. */
type Written = { issue: TrackerIssue; repo_id: number; stateFact: string };
/** A row that a poll reads again by ID: it was open, or it has a work row whose stage is not final. */
type Gone = { id: number; repo_id: number; source: string; source_id: string; key: string; url: string; state: "open" | "closed" };
/** What a poll does with a row that no open read gives: write the Issue as the Tracker gives it, close the row with this signal, or nothing. */
type Verdict = { write: Written } | { close: { source_id: string; fact: string } } | null;
/**
 * The open reads of one poll of a Tracker: the ID of the Repo of each source whose read gave its Issues, each source whose read failed, so
 * the poll keeps its rows as they are, each source whose mark did not change, so its stored open rows are its open Issues, and the ID of
 * each Repo with a source whose read failed. A source is in lower case.
 */
type Reads = { read: Map<string, number>; kept: Set<string>; stored: ReadonlySet<string>; unread: Set<number> };

/**
 * The time after which a poll reads a source in full also when its mark did not change, so a change that moves no Issue in the list of
 * the source, for example the Status of a Project item, a deleted Issue, or a transfer, reaches the board in at most 5 minutes.
 */
const fullReadPeriod = 300_000;

/**
 * The sources that the last poll followed, the sorted JSON array of the `markKey` of each source of each Repo, and the mark of the
 * newest change of each source that a poll read in full with no failed read (`Tracker.newest`), with the time of the read of the mark,
 * by `markKey`. Only the memory of the telemetry process holds them, so the first poll of a run reads each source in full.
 */
export type SourceMarks = { followed: string; readonly marks: Map<string, { mark: string; read_at: number }> };

/** The marks of no source, for the first poll of a run. */
export function sourceMarks(): SourceMarks {
  return { followed: "", marks: new Map() };
}

/** A source with the mark that this poll read for it, or null, the time of that read, and whether the poll keeps its rows as they are. */
type Checked = Source & { mark: string | null; read_at: number; unchanged: boolean };

/** The key of a source in `SourceMarks`. The Repo is part of it, so a source that moves to another Repo of the config is read in full. */
function markKey(tracker: TrackerName, { source, repo_id }: Source): string {
  return `${tracker}:${repo_id}:${source.toLowerCase()}`;
}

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
function signal(poll: Writing, change: Omit<Signal, "observed_at" | "pull_request_id">): void {
  recordSignal(poll.db, { ...change, observed_at: poll.now(), pull_request_id: null });
}

/** The JSON of a value of a Tracker with its ID, or null. */
function json(value: Named | null): string | null {
  return value === null ? null : JSON.stringify(value);
}

/**
 * Writes a Project, in the transaction of the caller, and gives the ID of its row: its title and its URL from a read of its Issues, and its
 * summary and its body too from the read of Projects by ID. A new or a changed Project gets a signal.
 */
export function writeProject(poll: Writing, tracker: TrackerName, project: TrackerProject | TrackerProjectText): number {
  const old = poll.db
    .query<{ id: number } & Record<string, string>, [string, string]>("SELECT id, title, url, summary, body FROM project WHERE tracker = ? AND source_id = ?")
    .get(tracker, project.source_id);
  const values: Record<string, string> = { title: project.title, url: project.url, ...("summary" in project ? { summary: project.summary, body: project.body } : {}) };
  if (old !== null && Object.entries(values).every(([column, value]) => old[column] === value)) return old.id;
  const id = save(poll.db, "project", old?.id ?? null, { ...values, tracker, source_id: project.source_id });
  signal(poll, {
    source_id: `project:${tracker}:${project.source_id}:${version(project.updated_at, values)}`,
    issue_id: null,
    fact: old === null ? `found the Project ${project.title}` : `the Project ${project.title} changed`,
    url: project.url,
  });
  return id;
}

/**
 * Writes an Issue and its Projects, each with the Status of its item, in the order of the Tracker, and gives the ID of the row of the
 * Issue. A new or a changed Issue gets a signal.
 */
function writeIssue(poll: Writing, tracker: TrackerName, { issue, repo_id, stateFact }: Written): number {
  const row = {
    repo_id,
    source: issue.source,
    key: issue.key,
    title: issue.title,
    body: issue.body,
    url: issue.url,
    state: issue.state,
    labels: JSON.stringify(issue.labels.map(({ name }) => name)),
    assignees: JSON.stringify(issue.assignees),
    milestone: json(issue.milestone),
    workflow_state: json(issue.workflow_state),
    priority: issue.priority,
    due_date: issue.due_date,
    estimate: issue.estimate,
  };
  const links = issue.projects.map((project) => ({ project_id: writeProject(poll, tracker, project), status_option: json(project.status) }));
  const old = poll.db.query<IssueRow, [string, string]>(`SELECT id, ${issueColumns.join(", ")} FROM issue WHERE tracker = ? AND source_id = ?`).get(tracker, issue.source_id);
  const oldLinks = old === null ? [] : poll.db.query<(typeof links)[number], [number]>("SELECT project_id, status_option FROM issue_project WHERE issue_id = ? ORDER BY position").all(old.id);
  const projects = JSON.stringify(links);
  const linksChanged = JSON.stringify(oldLinks) !== projects;
  if (old !== null && !linksChanged && issueColumns.every((column) => old[column] === row[column])) return old.id;
  const id = save(poll.db, "issue", old?.id ?? null, { ...row, tracker, source_id: issue.source_id });
  if (linksChanged) {
    poll.db.run("DELETE FROM issue_project WHERE issue_id = ?", [id]);
    const insert = poll.db.query<never, [number, number, number, string | null]>("INSERT INTO issue_project (issue_id, project_id, position, status_option) VALUES (?, ?, ?, ?)");
    links.forEach((link, position) => insert.run(id, link.project_id, position, link.status_option));
  }
  signal(poll, {
    source_id: `issue:${tracker}:${issue.source_id}:${version(issue.updated_at, { ...row, projects })}`,
    issue_id: id,
    fact: old === null || old.state !== row.state ? stateFact : `${issue.key} changed`,
    url: issue.url,
  });
  return id;
}

/** An Issue that a link names, with the ID of its row. */
type Linked = { id: number; key: string; source_id: string };

/** The row of the Issue of the Tracker with the ID in a Repo of `repoIds`, the JSON array of the IDs of the Repos of the config, or null. */
function rowIn(poll: Writing, tracker: TrackerName, sourceId: string, repoIds: string): Linked | null {
  return poll.db
    .query<Linked, [string, string, string]>("SELECT id, key, source_id FROM issue WHERE tracker = ? AND source_id = ? AND repo_id IN (SELECT value FROM json_each(?))")
    .get(tracker, sourceId, repoIds);
}

/**
 * Writes the blocked-by links of an Issue to each of its blockers that has a row in a Repo of the config, `repoIds`. A
 * blocker with no row is in no source of the config, or it closed before telemetry saw it, and a blocker in a Repo that
 * the config does not name is not on the board, so it blocks nothing. A new link and a removed link get a signal.
 */
function writeBlockers(poll: Writing, tracker: TrackerName, issue: TrackerIssue, id: number, repoIds: string): void {
  const wanted = [...new Set(issue.blockers)].flatMap((blocker) => rowIn(poll, tracker, blocker, repoIds) ?? []);
  const linked = poll.db
    .query<Linked, [number]>("SELECT issue.id, issue.key, issue.source_id FROM blocked_by JOIN issue ON issue.id = blocked_by.blocker_id WHERE blocked_by.issue_id = ?")
    .all(id);
  const link = (blocker: Linked, change: "added" | "removed", fact: string) =>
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

/**
 * Writes the parent of an Issue when the parent has a row in a Repo of the config, `repoIds`, and else no parent, as `writeBlockers`
 * writes a blocker. A new parent and a removed parent get a signal.
 */
function writeParent(poll: Writing, tracker: TrackerName, issue: TrackerIssue, id: number, repoIds: string): void {
  const parent = issue.parent === null ? null : rowIn(poll, tracker, issue.parent, repoIds);
  const old = poll.db.query<Linked, [number]>("SELECT parent.id, parent.key, parent.source_id FROM issue JOIN issue AS parent ON parent.id = issue.parent_id WHERE issue.id = ?").get(id);
  if ((old?.id ?? null) === (parent?.id ?? null)) return;
  poll.db.run("UPDATE issue SET parent_id = ? WHERE id = ?", [parent?.id ?? null, id]);
  const link = (row: Linked, change: "added" | "removed", fact: string) =>
    signal(poll, { source_id: `parent:${tracker}:${issue.source_id}:${row.source_id}:${change}:${issue.updated_at}`, issue_id: id, fact, url: issue.url });
  if (old !== null) link(old, "removed", `${issue.key} is no longer a sub-issue of ${old.key}`);
  if (parent !== null) link(parent, "added", `${issue.key} is a sub-issue of ${parent.key}`);
}

/**
 * Runs one read of a Tracker that reads the sources of `reads`. A GitHubError or a LinearRequestError goes to `failed` once for each of
 * them, and the poll goes on.
 */
async function attempt<T>(poll: Reading, reads: readonly Omit<FailedRead, "error">[], read: () => Promise<T>): Promise<T | undefined> {
  try {
    return await read();
  } catch (error) {
    if (!(error instanceof GitHubError || error instanceof LinearRequestError)) throw error;
    for (const failure of reads) poll.failed({ ...failure, error });
    return undefined;
  }
}

/** Writes each new PR of each Issue that has an agent, so that telemetry follows the PR. An Issue with no agent has no PR row. */
async function linkPullRequests(poll: Reading, tracker: TrackerName, issues: TrackerIssue[]): Promise<void> {
  const workOf = poll.db.query<{ id: number }, [string, string]>(
    "SELECT work.id FROM work JOIN issue ON issue.id = work.issue_id WHERE issue.tracker = ? AND issue.source_id = ?",
  );
  for (const issue of issues) {
    const workOfIssue = () => workOf.get(tracker, issue.source_id)?.id;
    if (workOfIssue() === undefined) continue;
    for (const ref of issue.pullRequests) {
      if (followedId(poll.db, ref.github_repo, ref.number) === undefined) await attempt(poll, [{ tracker: "github", source: ref.github_repo, read: "PRs" }], () => linkPullRequest(poll.db, poll.github, poll.now, workOfIssue, ref));
    }
  }
}

/**
 * What to do with a row that no open read of this poll gives, from the answer of the read by ID, or undefined when that
 * read failed. The answer ties the row to a source: an Issue in a source whose open read failed changes nothing, and so
 * does the Issue with the same ID in a source whose mark did not change, because the next full read of that source
 * decides. The Issue with the same ID in a source whose open read gave its Issues is written as the Tracker gives it,
 * closed, and an Issue with another ID, also in a source whose mark did not change, or in a source that the config does
 * not name closes the row. A row with no answer has no source, so it closes only when each source of its Repo gave its
 * open Issues or had the same mark. A closed row changes only by a write.
 */
function closeGone(poll: Writing, tracker: TrackerName, row: Gone, answer: Current | undefined, reads: Reads): Verdict {
  const id = `issue:${tracker}:${row.source_id}`;
  if (answer === undefined || answer === null) {
    if (row.state === "closed" || reads.unread.has(row.repo_id)) return null;
    // A failed read gives no time of the Tracker, so the time of the poll keeps a later close of the Issue, after it
    // opens again, from the ID of this signal. A deleted Issue never comes back.
    return answer === undefined
      ? { close: { source_id: `${id}:gone:${poll.now()}`, fact: `${row.key} is no longer open` } }
      : { close: { source_id: deletedIssueSignal(tracker, row.source_id), fact: `${row.key} was deleted` } };
  }
  const { issue, hidden } = answer;
  const source = issue.source.toLowerCase();
  if (reads.kept.has(source) || (reads.stored.has(source) && issue.source_id === row.source_id)) return null;
  const repo_id = reads.read.get(source);
  if (issue.source_id === row.source_id && repo_id !== undefined) {
    // The Tracker can give the Issue as open when it opened again after the open read.
    const fact = hidden !== null ? `${issue.key} was ${hidden}` : issue.state === "closed" ? `${issue.key} is closed` : `${issue.key} is no longer open`;
    return { write: { issue: { ...issue, state: "closed" }, repo_id, stateFact: fact } };
  }
  if (row.state === "closed") return null;
  const values = { state: "closed", source: issue.source, key: issue.key };
  const fact =
    issue.source_id === row.source_id && issue.key === row.key
      ? `${row.key} is in ${issue.source}, which the config does not name`
      : `${row.key} moved to ${issue.source} as ${issue.key}`;
  return { close: { source_id: `${id}:${version(issue.updated_at, values)}`, fact } };
}

/**
 * Reads the open Issues of each source of the Tracker, and reads again by ID each row of the Tracker in a Repo of the
 * config, `repoIds`, that the open reads no longer give, so that it closes. A row whose Repo names no source of the
 * Tracker is read too, so the rows of a source that left the config close. The rows of a source of `unchanged` count as
 * seen, so none of them is read or closes.
 */
async function pollTracker(poll: Reading, tracker: Tracker, sources: Source[], unchanged: ReadonlySet<string>, repoIds: number[]): Promise<void> {
  const reads: Reads = { read: new Map(), kept: new Set(), stored: unchanged, unread: new Set() };
  const open: Written[] = [];
  for (const { source, repo_id } of sources) {
    const issues = await attempt(poll, [{ tracker: tracker.name, source, read: "Issues" }], () => tracker.open(source));
    if (issues === undefined) {
      reads.kept.add(source.toLowerCase());
      reads.unread.add(repo_id);
    } else {
      reads.read.set(source.toLowerCase(), repo_id);
      open.push(...issues.map((issue) => ({ issue, repo_id, stateFact: `${issue.key} is ${issue.state}` })));
    }
  }
  // An Issue that was open, and that the Tracker no longer gives as open, closed, moved, or was deleted. Its read tells which. A closed Issue whose
  // stage is not final is read too, because its next PR, for example a fix PR after a QA failure, links to it.
  const seen = new Set(open.map(({ issue }) => issue.source_id));
  const configured = JSON.stringify(repoIds);
  const gone = poll.db
    .query<Gone & { work_id: number | null }, [string, string]>(
      "SELECT issue.id, issue.repo_id, issue.source, issue.source_id, issue.key, issue.url, issue.state, work.id AS work_id FROM issue LEFT JOIN work ON work.issue_id = issue.id WHERE issue.tracker = ? AND issue.repo_id IN (SELECT value FROM json_each(?)) AND (issue.state = 'open' OR work.id IS NOT NULL) ORDER BY issue.id",
    )
    .all(tracker.name, configured)
    .filter(({ source, source_id, state, work_id }) => !seen.has(source_id) && !unchanged.has(source.toLowerCase()) && (state === "open" || (work_id !== null && !isFinal(stage(readWorkRows(poll.db, work_id))))));
  // The read by ID reads the rows of each source at once, so a failure is a failed read of the Issues of each of them.
  const goneReads = [...new Set(gone.map((row) => row.source))].map((source) => ({ tracker: tracker.name, source, read: "Issues" as const }));
  const answers = gone.length === 0 ? new Map<string, Current>() : await attempt(poll, goneReads, () => tracker.current(gone.map((row) => row.source_id)));
  const written = poll.db.transaction(() => {
    const writes = [...open];
    for (const row of gone) {
      const verdict = closeGone(poll, tracker.name, row, answers?.get(row.source_id), reads);
      if (verdict === null) continue;
      if ("write" in verdict) writes.push(verdict.write);
      else {
        // Only the state changes, so the row keeps its history.
        poll.db.run("UPDATE issue SET state = 'closed' WHERE id = ?", [row.id]);
        signal(poll, { ...verdict.close, issue_id: row.id, url: row.url });
      }
    }
    const issues = writes.map((write) => ({ issue: write.issue, id: writeIssue(poll, tracker.name, write) }));
    for (const { issue, id } of issues) {
      writeBlockers(poll, tracker.name, issue, id, configured);
      writeParent(poll, tracker.name, issue, id, configured);
    }
    return issues;
  }).immediate();
  await linkPullRequests(poll, tracker.name, written.map(({ issue }) => issue));
}

/**
 * Writes the comments of each Issue of the Tracker whose `work` row is not in a final stage, as `comment` rows of the Issue, so the board
 * shows what its agent posted there, for example the account of its approach. An edit of a comment changes the body of its row. A comment
 * is a text of the agent of the Issue by the rule of `agentOfText`, and it gives no signal. The write reads the `work` rows again in its
 * transaction, so it writes no comment of an Issue whose `work` row the cleanup of a failed start removed during the read (`ARCH-TELEMETRY-002`).
 * One read covers each source of those Issues, so a failure is a failed read of the comments of each of them. An Issue of a source of
 * `unchanged` has no new comment, because a new comment changes the mark of its source.
 */
async function writeComments(poll: Reading, tracker: Tracker, unchanged: ReadonlySet<string>): Promise<void> {
  const issues = poll.db
    .query<{ source_id: string; source: string; work_id: number }, [string]>(
      "SELECT issue.source_id, issue.source, work.id AS work_id FROM issue JOIN work ON work.issue_id = issue.id WHERE issue.tracker = ? ORDER BY issue.id",
    )
    .all(tracker.name)
    .filter(({ source, work_id }) => !unchanged.has(source.toLowerCase()) && !isFinal(stage(readWorkRows(poll.db, work_id))));
  if (issues.length === 0) return;
  const reads = [...new Set(issues.map(({ source }) => source))].map((source) => ({ tracker: tracker.name, source, read: "comments" as const }));
  const comments = await attempt(poll, reads, () => tracker.comments(issues.map(({ source_id }) => source_id)));
  if (comments === undefined) return;
  const upsert = poll.db.query<never, Omit<TrackerComment, "by_user"> & { by_user: number; tracker: TrackerName; issue: string }>(
    `INSERT INTO comment (source_id, issue_id, agent_id, author, author_kind, body, posted_at)
      SELECT $source_id, issue.id, ${agentOfText("SELECT id FROM work WHERE work.issue_id = issue.id")}, $author, $author_kind, $body, $posted_at
      FROM issue WHERE issue.tracker = $tracker AND issue.source_id = $issue AND EXISTS (SELECT 1 FROM work WHERE work.issue_id = issue.id)
    ON CONFLICT (source_id) DO UPDATE SET body = excluded.body WHERE body IS NOT excluded.body`,
  );
  poll.db.transaction(() => {
    for (const [issue, list] of comments) for (const comment of list) upsert.run({ ...comment, by_user: Number(comment.by_user), tracker: tracker.name, issue });
  }).immediate();
}

/**
 * Reads by ID, in one read, each Project of the Tracker that the board shows, which is the first Project of each Issue that the board shows
 * of a Repo of the config, `repoIds`, and each Project with a pending write, and writes each one with its text. A Project that the Tracker
 * no longer has changes nothing. The read covers the Projects of each source whose Issues show a Project, so a failure is a failed read of
 * the Projects of each of them.
 */
async function pollProjects(poll: Reading, tracker: Tracker, repoIds: number[]): Promise<void> {
  const ids = poll.db
    .query<{ source_id: string }, [string, string]>(
      `SELECT project.source_id FROM project WHERE project.tracker = ? AND (project.id IN (SELECT ${shownProject} FROM issue WHERE ${shownIssue})
        OR EXISTS (SELECT 1 FROM write WHERE write.project_id = project.id AND write.outcome IS NULL)) ORDER BY project.id`,
    )
    .all(tracker.name, JSON.stringify(repoIds))
    .map(({ source_id }) => source_id);
  if (ids.length === 0) return;
  const reads = poll.db
    .query<{ source: string }, [string, string]>(`SELECT DISTINCT issue.source FROM issue WHERE issue.tracker = ? AND ${shownIssue} AND ${shownProject} IS NOT NULL ORDER BY issue.source`)
    .all(tracker.name, JSON.stringify(repoIds))
    .map(({ source }) => ({ tracker: tracker.name, source, read: "Projects" as const }));
  const answers = await attempt(poll, reads, () => tracker.projects(ids));
  if (answers === undefined) return;
  poll.db.transaction(() => {
    for (const project of answers.values()) if (project !== null) writeProject(poll, tracker.name, project);
  }).immediate();
}

/**
 * Reads the mark of each source of the Tracker in turn. A source is unchanged when its mark is the one of `marks` and the poll read it
 * in full less than `fullReadPeriod` ago. A GitHubError or a LinearRequestError of the read gives no mark, so the poll reads the source
 * in full, and that read reports its own failure. RateLimited stops the poll.
 */
async function checkSources(tracker: Tracker, sources: Source[], marks: SourceMarks, now: () => number): Promise<Checked[]> {
  const checked: Checked[] = [];
  for (const source of sources) {
    const read_at = now();
    const mark = await tracker.newest(source.source).catch((error: unknown) => {
      if (error instanceof GitHubError || error instanceof LinearRequestError) return null;
      throw error;
    });
    const kept = marks.marks.get(markKey(tracker.name, source));
    checked.push({ ...source, mark, read_at, unchanged: mark !== null && kept?.mark === mark && read_at - kept.read_at < fullReadPeriod });
  }
  return checked;
}

/**
 * Reads the open Issues of each GitHub repository and each Linear team of each Repo, and then the Projects of the board by ID, and writes the
 * Repos, the Projects with their text, the Issues with their labels, the blocked-by links, the parent of each Issue, the PRs of each Issue
 * that has an agent, and the comments of each Issue whose agent runs. Each row that changed, except a comment, gets one signal, so a poll
 * that sees no change writes nothing. A source whose mark did not change since a full read of it less than 5 minutes ago keeps its rows,
 * with no read of its Issues or its comments, and the Projects of a Tracker are read only when the poll reads a source of it in full. The
 * poll keeps in `marks` the mark of each source that it read in full with no failed read, forgets the mark of each source with a failed
 * read, and forgets each mark before any request when the followed sources differ from those of the last poll. A GitHubError or a LinearRequestError of a read goes to `failed`, and RateLimited of GitHub stops the poll.
 */
export async function pollIssues(
  db: Database,
  clients: { github: GitHub; linear: Linear },
  repos: Pick<Config["repos"][number], "name" | "github" | "linear">[],
  marks: SourceMarks,
  failed: (failure: FailedRead) => void,
  now: () => number,
): Promise<void> {
  const rows = repos.map((repo) => ({ repo, id: writeRepo(db, repo.name) }));
  const repoIds = rows.map(({ id }) => id);
  const trackers = [githubIssues(clients.github), linearIssues(clients.linear)].map((tracker) => ({
    tracker,
    sources: rows.flatMap(({ repo, id }) => repo[tracker.name].map((source) => ({ source, repo_id: id }))),
  }));
  // A new or a removed source or Repo changes the blockers and the parents of each Issue, and a source that comes back has rows that a
  // poll closed, so each source is read in full. The check comes before any request, so a RateLimited later in the poll keeps it.
  const followed = JSON.stringify(trackers.flatMap(({ tracker, sources }) => sources.map((source) => markKey(tracker.name, source))).sort());
  if (followed !== marks.followed) {
    marks.marks.clear();
    marks.followed = followed;
  }
  for (const { tracker, sources } of trackers) {
    // Each source of the Tracker that a read of this poll fails for, so the next poll reads it in full again.
    const failing = new Set<string>();
    const poll: Reading = {
      db,
      github: clients.github,
      now,
      failed: (failure) => {
        if (failure.tracker === tracker.name) failing.add(failure.source.toLowerCase());
        failed(failure);
      },
    };
    const checked = await checkSources(tracker, sources, marks, now);
    const full = checked.filter((source) => !source.unchanged);
    const unchanged = new Set(checked.filter((source) => source.unchanged).map(({ source }) => source.toLowerCase()));
    // A Tracker with no source can still have rows in a Repo of the config, which close. With no row, it sends no request.
    await pollTracker(poll, tracker, full, unchanged, repoIds);
    if (full.length > 0) await pollProjects(poll, tracker, repoIds);
    await writeComments(poll, tracker, unchanged);
    // The mark was read before the full read, so a change during the full read moves the mark again, and the next poll reads the source.
    // A failed read of the mark keeps the mark of the last full read, which still holds when the next mark is the same.
    for (const { mark, read_at, ...source } of full) {
      const key = markKey(tracker.name, source);
      if (failing.has(source.source.toLowerCase())) marks.marks.delete(key);
      else if (mark !== null) marks.marks.set(key, { mark, read_at });
    }
  }
}

/**
 * Writes one Issue as a read by ID gives it, with its Projects, its blocked-by links, and its parent among the Issues of the Repos
 * `repoIds`, in the transaction of the caller, and gives the ID of its row. A new or a changed Issue gets a signal. Telemetry writes the
 * Issue that a write changed or made, so the next write of the same field has the new value as its base.
 */
export function recordIssue(poll: Poll, tracker: TrackerName, issue: TrackerIssue, repoId: number, repoIds: readonly number[]): number {
  const id = writeIssue(poll, tracker, { issue, repo_id: repoId, stateFact: `${issue.key} is ${issue.state}` });
  const configured = JSON.stringify(repoIds);
  writeBlockers(poll, tracker, issue, id, configured);
  writeParent(poll, tracker, issue, id, configured);
  return id;
}
