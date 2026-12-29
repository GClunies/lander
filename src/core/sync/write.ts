import type { Database } from "bun:sqlite";
import { isAlive } from "../agent.ts";
import type { Config } from "../config/load.ts";
import type { TrackerName } from "../config/user-file.ts";
import { type IssueRef, type IssueValues, type Named, type OptionKind, type ProjectValues, readIssueValues, readOptions, type StoredIssue, type StoredProject, type TrackerOption } from "./values.ts";

/**
 * A status to set: the exact name of the option. `project` is the GitHub Project of the item. With no Project, the status is the workflow
 * state of a Linear Issue, or the option with the name in each item of a GitHub Issue in an open Project whose Status field has it, as
 * the status of a rung. The name null is the first done state of the team of a Linear Issue, which closes it when it lands, so the
 * close keeps the workflow state as its base.
 */
type StatusChange = { project: Named | null; name: string | null };

/** The kinds of change of each field, with the value of each. `add` and `remove` change one element of a list. */
type Changes = {
  title: { kind: "set"; value: string };
  body: { kind: "set"; value: string };
  state: { kind: "set"; value: "open" | "closed" };
  status: { kind: "set"; value: StatusChange };
  labels: { kind: "add" | "remove"; value: Named };
  projects: { kind: "add" | "remove"; value: Named } | { kind: "set"; value: Named | null };
  blockers: { kind: "add" | "remove"; value: IssueRef };
  parent: { kind: "set"; value: IssueRef | null };
  assignees: { kind: "add" | "remove"; value: Named } | { kind: "set"; value: Named | null };
  milestone: { kind: "set"; value: Named | null };
  priority: { kind: "set"; value: number };
  due_date: { kind: "set"; value: string | null };
  /** The key of the Linear team that the Issue moves to. */
  team: { kind: "set"; value: string };
};

/** A field of an Issue that a write can change. The user changes no parent: only the re-wire of a delete moves a sub-issue. */
type Field = keyof Changes;

/** One change of one field of an Issue. */
export type Change = { [F in Field]: { field: F } & Changes[F] }[Field];

/**
 * The kinds of change that the user can make, from the board or the CLI, to each field of an Issue of each Tracker. A GitHub Issue has
 * many Projects and many assignees, and a Linear Issue has one of each. A Linear Issue opens and closes by its status, and only
 * telemetry closes it when it lands. The order of the keys is the order of the fields at the top of the detail pane of an Issue.
 */
export const editable = {
  github: { projects: ["add", "remove"], title: ["set"], status: ["set"], body: ["set"], state: ["set"], labels: ["add", "remove"], blockers: ["add", "remove"], assignees: ["add", "remove"], milestone: ["set"] },
  linear: { projects: ["set"], title: ["set"], status: ["set"], body: ["set"], labels: ["add", "remove"], blockers: ["add", "remove"], assignees: ["set"], milestone: ["set"], priority: ["set"], due_date: ["set"], team: ["set"] },
} as const satisfies Record<TrackerName, Partial<Record<Field, readonly Change["kind"][]>>>;

/** The name of each Linear priority, by its number. */
export const priorities = ["none", "urgent", "high", "medium", "low"] as const;

/** The fields of an Issue to create. A GitHub Issue has no status, priority, or due date here, and a Linear Issue has one Project and one assignee at most. */
export type NewIssue = {
  /**
   * The ID that the Linear Issue gets, a UUID v4, so a create that runs again finds the Issue. A GitHub create takes no ID, so it is null
   * until GitHub gives the ID of the Issue that the create made, which telemetry records at once.
   */
  id: string | null;
  title: string;
  body: string;
  labels: Named[];
  assignees: Named[];
  milestone: Named | null;
  projects: Named[];
  /** The name of the Linear workflow state. */
  status: string | null;
  priority: number | null;
  due_date: string | null;
};

/** Where to create an Issue: the Repo of the config by name, and one GitHub repository or Linear team of that Repo. */
export type CreateTarget = { repo: string; tracker: TrackerName; source: string };

/** A write with no outcome yet, which is pending, or with the outcome that the Tracker gave: done, or skipped or failed with the reason. */
type Settlement =
  | { outcome: null; settled_at: null; reason: null }
  | { outcome: "done"; settled_at: number; reason: null }
  | { outcome: "skipped" | "failed"; settled_at: number; reason: string };

