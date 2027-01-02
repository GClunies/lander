import type { Database } from "bun:sqlite";
import type { TrackerName } from "../../core/config/user-file.ts";
import { blockerAction, recordUnblocked } from "../../core/project.ts";
import { recordSignal, type Signal } from "../../core/signal.ts";
import type { Named } from "../../core/sync/values.ts";
import type { Poll } from "../pull-request/pull-request.ts";
import type { TrackerIssue, TrackerProject, TrackerProjectText } from "./tracker.ts";

// The writes of the rows of the Issues and the Projects as a Tracker gives them, each with its signal. A poll and a send of a write use them.

/** What a write of a row needs: the database, and the clock of the signals. A poll and a send of a write both have them. */
export type Writing = Pick<Poll, "db" | "now">;
const issueColumns = ["repo_id", "source", "key", "title", "body", "url", "state", "labels", "assignees", "milestone", "status", "status_position", "phase", "priority", "due_date", "estimate"] as const;
/** The row of an Issue. `labels` is the JSON array of the names of its labels, and each other value of a Tracker with its ID is JSON. */
type IssueRow = { id: number } & Record<(typeof issueColumns)[number], string | number | null>;

/** An Issue that a poll writes, with the ID of the row of its Repo, and the fact of its signal when the row is new or its state changes. */
export type Written = { issue: TrackerIssue; repo_id: number; stateFact: string };

/**
 * The part of the ID of a signal that names the new values of a row: the time of the change in the Tracker, and a
 * digest of the values, because a Tracker can change a value, for example the Project of an Issue, with no new time.
 */
