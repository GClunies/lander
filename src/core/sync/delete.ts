import type { Database } from "bun:sqlite";
import { type AgentRow, agentsWithWork, type PlanRow, readPlans } from "../agent.ts";
import type { Config } from "../config/load.ts";
import type { TrackerName } from "../config/user-file.ts";
import { type IssueRef, type Named, readIssueValues, readOptions, type StoredIssue } from "./values.ts";
import { type DeleteValue, editRow, insertWrite, type IssueLinks, type NewRow, placeOf, type ProjectLinks, unoffered } from "./write.ts";

/** What to delete: the row of an Issue or of a Project. */
export type DeleteTarget = { kind: "issue"; id: number } | { kind: "project"; id: number };

/** The Repos of the config with their sources: each GitHub repository and Linear team that a Repo names. */
type SourceRepos = readonly Pick<Config["repos"][number], "github" | "linear">[];

/**
 * An Issue to delete, with each link that its delete breaks and the agent that runs on it, or null. Each linked Issue is in a source of
 * the config. Each blocker and each Issue that it blocks is open, because a closed blocker blocks nothing, and the parent and each
 * sub-issue have any state, because Linear trashes each sub-issue with its parent, also a closed one.
 */
export type IssueSubject = {
  kind: "issue";
  issue: StoredIssue;
  links: { blockers: StoredIssue[]; blocking: StoredIssue[]; parent: StoredIssue | null; children: StoredIssue[] };
  agent: AgentRow | null;
};

/** A Project of a Tracker, with its ID in the Tracker. */
type Project = { id: number; tracker: TrackerName; source_id: string; title: string };

/**
 * A Project to delete, with its members that the board shows: each Issue of the Project in a source of the config that is open or has
 * work, each with the agent that runs on it, and each plan agent that runs on the Project, one for each Repo. Lander has no row of a
 * member in a source that the config does not name.
 */
export type ProjectSubject = { kind: "project"; project: Project; members: (StoredIssue & { agent: AgentRow | null })[]; agents: AgentRow[] };

/** What a delete shows to the user before it, from SQLite only. */
export type DeleteSubject = IssueSubject | ProjectSubject;

/** What the user does with the links of an Issue to delete: re-wire them, or keep them and clean them up by hand. */
export type IssueChoice = "rewire" | "keep";

/** What the user does with the members of a Project to delete: move each one to the Project, or out of the Project with null, or keep them. */
export type ProjectChoice = { moveTo: Named | null } | "keep";

/** A re-wire write: one change of one linked Issue. */
type Rewire = {
  issue: StoredIssue;
  change:
    | { field: "blockers"; kind: "add"; value: IssueRef }
    | { field: "parent"; kind: "set"; value: IssueRef | null }
    | { field: "projects"; kind: "add" | "remove"; value: Named }
    | { field: "projects"; kind: "set"; value: Named | null };
};

function refOf({ source_id, key }: StoredIssue): IssueRef {
  return { id: source_id, key };
}

/** The sources of the Repos as `<tracker>:<source>` in lower case, one JSON array for `json_each` in a query. */
function sourcesOf(repos: SourceRepos): string {
  return JSON.stringify(repos.flatMap((repo) => (["github", "linear"] as const).flatMap((tracker) => repo[tracker].map((source) => `${tracker}:${source.toLowerCase()}`))));
}

/** The agent that runs on the Issue: the agent of its work, or the plan agent of the Issue, or null. */
function agentOn(db: Database, agents: readonly AgentRow[], plans: readonly PlanRow[], issueId: number): AgentRow | null {
  const executes = db.query<{ agent_id: number }, [number]>("SELECT agent_id FROM work WHERE issue_id = ?").get(issueId)?.agent_id;
  return agents.find(({ id }) => id === executes || plans.some((plan) => plan.issue_id === issueId && plan.agent_id === id)) ?? null;
}

/**
 * What the prompt of the delete of the target shows: the Issue or the Project, each link that the delete breaks, and each agent that runs
 * on it. It reads only SQLite, in one read transaction, so a commit of telemetry between two of its reads cannot tear it. A target with no
 * row throws.
 */