/** The base of each field: its value as Lander last read it, and for the team, the key of the team of the Issue, which is its source. */
type Bases = IssueValues & { team: string };

/** A change with its base: the value of its field that Lander had stored when the write was made. */
type Edit = { [F in Field]: { issue_id: number; field: F; base: Bases[F] } & Changes[F] }[Field];

type Create = { field: "issue"; kind: "create"; base: null; value: NewIssue };

/** The links of an Issue that its delete drops: its blockers, the Issues that it blocks, its parent, and its sub-issues. */
export type IssueLinks = { blockers: IssueRef[]; blocking: IssueRef[]; parent: IssueRef | null; children: IssueRef[] };

/** The links of a Project that its delete drops: its member Issues. */
export type ProjectLinks = { members: IssueRef[] };

/** The value of a delete: the IDs of its re-wire writes, which are each done before the delete goes out. */
export type DeleteValue = { rewire: number[] };

/** The base of a delete is each link that the user agreed to drop: the links that the user saw, less each link that a re-wire write takes away. */
type IssueDelete = { field: "issue"; kind: "delete"; issue_id: number; base: IssueLinks; value: DeleteValue };

/** The Project of a write, with the ID of its row, its ID in the Tracker, and its title. A Project belongs to no Repo and no source. */
type ProjectRef = { id: number; source_id: string; title: string };

type ProjectDelete = { field: "project"; kind: "delete"; issue_id: null; project: ProjectRef; repo_id: null; source: null; base: ProjectLinks; value: DeleteValue };

/** A change of the text of a Project. Both Trackers take a set of the summary and of the body. */
export type ProjectChange = { field: keyof ProjectValues; kind: "set"; value: string };

/** A change of the text of a Project with its base: the text that Lander had stored when the write was made. */
type ProjectEdit = ProjectChange & { issue_id: null; project: ProjectRef; repo_id: null; source: null; base: string };

/** The Issue, the Repo, and the source of a write to an Issue: those of its Issue, or of its create. The Issue is null for a create that is not done. */
type IssuePlace = { issue_id: number | null; repo_id: number; source: string };

/**
 * One write of Lander to a Tracker, with its Tracker. A write to an Issue has the Repo and the source of its Issue, or of its create. A
 * write to a Project, an edit of its text or its delete, has its Project, and the Tracker of its Project.
 */
export type Write = {
  id: number;
  /** `edit:<UUID>`, `create:<UUID>`, and `delete:<UUID>` for a write of the user, and the source ID of the write that telemetry derives from the stage. */
  source_id: string;
  tracker: TrackerName;
  made_at: number;
  /** The time that telemetry first sent the mutation, the create, or the delete of the write. Null for a write that it settled with no send. */
  sent_at: number | null;
} & Settlement &
  ((IssuePlace & (Edit | Create | IssueDelete)) | ProjectDelete | ProjectEdit);

/** Which writes to read: the writes of one Issue, the writes of one Project, the writes with these IDs, or each pending write. */
export type WriteSelection = { issue: number } | { project: number } | { ids: readonly number[] } | "pending";

/** A create of an Issue. */
export type CreateWrite = Extract<Write, { kind: "create" }>;

export const trackerWords = { github: "GitHub", linear: "Linear" } as const;
const sourceWords = { github: "GitHub repository", linear: "Linear team" } as const;
export const kindWords = { label: "label", person: "person to assign", milestone: "milestone", project: "Project", status: "status" } as const satisfies Record<OptionKind, string>;

/** The place of the options of a source, for example `the GitHub repository acme/data`. */
export function placeOf(tracker: TrackerName, source: string): string {
  return `the ${sourceWords[tracker]} ${source}`;
}

/**
 * The change of a write as text, for example `add label "bug"`, `status "Done" in Billing`, `new Issue "Refunds" in acme/data`, or
 * `delete the Project "Billing"`. The text of each other write to an Issue does not name the Issue.
 */