export function version(updatedAt: string, values: Record<string, string | number | null>): string {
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

/** Writes the signal of a change of a Tracker, in the transaction of the write of its row. */
export function signal(poll: Writing, tracker: TrackerName, change: Omit<Signal, "observed_at" | "pull_request_id" | "origin">): void {
  recordSignal(poll.db, { ...change, origin: tracker === "github" ? "GitHub" : "Linear", observed_at: poll.now(), pull_request_id: null });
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
  signal(poll, tracker, {
    source_id: `project:${tracker}:${project.source_id}:${version(project.updated_at, values)}`,
    action: null,
    issue_id: null,
    fact: old === null ? `found the Project ${project.title}` : `the Project ${project.title} changed`,
    url: project.url,
    step: "opened",
  });
  return id;
}

/** The columns of the status and the phase of an Issue. */
function statusColumns({ status, phase }: TrackerIssue) {
  return { status: status === null ? null : json({ id: status.id, name: status.name }), status_position: status?.position ?? null, phase };
}

/** Writes only the status and the phase of the Issue to the closed row with its ID in the Tracker, when they changed, with no signal. */
export function writeClosedStatus(db: Database, tracker: TrackerName, sourceId: string, issue: TrackerIssue): void {
  db.query(
    `UPDATE issue SET status = $status, status_position = $status_position, phase = $phase
    WHERE tracker = $tracker AND source_id = $source_id AND state = 'closed' AND (status, status_position, phase) IS NOT ($status, $status_position, $phase)`,
  ).run({ ...statusColumns(issue), tracker, source_id: sourceId });
}

/**
 * Whether a change of the column of a stored row is no news to an agent: the place of the status and the phase, which only the board shows,
 * the first status of a GitHub row that no poll read since migration 34, because that is no change of the Issue, and with `ownStatus`, the
 * status that Lander set because the agent started.
 */
function isQuiet(old: IssueRow, column: (typeof issueColumns)[number], ownStatus: boolean): boolean {
  return column === "status_position" || column === "phase" || (column === "status" && (ownStatus || (old.status === null && old.phase === null)));
}

function hasMergedPr(db: Database, issueId: number): boolean {
  return db.query<never, [number]>("SELECT 1 FROM work JOIN pull_request ON pull_request.work_id = work.id WHERE work.issue_id = ? AND pull_request.state = 'merged' LIMIT 1").get(issueId) !== null;
}

const askUser = "Ask the user how to go on";

/** The fact and action of an edit, whether a poll or GitHub history identified the fields. */
export function issueEdit(key: string, fields: readonly ("title" | "body")[]) {
  return { fact: `the ${fields.join(" and ")} of ${key} changed`, action: "Read the Issue again, and check that the change still meets it" };
}

/** A close or move needs the user's decision only when the Issue has no merged PR. */
export function closeAction(db: Database, issueId: number): string | null {
  return hasMergedPr(db, issueId) ? null : askUser;
}

function transition(db: Database, old: IssueRow | null, issue: TrackerIssue, stateFact: string, ver: string) {
  if (old === null) return { ver, fact: stateFact, action: null };
  if (old.state !== issue.state) {
    return issue.state === "open"
      ? { ver: `reopened:${ver}`, fact: `${issue.key} opened again`, action: askUser }
      : { ver: `closed:${ver}`, fact: stateFact, action: closeAction(db, old.id) };
  }
  if (old.source !== issue.source) {
    const fact = old.key === issue.key ? `${issue.key} moved to ${issue.source}` : `${old.key} moved to ${issue.source} as ${issue.key}`;
    return { ver: `moved:${ver}`, fact, action: closeAction(db, old.id) };
  }
  return undefined;
}

/**
 * Writes an Issue and its Projects, each with the Status of its item, in the order of the Tracker, and gives the ID of the row of the
 * Issue. A new or a changed Issue gets a signal, except for a change that `isQuiet` names.
 */
function writeIssue(poll: Writing, tracker: TrackerName, { issue, repo_id, stateFact }: Written, ownStatus = false): number {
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
    ...statusColumns(issue),
    priority: issue.priority,
    due_date: issue.due_date,
    estimate: issue.estimate,
  };
  const links = issue.projects.map((project) => ({ project_id: writeProject(poll, tracker, project), status_option: json(project.status) }));
  const old = poll.db.query<IssueRow, [string, string]>(`SELECT id, ${issueColumns.join(", ")} FROM issue WHERE tracker = ? AND source_id = ?`).get(tracker, issue.source_id);
  const oldLinks = old === null ? [] : poll.db.query<(typeof links)[number], [number]>("SELECT project_id, status_option FROM issue_project WHERE issue_id = ? ORDER BY position").all(old.id);
  const projects = JSON.stringify(links);
  const linksChanged = JSON.stringify(oldLinks) !== projects;
  const changed = issueColumns.filter((column) => old?.[column] !== row[column]);
  if (old !== null && !linksChanged && changed.length === 0) return old.id;
  const id = save(poll.db, "issue", old?.id ?? null, { ...row, tracker, source_id: issue.source_id });
  if (linksChanged) {
    poll.db.run("DELETE FROM issue_project WHERE issue_id = ?", [id]);
    const insert = poll.db.query<never, [number, number, number, string | null]>("INSERT INTO issue_project (issue_id, project_id, position, status_option) VALUES (?, ?, ?, ?)");
    links.forEach((link, position) => insert.run(id, link.project_id, position, link.status_option));
  }
  if (old !== null && !linksChanged && changed.every((column) => isQuiet(old, column, ownStatus))) return id;
  const ver = version(issue.updated_at, { ...row, projects });
  const change = transition(poll.db, old, issue, stateFact, ver);
  const text = old === null ? [] : (["title", "body"] as const).filter((field) => old[field] !== issue[field]);
  const record = (suffix: string, fact: string, action: string | null) =>
    signal(poll, tracker, { source_id: `issue:${tracker}:${issue.source_id}:${suffix}`, action, issue_id: id, fact, url: issue.url, step: "opened" });
  if (change !== undefined) record(change.ver, change.fact, change.action);
  if (text.length > 0) {
    const { fact, action } = issueEdit(issue.key, text);
    record(ver, fact, action);
  } else if (change === undefined) record(ver, `${issue.key} changed`, null);
  return id;
}