export function readDeleteSubject(db: Database, target: Extract<DeleteTarget, { kind: "issue" }>, repos: SourceRepos): IssueSubject;
export function readDeleteSubject(db: Database, target: Extract<DeleteTarget, { kind: "project" }>, repos: SourceRepos): ProjectSubject;
export function readDeleteSubject(db: Database, target: DeleteTarget, repos: SourceRepos): DeleteSubject;
export function readDeleteSubject(db: Database, target: DeleteTarget, repos: SourceRepos): DeleteSubject {
  return db.transaction((): DeleteSubject => {
    const agents = agentsWithWork(db);
    const plans = readPlans(db);
    /** The Issues of the sources of the config that the condition selects, oldest first. `?1` in the condition is the ID of the target. */
    const linked = (condition: string) =>
      db
        .query<{ id: number }, [number, string]>(`SELECT id FROM issue WHERE tracker || ':' || lower(source) IN (SELECT value FROM json_each(?2)) AND ${condition} ORDER BY id`)
        .all(target.id, sourcesOf(repos))
        .map(({ id }) => readIssueValues(db, id));
    if (target.kind === "issue") {
      const issue = readIssueValues(db, target.id);
      return {
        kind: "issue",
        issue,
        links: {
          blockers: linked("state = 'open' AND id IN (SELECT blocker_id FROM blocked_by WHERE issue_id = ?1)"),
          blocking: linked("state = 'open' AND id IN (SELECT issue_id FROM blocked_by WHERE blocker_id = ?1)"),
          parent: linked("id = (SELECT parent_id FROM issue AS child WHERE child.id = ?1)")[0] ?? null,
          children: linked("parent_id = ?1"),
        },
        agent: agentOn(db, agents, plans, issue.id),
      };
    }
    const project = db.query<Project, [number]>("SELECT id, tracker, source_id, title FROM project WHERE id = ?").get(target.id);
    if (project === null) throw new Error(`No Project has the ID ${target.id}.`);
    return {
      kind: "project",
      project,
      members: linked("(state = 'open' OR EXISTS (SELECT 1 FROM work WHERE work.issue_id = issue.id)) AND id IN (SELECT issue_id FROM issue_project WHERE project_id = ?1)").map((issue) => ({
        ...issue,
        agent: agentOn(db, agents, plans, issue.id),
      })),
      agents: agents.filter(({ id }) => plans.some((plan) => plan.project_id === project.id && plan.agent_id === id)),
    };
  }).deferred();
}

/** Whether the delete breaks a link: a blocked-by link, a parent or sub-issue link, or the membership of an Issue in the Project. */
export function hasLinks(subject: DeleteSubject): boolean {
  if (subject.kind === "project") return subject.members.length > 0;
  const { blockers, blocking, parent, children } = subject.links;
  return parent !== null || blockers.length + blocking.length + children.length > 0;
}

/** What the Tracker does on the delete, for the board and the CLI. */
export function deleteEffect(subject: DeleteSubject): string {
  if (subject.kind === "issue") {
    const { tracker, key, source } = subject.issue;
    return tracker === "github" ? `GitHub deletes ${key} for good, and only an admin of ${source} can delete it.` : `Linear moves ${key} to the trash for 30 days, with each of its sub-issues.`;
  }
  const { tracker, title } = subject.project;
  const effect = tracker === "github" ? `GitHub deletes the Project "${title}", and its Issues stay, with no item in it.` : `Linear moves the Project "${title}" to the trash, and archives each of its Issues.`;
  return `${effect} Lander cannot count its Issues in Repos that Lander does not track.`;
}

/**
 * One line for each kind of link that the delete breaks, for example `Blocked by #3 Export, #4 Import`, and one line for each agent that
 * runs on the target or on a member. Each plan agent of a Project runs in one Repo, so its line names the Repo, for example
 * `Agent Plan of the Project Billing in data`.
 */