export function writeText(write: Write): string {
  const quoted = (value: Named | null) => (value === null ? "none" : `"${value.name}"`);
  switch (write.field) {
    case "project":
      return `delete the Project "${write.project.title}"`;
    case "issue": {
      if (write.kind === "delete") return "delete";
      const [project] = write.value.projects;
      return `new Issue "${write.value.title}" in ${write.source}${project === undefined ? "" : ` in the Project ${quoted(project)}`}`;
    }
    case "title":
      return `title "${write.value}"`;
    case "body":
      return "body";
    case "summary":
      return "summary";
    case "state":
      return `state ${write.value}`;
    case "status":
      if (write.value.name === null) return "state closed";
      return `status "${write.value.name}"${write.value.project === null ? "" : ` in ${write.value.project.name}`}`;
    case "labels":
      return `${write.kind} label ${quoted(write.value)}`;
    case "projects":
      return write.kind === "set" ? `Project ${quoted(write.value)}` : `${write.kind} Project ${quoted(write.value)}`;
    case "assignees":
      return write.kind === "set" ? `assignee ${quoted(write.value)}` : `${write.kind} assignee ${quoted(write.value)}`;
    case "blockers":
      return `${write.kind} blocker ${write.value.key}`;
    case "parent":
      return `parent ${write.value?.key ?? "none"}`;
    case "milestone":
      return `milestone ${quoted(write.value)}`;
    case "priority":
      return `priority ${priorities[write.value]}`;
    case "due_date":
      return `due date ${write.value ?? "none"}`;
    case "team":
      return `team ${write.value}`;
  }
}

/**
 * The note of a move to a Linear team that no Repo of the config names, which the board and the CLI show with the write: the Issue leaves
 * the board after the move. Undefined for each other write. It reads the key of the Issue only for a move.
 */
export function moveNote(db: Database, repos: readonly Pick<Config["repos"][number], "linear">[], write: Write): string | undefined {
  if (write.field !== "team" || repos.some(({ linear }) => linear.some((team) => team.toLowerCase() === write.value.toLowerCase()))) return undefined;
  return `${write.value} is in no Repo, so ${readIssueValues(db, write.issue_id).key} leaves the board after the move.`;
}

/** A value of the kind to pick, with the Project that it belongs to. */
type Choice = { kind: OptionKind; parent: string | null; value: Named };

/** The reason that the place has no option for the choice, or undefined when it has it. */
export function unoffered(options: TrackerOption[], place: string, { kind, parent, value }: Choice): string | undefined {
  if (options.some((option) => option.kind === kind && option.parent === parent && option.id === value.id && option.name === value.name)) return undefined;
  return `There is no ${kindWords[kind]} "${value.name}" in ${place}. Telemetry reads the values to pick on each poll.`;
}

function priorityRefusal(priority: number): string | undefined {
  if (Number.isInteger(priority) && priority >= 0 && priority < priorities.length) return undefined;
  return `A Linear priority is a number from 0 to 4: ${priorities.map((name, index) => `${index} ${name}`).join(", ")}.`;
}

function dateRefusal(date: string | null): string | undefined {
  // A month past 12 gives an invalid Date, whose toISOString throws, and a day past the end of its month moves to the next month.
  const day = new Date(`${date}T00:00:00Z`);
  if (date === null || (/^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(day.getTime()) && day.toISOString().startsWith(date))) return undefined;
  return `A due date is a day as YYYY-MM-DD, for example 2026-12-31, not ${date}.`;
}

/** The ID of a Linear project milestone is unique to its Project, so the milestone of a Linear Issue is an option of the Project of the Issue. */
function milestoneParent(tracker: TrackerName, projects: Named[]): string | null {
  return tracker === "linear" ? (projects[0]?.id ?? null) : null;
}

/** The reason that the status change does not fit the Issue, or undefined when it does. */
function statusRefusal({ tracker, key, values }: StoredIssue, options: TrackerOption[], place: string, { project, name }: StatusChange): string | undefined {
  if (project === null && tracker === "github") return `A status of ${key} is in one GitHub Project. Name the Project.`;
  if (project !== null && tracker === "linear") return `A Linear Issue has its status in no Project.`;
  const status = values.status.find((each) => each.project?.id === project?.id);
  if (status === undefined) return `${key} is in no GitHub Project "${project?.name}".`;
  if (status.option?.name === name) return `${key} has the status "${name}" already.`;
  if (options.some((option) => option.kind === "status" && option.parent === (project?.id ?? null) && option.name === name)) return undefined;
  return `There is no status "${name}" in ${project === null ? place : `the GitHub Project "${project.name}"`}.`;
}