/** An Issue that a link names, with the ID of its row. */
type Linked = { id: number; key: string; source_id: string };

/** The row of the Issue of the Tracker with the ID in a Repo of `repoIds`, the JSON array of the IDs of the Repos of the config, or null. */
function rowIn(poll: Writing, tracker: TrackerName, sourceId: string, repoIds: string): (Linked & { state: TrackerIssue["state"] }) | null {
  return poll.db
    .query<Linked & { state: TrackerIssue["state"] }, [string, string, string]>("SELECT id, key, source_id, state FROM issue WHERE tracker = ? AND source_id = ? AND repo_id IN (SELECT value FROM json_each(?))")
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
  const link = (blocker: Linked, change: "added" | "removed", fact: string, action: string | null) =>
    signal(poll, tracker, { source_id: `blocked_by:${tracker}:${issue.source_id}:${blocker.source_id}:${change}:${issue.updated_at}`, issue_id: id, fact, action, url: issue.url, step: "ready" });
  for (const blocker of wanted.filter((row) => !linked.some((other) => other.id === row.id))) {
    poll.db.run("INSERT INTO blocked_by (issue_id, blocker_id) VALUES (?, ?)", [id, blocker.id]);
    const blocks = blocker.state === "open" && !hasMergedPr(poll.db, blocker.id);
    link(blocker, "added", `${blocker.key} blocks ${issue.key}`, blocks ? blockerAction : null);
  }
  for (const blocker of linked.filter((row) => !wanted.some((other) => other.id === row.id))) {
    poll.db.run("DELETE FROM blocked_by WHERE issue_id = ? AND blocker_id = ?", [id, blocker.id]);
    link(blocker, "removed", `${blocker.key} no longer blocks ${issue.key}`, null);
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
    signal(poll, tracker, { source_id: `parent:${tracker}:${issue.source_id}:${row.source_id}:${change}:${issue.updated_at}`, issue_id: id, fact, action: null, url: issue.url, step: "opened" });
  if (old !== null) link(old, "removed", `${issue.key} is no longer a sub-issue of ${old.key}`);
  if (parent !== null) link(parent, "added", `${issue.key} is a sub-issue of ${parent.key}`);
}

/** Writes the blocked-by links and the parent of an Issue, whose row is `id`, among the Issues of the Repos of the JSON array `configured`. */
function writeLinks(poll: Writing, tracker: TrackerName, issue: TrackerIssue, id: number, configured: string): void {
  writeBlockers(poll, tracker, issue, id, configured);
  writeParent(poll, tracker, issue, id, configured);
}

/**
 * Writes each Issue with its Projects, its blocked-by links, and its parent among the Issues of the Repos `repoIds`, in the transaction of
 * the caller. The links come after all the rows, so a link to a later Issue of the list finds its row. A new or a changed Issue gets a signal.
 */
export function writeIssues(poll: Writing, tracker: TrackerName, writes: Written[], repoIds: readonly number[]): void {
  const configured = JSON.stringify(repoIds);
  const written = writes.map((write) => ({ issue: write.issue, id: writeIssue(poll, tracker, write) }));
  for (const { issue, id } of written) writeLinks(poll, tracker, issue, id, configured);
}

/**
 * Writes one Issue as a read by ID gives it, as `writeIssues` does, and gives the ID of its row. Telemetry writes the Issue that a write
 * changed or made, so the next write of the same field has the new value as its base. `ownStatus` says that Lander set the status of the
 * Issue for the start of its agent, so a change of only the status gives no signal.
 */
export function recordIssue(poll: Writing, tracker: TrackerName, issue: TrackerIssue, repoId: number, repoIds: readonly number[], ownStatus = false): number {
  return recordUnblocked(poll.db, poll.now, () => {
    const id = writeIssue(poll, tracker, { issue, repo_id: repoId, stateFact: `${issue.key} is ${issue.state}` }, ownStatus);
    writeLinks(poll, tracker, issue, id, JSON.stringify(repoIds));
    return id;
  });
}