export function linkLines(subject: DeleteSubject): string[] {
  const kinds: [string, StoredIssue[]][] =
    subject.kind === "issue"
      ? [
          ["Blocked by", subject.links.blockers],
          ["Blocks", subject.links.blocking],
          ["Parent", subject.links.parent === null ? [] : [subject.links.parent]],
          ["Sub-issues", subject.links.children],
        ]
      : [["Issues", subject.members]];
  const plans = subject.kind === "project" ? subject.agents.map(({ id, label, repo }): [number, string] => [id, `${label} in ${repo}`]) : [];
  const runs = (subject.kind === "issue" ? [subject.agent] : subject.members.map(({ agent }) => agent)).flatMap((agent): [number, string][] => (agent === null ? [] : [[agent.id, agent.label]]));
  return [
    ...kinds.flatMap(([word, issues]) => (issues.length === 0 ? [] : [`${word} ${issues.map(({ key, values }) => `${key} ${values.title}`).join(", ")}`])),
    ...[...new Map([...plans, ...runs]).values()].map((label) => `Agent ${label}`),
  ];
}

/**
 * The re-wire writes of an Issue: each Issue that it blocks gets each of its blockers, so the order of work stays, and each sub-issue
 * moves to the parent of the Issue, or to no parent. An Issue gets a blocker also when Lander stored the link already: the add of a
 * blocker that the Tracker has settles done with no send, and an older pending remove of the blocker then cannot drop the link.
 */
function issueRewire({ links }: IssueSubject): Rewire[] {
  const parent = links.parent === null ? null : refOf(links.parent);
  return [
    ...links.blocking.flatMap((issue) =>
      links.blockers.filter((blocker) => blocker.id !== issue.id).map((blocker): Rewire => ({ issue, change: { field: "blockers", kind: "add", value: refOf(blocker) } })),
    ),
    ...links.children.map((issue): Rewire => ({ issue, change: { field: "parent", kind: "set", value: parent } })),
  ];
}

/**
 * The re-wire writes of a Project, which move each member before the delete. A GitHub Issue has many Projects, so each member that is
 * not in the Project to move to yet gets it, and then leaves the deleted Project. A Linear Issue has one Project, so each member moves to
 * the Project, or out of the Project.
 */
function projectRewire({ project, members }: ProjectSubject, moveTo: Named | null): Rewire[] {
  if (project.tracker === "linear") return members.map((issue): Rewire => ({ issue, change: { field: "projects", kind: "set", value: moveTo } }));
  const deleted: Named = { id: project.source_id, name: project.title };
  return members.flatMap((issue): Rewire[] => [
    ...(moveTo === null || issue.values.projects.some(({ id }) => id === moveTo.id) ? [] : [{ issue, change: { field: "projects", kind: "add", value: moveTo } } as const]),
    { issue, change: { field: "projects", kind: "remove", value: deleted } },
  ]);
}

/** The re-wire writes of the choice, in the order that they go out. */
function rewireOf(subject: DeleteSubject, choice: IssueChoice | ProjectChoice): Rewire[] {
  if (subject.kind === "issue") return choice === "rewire" ? issueRewire(subject) : [];
  return typeof choice === "object" ? projectRewire(subject, choice.moveTo) : [];
}

function rewireText({ issue, change }: Rewire): string {
  switch (change.field) {
    case "blockers":
      return `${issue.key} gets the blocker ${change.value.key}`;
    case "parent":
      return `${issue.key} moves to ${change.value === null ? "no parent" : `the parent ${change.value.key}`}`;
    case "projects":
      if (change.kind === "remove") return `${issue.key} moves out of the Project "${change.value.name}"`;
      return `${issue.key} moves ${change.value === null ? "out of the Project" : `to the Project "${change.value.name}"`}`;
  }
}

/** What the re-wire writes of the choice do, one line for each, for example `#7 gets the blocker #3` or `#9 moves to the parent #1`. */
export function rewireLines(subject: IssueSubject, choice: IssueChoice): string[];
export function rewireLines(subject: ProjectSubject, choice: ProjectChoice): string[];
export function rewireLines(subject: DeleteSubject, choice: IssueChoice | ProjectChoice): string[] {
  return rewireOf(subject, choice).map(rewireText);
}

/** The Projects that each source of the members of the Project offers, less the Project: where its members can move. */
export function moveChoices(db: Database, { project, members }: ProjectSubject): Named[] {
  const sources = new Map(members.map(({ tracker, source }) => [`${tracker}:${source.toLowerCase()}`, { tracker, source }]));
  const [first = [], ...others] = [...sources.values()].map(({ tracker, source }) => readOptions(db, tracker, source).filter(({ kind }) => kind === "project"));
  return first
    .filter(({ id, name }) => id !== project.source_id && others.every((offered) => offered.some((other) => other.id === id && other.name === name)))
    .map(({ id, name }) => ({ id, name }));
}