/** The key of the Linear team with the key in any case, as telemetry last read the teams, or undefined when telemetry read no such team. */
function teamKey(db: Database, key: string): string | undefined {
  return db.query<{ key: string }, [string]>("SELECT source AS key FROM option WHERE tracker = 'linear' AND kind = 'team' AND source = ?").get(key)?.key;
}

/**
 * The reason that the Issue cannot move to the Linear team with the key, or undefined when it can: a team that telemetry read, other than
 * its own. An Issue with a `work` row stays, because its agent, its PRs, and its history stay in its Repo, as an end at done keeps them. So
 * does an Issue whose start runs, as its claim tells, and a claim refuses an Issue with a pending move, so no Issue moves with an agent.
 */
function teamRefusal(db: Database, { id, key, source }: StoredIssue, team: string): string | undefined {
  if (team.toLowerCase() === source.toLowerCase()) return `${key} is in the Linear team ${source} already.`;
  if (teamKey(db, team) !== team) return `There is no Linear team ${team} that telemetry read. Telemetry reads the teams on each poll.`;
  const work = db.query<{ ended: number }, [number]>("SELECT EXISTS (SELECT 1 FROM agent_end WHERE agent_end.agent_id = work.agent_id) AS ended FROM work WHERE issue_id = ?").get(id);
  const claim = db.query<{ pid: number }, [number]>("SELECT pid FROM issue_claim WHERE issue_id = ?").get(id);
  if ((work !== null && work.ended === 0) || (claim !== null && isAlive(claim.pid))) return `${key} has an agent. End the agent first, then move the Issue.`;
  if (work !== null) return `${key} has the work of an agent that ended, which stays in its Repo, so Lander does not move the Issue.`;
  return undefined;
}

/** The reason to refuse the change of the Issue, or undefined when the change fits: the Tracker has the value, and the value is new. */
function refusal(db: Database, issue: StoredIssue, change: Change): string | undefined {
  const { tracker, key, values } = issue;
  const kinds: Partial<Record<Field, readonly Change["kind"][]>> = editable[tracker];
  const allowed = kinds[change.field];
  if (allowed === undefined) return `A ${trackerWords[tracker]} Issue has no ${change.field.replace("_", " ")} that Lander can change.`;
  if (!allowed.includes(change.kind)) return `A ${trackerWords[tracker]} Issue takes ${allowed.join(" or ")} of ${change.field}, not ${change.kind}.`;
  const options = readOptions(db, tracker, issue.source);
  const place = placeOf(tracker, issue.source);
  switch (change.field) {
    case "title":
      if (change.value.trim() === "") return "The title of an Issue cannot be empty.";
      return change.value === values.title ? `${key} has this title already.` : undefined;
    case "body":
      return change.value === values.body ? `${key} has this body already.` : undefined;
    case "state":
      return change.value === values.state ? `${key} is ${values.state} already.` : undefined;
    case "status":
      return statusRefusal(issue, options, place, change.value);
    case "labels": {
      const { name } = change.value;
      if (change.kind === "remove") return values.labels.includes(name) ? undefined : `${key} has no label "${name}".`;
      return values.labels.includes(name) ? `${key} has the label "${name}" already.` : unoffered(options, place, { kind: "label", parent: null, value: change.value });
    }
    case "projects":
    case "assignees": {
      const kind = change.field === "projects" ? "project" : "person";
      const word = change.field === "projects" ? "Project" : "assignee";
      const current = values[change.field];
      if (change.kind === "set") {
        if ((current[0]?.id ?? null) === (change.value?.id ?? null)) return `${key} has ${change.value === null ? `no ${word}` : `the ${word} "${change.value.name}"`} already.`;
        return change.value === null ? undefined : unoffered(options, place, { kind, parent: null, value: change.value });
      }
      const has = current.some(({ id }) => id === change.value.id);
      if (change.kind === "remove") return has ? undefined : `${key} has no ${word} "${change.value.name}".`;
      return has ? `${key} has the ${word} "${change.value.name}" already.` : unoffered(options, place, { kind, parent: null, value: change.value });
    }
    case "blockers": {
      const blocker = change.value;
      const linked = values.blockers.some(({ id }) => id === blocker.id);
      if (change.kind === "remove") return linked ? undefined : `${blocker.key} does not block ${key}.`;
      if (linked) return `${blocker.key} blocks ${key} already.`;
      if (blocker.id === issue.source_id) return `${key} cannot block itself.`;
      const found = db.query<{ id: number }, [TrackerName, string, string, string]>("SELECT id FROM issue WHERE tracker = ? AND source = ? AND source_id = ? AND key = ?").get(tracker, issue.source, blocker.id, blocker.key);
      return found === null ? `There is no Issue ${blocker.key} in ${place} that Lander read.` : undefined;
    }
    case "milestone": {
      if ((values.milestone?.id ?? null) === (change.value?.id ?? null)) return `${key} has ${change.value === null ? "no milestone" : `the milestone "${change.value.name}"`} already.`;
      if (change.value === null) return undefined;
      const parent = milestoneParent(tracker, values.projects);
      if (tracker === "linear" && parent === null) return `${key} is in no Linear Project, and each Linear milestone belongs to a Project.`;
      return unoffered(options, place, { kind: "milestone", parent, value: change.value });
    }
    case "priority":
      return priorityRefusal(change.value) ?? (change.value === values.priority ? `${key} has the priority ${priorities[change.value]} already.` : undefined);
    case "due_date":
      return dateRefusal(change.value) ?? (change.value === values.due_date ? `${key} has ${change.value === null ? "no due date" : `the due date ${change.value}`} already.` : undefined);
    case "team":
      return teamRefusal(db, issue, change.value);
  }
}

/**
 * The reason to refuse the change of the text of the Project, or undefined when it fits. A change that changes nothing is refused, and so
 * is an empty value of a field that the Tracker cannot clear: GitHub keeps the summary and the body of a Project, and Linear its body, for
 * an empty value. Linear clears the summary of a Project.
 */
function projectRefusal({ tracker, title, values }: StoredProject, { field, value }: ProjectChange): string | undefined {
  if (value.trim() === "" && (tracker === "github" || field === "body")) return `${trackerWords[tracker]} cannot clear the ${field} of a Project, so give it a text.`;
  return value === values[field] ? `The Project "${title}" has this ${field} already.` : undefined;
}

/** The reason to refuse a create in the source, or undefined when each field fits the Tracker and each value is an option of the source. */
function createRefusal(db: Database, tracker: TrackerName, source: string, fields: Omit<NewIssue, "id">): string | undefined {
  if (fields.title.trim() === "") return "The title of an Issue cannot be empty.";
  if (tracker === "github" && (fields.status !== null || fields.priority !== null || fields.due_date !== null)) return "A GitHub Issue has no status, priority, or due date that a create sets.";
  if (tracker === "linear" && (fields.projects.length > 1 || fields.assignees.length > 1)) return "A Linear Issue has one Project and one assignee at most.";
  const options = readOptions(db, tracker, source);
  const place = placeOf(tracker, source);
  const parent = milestoneParent(tracker, fields.projects);
  if (fields.milestone !== null && tracker === "linear" && parent === null) return "Each Linear milestone belongs to a Project, so give the Project too.";
  const { status } = fields;
  if (status !== null && !options.some((option) => option.kind === "status" && option.parent === null && option.name === status)) return `There is no status "${status}" in ${place}.`;
  const choices = [
    ...fields.labels.map((value): Choice => ({ kind: "label", parent: null, value })),
    ...fields.assignees.map((value): Choice => ({ kind: "person", parent: null, value })),
    ...fields.projects.map((value): Choice => ({ kind: "project", parent: null, value })),
    ...(fields.milestone === null ? [] : [{ kind: "milestone", parent, value: fields.milestone } satisfies Choice]),
  ];
  for (const choice of choices) {
    const reason = unoffered(options, place, choice);
    if (reason !== undefined) return reason;
  }
  return (fields.priority === null ? undefined : priorityRefusal(fields.priority)) ?? dateRefusal(fields.due_date);
}

/**
 * A new write. `base` and `value` are JSON, and `base` is null only for a create. `repo_id`, `tracker`, and `source` name the place of a
 * create. Each other write takes them from its Issue, and the delete of a Project takes its Tracker from its Project.
 */