/** The reason to refuse the delete, or undefined when it fits: no delete of the target is pending, and each member can move to the Project. */
function deleteRefusal(db: Database, seen: DeleteSubject, choice: IssueChoice | ProjectChoice): string | undefined {
  const pending = db.query<{ id: number }, [number]>(`SELECT id FROM write WHERE kind = 'delete' AND outcome IS NULL AND ${seen.kind === "issue" ? "issue_id" : "project_id"} = ?`);
  if (seen.kind === "issue") return pending.get(seen.issue.id) === null ? undefined : `A delete of ${seen.issue.key} is pending already.`;
  const name = `the Project "${seen.project.title}"`;
  if (pending.get(seen.project.id) !== null) return `A delete of ${name} is pending already.`;
  if (typeof choice !== "object" || choice.moveTo === null) return undefined;
  const { moveTo } = choice;
  if (moveTo.id === seen.project.source_id) return `The Issues of ${name} cannot move to the same Project.`;
  return seen.members.map(({ tracker, source }) => unoffered(readOptions(db, tracker, source), placeOf(tracker, source), { kind: "project", parent: null, value: moveTo })).find((reason) => reason !== undefined);
}

/**
 * The row of the delete of the target after its re-wire writes. Its base is each link that the user saw, less each link that a re-wire
 * write takes away: a set or a remove moves its Issue away from the target, and an add keeps each link.
 */
function deleteRow(seen: DeleteSubject, rewire: readonly Rewire[], ids: number[]): NewRow {
  const moved = new Set(rewire.flatMap(({ issue, change }) => (change.kind === "add" ? [] : [issue.id])));
  const kept = (issues: readonly StoredIssue[]) => issues.filter(({ id }) => !moved.has(id)).map(refOf);
  const value: DeleteValue = { rewire: ids };
  const row = { source_id: `delete:${crypto.randomUUID()}`, repo_id: null, tracker: null, source: null, kind: "delete", value: JSON.stringify(value) } as const;
  if (seen.kind === "project") {
    const base: ProjectLinks = { members: kept(seen.members) };
    return { ...row, issue_id: null, project_id: seen.project.id, field: "project", base: JSON.stringify(base) };
  }
  const { blockers, blocking, parent, children } = seen.links;
  const base: IssueLinks = { blockers: blockers.map(refOf), blocking: blocking.map(refOf), parent: parent === null ? null : refOf(parent), children: kept(children) };
  return { ...row, issue_id: seen.issue.id, project_id: null, field: "issue", base: JSON.stringify(base) };
}

/**
 * Adds the delete of an Issue or a Project from the board or the CLI, with its re-wire writes before it, in one transaction, and gives the
 * IDs of the writes, the delete last. Telemetry sends them. The base of each re-wire write is the value of its field that the user saw,
 * and the base of the delete is each link that the user agreed to drop: the links that the user saw, less each link that a re-wire write
 * takes away. A re-wire write skips the checks of an edit, because the Tracker gave each link. A second delete of a target with a pending
 * delete, and a move to the same Project or to a Project that the source of a member does not offer, each throw the reason, and add no
 * write. It makes no network call.
 */
export function addDelete(db: Database, seen: IssueSubject, choice: IssueChoice, now: number): number[];
export function addDelete(db: Database, seen: ProjectSubject, choice: ProjectChoice, now: number): number[];
export function addDelete(db: Database, seen: DeleteSubject, choice: IssueChoice | ProjectChoice, now: number): number[] {
  return db
    .transaction(() => {
      const reason = deleteRefusal(db, seen, choice);
      if (reason !== undefined) throw new Error(reason);
      const rewire = rewireOf(seen, choice);
      const ids = rewire.map(({ issue, change }) => insertWrite(db, editRow(issue, `edit:${crypto.randomUUID()}`, change), now));
      return [...ids, insertWrite(db, deleteRow(seen, rewire, ids), now)];
    })
    .immediate();
}