export type NewRow = {
  source_id: string;
  issue_id: number | null;
  project_id: number | null;
  repo_id: number | null;
  tracker: TrackerName | null;
  source: string | null;
  field: Field | keyof ProjectValues | "issue" | "project";
  kind: Change["kind"] | "create" | "delete";
  base: string | null;
  value: string;
};

/** Inserts a pending write, and gives its ID. A second write with the same source ID changes nothing. Call it in a transaction. */
export function insertWrite(db: Database, row: NewRow, now: number): number {
  const { lastInsertRowid } = db
    .query<never, [string, number | null, number | null, number | null, TrackerName | null, string | null, string, string, string | null, string, number]>(
      "INSERT INTO write (source_id, issue_id, project_id, repo_id, tracker, source, field, kind, base, value, made_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (source_id) DO NOTHING",
    )
    .run(row.source_id, row.issue_id, row.project_id, row.repo_id, row.tracker, row.source, row.field, row.kind, row.base, row.value, now);
  return Number(lastInsertRowid);
}

/** The columns of the write of a change of an Issue, with the stored value of its field as the base. */
export function editRow(issue: StoredIssue, sourceId: string, change: Change): NewRow {
  return {
    source_id: sourceId,
    issue_id: issue.id,
    project_id: null,
    repo_id: null,
    tracker: null,
    source: null,
    field: change.field,
    kind: change.kind,
    base: JSON.stringify(change.field === "team" ? issue.source : issue.values[change.field]),
    value: JSON.stringify(change.value),
  };
}

/**
 * The columns of a write of the user to the Issue or the Project as the user saw it, with a new source ID. A change that `addEdit` refuses
 * throws the reason. Call it in the transaction that adds the write.
 */
export function userEditRow(db: Database, seen: StoredIssue, change: Change): NewRow;
export function userEditRow(db: Database, seen: StoredProject, change: ProjectChange): NewRow;
export function userEditRow(db: Database, seen: StoredIssue | StoredProject, change: Change | ProjectChange): NewRow;
export function userEditRow(db: Database, seen: StoredIssue | StoredProject, change: Change | ProjectChange): NewRow {
  const sourceId = `edit:${crypto.randomUUID()}`;
  if ("key" in seen) {
    // A team key matches in any case, and the write holds the key as Linear spells it, which the read of a move compares.
    const edit = (change.field === "team" ? { ...change, value: teamKey(db, change.value) ?? change.value } : change) as Change;
    const reason = refusal(db, seen, edit);
    if (reason !== undefined) throw new Error(reason);
    return editRow(seen, sourceId, edit);
  }
  const text = change as ProjectChange;
  const reason = projectRefusal(seen, text);
  if (reason !== undefined) throw new Error(reason);
  return { source_id: sourceId, issue_id: null, project_id: seen.id, repo_id: null, tracker: null, source: null, field: text.field, kind: "set", base: JSON.stringify(seen.values[text.field]), value: JSON.stringify(text.value) };
}

/**
 * Adds a write of the user from the board or the CLI to the Issue or the Project as the user saw it, and gives its ID. Telemetry sends it.
 * The base of the write is the value of the field that the user saw, which `readIssueValues` or `readProjectValues` gave when the form or
 * the command read it, so a newer value that a poll stored in the meantime is a change in the Tracker, and it wins. A change of a field
 * that the Tracker of the Issue does not have, a value that is not an option of the source of the Issue, a blocker that is not an Issue of
 * the same source, an empty text of a Project that its Tracker cannot clear, and a change that changes nothing each throw the reason, and
 * add no write. It makes no network call.
 */
export function addEdit(db: Database, seen: StoredIssue, change: Change, now: number): number;
export function addEdit(db: Database, seen: StoredProject, change: ProjectChange, now: number): number;
export function addEdit(db: Database, seen: StoredIssue | StoredProject, change: Change | ProjectChange, now: number): number {
  return db.transaction(() => insertWrite(db, userEditRow(db, seen, change), now)).immediate();
}

/** The ID of the row of the Repo with the name, which telemetry writes on its first poll of the Repo, or undefined before that poll. */
export function repoIdOf(db: Database, name: string): number | undefined {
  return db.query<{ id: number }, [string]>("SELECT id FROM repo WHERE name = ?").get(name)?.id;
}

/**
 * Adds a create of an Issue in the source of the target from the board or the CLI, and gives the ID of the write. Telemetry sends it, and
 * links the write to the row of the new Issue when the Tracker shows the Issue. A Repo or a source that the config does not name, a Repo
 * that telemetry has not written yet, and a field that does not fit the source each throw the reason, and add no write. It makes no
 * network call.
 */
export function addCreate(db: Database, repos: readonly Pick<Config["repos"][number], "name" | "github" | "linear">[], target: CreateTarget, fields: Omit<NewIssue, "id">, now: number): number {
  return db
    .transaction(() => {
      const repo = repos.find(({ name }) => name === target.repo);
      if (repo === undefined) throw new Error(`config.toml has no Repo with the name ${target.repo}. The name of a Repo is the last part of its path.`);
      const source = repo[target.tracker].find((each) => each.toLowerCase() === target.source.toLowerCase());
      if (source === undefined) throw new Error(`The Repo ${repo.name} has no ${sourceWords[target.tracker]} ${target.source} in config.toml.`);
      const repoId = repoIdOf(db, repo.name);
      if (repoId === undefined) throw new Error(`Telemetry has not read the Repo ${repo.name} yet. Start the board, and try again after its first poll.`);
      const reason = createRefusal(db, target.tracker, source, fields);
      if (reason !== undefined) throw new Error(reason);
      const id = crypto.randomUUID();
      const value: NewIssue = { ...fields, id: target.tracker === "linear" ? id : null };
      return insertWrite(
        db,
        { source_id: `create:${id}`, issue_id: null, project_id: null, repo_id: repoId, tracker: target.tracker, source, field: "issue", kind: "create", base: null, value: JSON.stringify(value) },
        now,
      );
    })
    .immediate();
}

/**
 * Adds a write that telemetry derives from the stage of the Issue, with the source ID that names it, for example
 * `status:<tracker>:<ID of the Issue>:<ID of the rung>:<merge commit>`. A second call with the same source ID changes nothing, so each
 * poll derives each write one time. It makes none of the checks of a write of the user, so the Tracker gives the outcome.
 */
export function deriveWrite(db: Database, issueId: number, sourceId: string, change: Change, now: number): void {
  db.transaction(() => insertWrite(db, editRow(readIssueValues(db, issueId), sourceId, change), now)).immediate();
}

type WriteRow = Omit<Write, "base" | "value" | "project"> & { base: string | null; value: string; project_id: number | null; project_source_id: string | null; project_title: string | null };

/**
 * The writes of the selection, oldest first. Each write that migration 15 made from a signal of a write of before is left out: it kept
 * only the fact of its signal, and the signal still shows it.
 */
export function readWrites(db: Database, which: WriteSelection): Write[] {
  const [where, parameters]: [string, (number | string)[]] =
    which === "pending"
      ? ["write.outcome IS NULL", []]
      : "issue" in which
        ? ["write.issue_id = ?", [which.issue]]
        : "project" in which
          ? ["write.project_id = ?", [which.project]]
          : ["write.id IN (SELECT value FROM json_each(?))", [JSON.stringify(which.ids)]];
  return db
    .query<WriteRow, (number | string)[]>(
      `SELECT write.id, write.source_id, write.issue_id, coalesce(write.repo_id, issue.repo_id) AS repo_id, coalesce(write.tracker, issue.tracker, project.tracker) AS tracker,
        coalesce(write.source, issue.source) AS source, write.field, write.kind, write.base, write.value, write.made_at, write.sent_at, write.settled_at, write.outcome, write.reason,
        write.project_id, project.source_id AS project_source_id, project.title AS project_title
      FROM write LEFT JOIN issue ON issue.id = write.issue_id LEFT JOIN project ON project.id = write.project_id WHERE write.value IS NOT NULL AND ${where} ORDER BY write.id`,
    )
    .all(...parameters)
    .map(({ base, value, project_id, project_source_id, project_title, ...row }) => {
      const project = project_id === null ? {} : { project: { id: project_id, source_id: project_source_id, title: project_title } };
      return { ...row, ...project, base: base === null ? null : JSON.parse(base), value: JSON.parse(value) } as Write;
    });
}
