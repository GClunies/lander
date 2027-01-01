import type { Database } from "bun:sqlite";
import type { Config } from "../config/load.ts";
import type { TrackerName } from "../config/user-file.ts";

/** A value of a Tracker that a write can name, for example a label, a person, a milestone, a Project, or a status, with its ID in the Tracker. */
export type Named = { id: string; name: string };

/** An Issue that a write names, for example a blocker or a parent: its ID in the Tracker, and its key. */
export type IssueRef = { id: string; key: string };

/**
 * The phase of an Issue: the type that the Tracker stores with its status, which is the type of a Linear workflow state or the category of a
 * GitHub issue status. It is not the stage, and no stage reads it.
 */
export type Phase = "triage" | "backlog" | "planned" | "started" | "completed" | "cancelled" | "duplicate";

/**
 * The status of an Issue in one place: its own status, the GitHub issue status or the Linear workflow state, with no Project, or the
 * option of the Status field of its item in one GitHub Project. The option is null when the place has no status, or when Lander has not
 * read it yet.
 */
type Status = { project: Named | null; option: Named | null };

/** The value of each field of an Issue, as Lander last read it from the Tracker. A write keeps the value of its field as its base. */
export type IssueValues = {
  title: string;
  body: string;
  state: "open" | "closed";
  /** First the status of the Issue itself, with no Project, and then, on GitHub, one for each Project of the Issue, in the order of `projects`. */
  status: [Status, ...Status[]];
  /** Null for an Issue that Lander has not read since migration 34. No write changes it, because it follows the status. */
  phase: Phase | null;
  /** The names of the labels. */
  labels: string[];
  /** The Projects of the Issue, in the order of the Tracker. The board shows the Issue under the first one. A Linear Issue has at most one. */
  projects: Named[];
  /** The blockers that have a row in a Repo of the config. */
  blockers: IssueRef[];
  /** The parent of the Issue, when the parent has a row in a Repo of the config. */
  parent: IssueRef | null;
  /** A Linear Issue has at most one. */
  assignees: Named[];
  /** The GitHub milestone, or the Linear project milestone. */
  milestone: Named | null;
  /** The Linear priority: 0 none, 1 urgent, 2 high, 3 medium, 4 low. Null for GitHub, and for a Linear Issue that Lander has not read since migration 15. */
  priority: number | null;
  /** The Linear due date, `YYYY-MM-DD`. Null for GitHub. */
  due_date: string | null;
  /**
   * The Linear estimate: the number that Linear stores as its ID, and its label on the scale of the team of the Issue as its name, for
   * example `3` and `M` on a T-shirt scale. Null for GitHub, and for a Linear Issue with no estimate.
   */
  estimate: Named | null;
};

/** An Issue as Lander last read it, with its Tracker, its source (the GitHub repository or the Linear team), and its ID in the Tracker. */
export type StoredIssue = { id: number; repo_id: number; tracker: TrackerName; source: string; source_id: string; key: string; values: IssueValues };

/** An Issue or a Project, by the ID of its row. */
export type Target = { kind: "issue"; id: number } | { kind: "project"; id: number };

/**
 * The text of a Project, as Lander last read it: the summary, which is the short description of a GitHub Project and the description of a
 * Linear Project, and the body, which is the README of a GitHub Project and the content of a Linear Project. A write keeps it as its base.
 */
export type ProjectValues = { summary: string; body: string };

/** A Project as Lander last read it, with its Tracker and its ID in the Tracker. A Project belongs to no Repo and no source. */
export type StoredProject = { id: number; tracker: TrackerName; source_id: string; title: string; url: string; values: ProjectValues };

/** The Project with the ID as Lander last read it. An ID with no Project throws. */
export function readProjectValues(db: Database, projectId: number): StoredProject {
  const row = db
    .query<Omit<StoredProject, "values"> & ProjectValues, [number]>("SELECT id, tracker, source_id, title, url, summary, body FROM project WHERE id = ?")
    .get(projectId);
  if (row === null) throw new Error(`No Project has the ID ${projectId}.`);
  const { summary, body, ...project } = row;
  return { ...project, values: { summary, body } };
}

/**
 * The kinds of value that a user can pick for a write. A `status` is a GitHub issue status, the option of the Status field of a GitHub
 * Project, or a Linear workflow state. An `estimate` is a value of the estimate scale of a Linear team, with the number that Linear stores as its ID.
 */
export type OptionKind = "label" | "person" | "milestone" | "project" | "status" | "estimate";

/**
 * A value that a user can pick for an Issue of a source, as telemetry last read it. `parent` is the ID in the Tracker of the Project of a
 * Status option of a GitHub Project or of a Linear project milestone, and null for each other option. `start` is only on the status that
 * Lander sets on an Issue of the source when its agent starts, which at most one option is.
 */
export type TrackerOption = Named & { kind: OptionKind; parent: string | null; start?: true };

type IssueRow = Omit<StoredIssue, "values"> &
  Pick<IssueValues, "title" | "body" | "state" | "phase" | "priority" | "due_date"> & {
    labels: string;
    assignees: string;
    milestone: string | null;
    status: string | null;
    estimate: string | null;
  };

/**
 * The SQL of the label of the estimate of the row `issue`: the name of the value of the estimate scale of its Linear team with its number,
 * or the number when the scale that telemetry last read has no such value, or null when the Issue has no estimate.
 */
export const estimateLabel = `coalesce((SELECT name FROM option WHERE option.tracker = 'linear' AND option.source = issue.source AND option.kind = 'estimate'
  AND option.source_id = CAST(issue.estimate AS TEXT)), CAST(issue.estimate AS TEXT))`;

/** A Named value of a JSON column, or null. */
function named(json: string | null): Named | null {
  return json === null ? null : JSON.parse(json);
}

/** The Issue with the ID as Lander last read it. An ID with no Issue throws. */
export function readIssueValues(db: Database, issueId: number): StoredIssue {
  const row = db
    .query<IssueRow, [number]>(
      `SELECT id, repo_id, tracker, source, source_id, key, title, body, state, labels, assignees, milestone, status, phase, priority, due_date,
        CASE WHEN estimate IS NULL THEN NULL ELSE json_object('id', CAST(estimate AS TEXT), 'name', ${estimateLabel}) END AS estimate FROM issue WHERE id = ?`,
    )
    .get(issueId);
  if (row === null) throw new Error(`No Issue has the ID ${issueId}.`);
  const items = db
    .query<Named & { option: string | null }, [number]>(
      "SELECT project.source_id AS id, project.title AS name, issue_project.status_option AS option FROM issue_project JOIN project ON project.id = issue_project.project_id WHERE issue_project.issue_id = ? ORDER BY issue_project.position",
    )
    .all(issueId);
  const projects = items.map(({ id, name }) => ({ id, name }));
  const { id, repo_id, tracker, source, source_id, key, title, body, state, phase, priority, due_date } = row;
  return {
    id,
    repo_id,
    tracker,
    source,
    source_id,
    key,
    values: {
      title,
      body,
      state,
      status: [{ project: null, option: named(row.status) }, ...(tracker === "github" ? items.map(({ id, name, option }) => ({ project: { id, name }, option: named(option) })) : [])],
      phase,
      labels: JSON.parse(row.labels),
      projects,
      blockers: db
        .query<IssueRef, [number]>("SELECT issue.source_id AS id, issue.key FROM blocked_by JOIN issue ON issue.id = blocked_by.blocker_id WHERE blocked_by.issue_id = ? ORDER BY issue.id")
        .all(issueId),
      parent: db.query<IssueRef, [number]>("SELECT parent.source_id AS id, parent.key FROM issue JOIN issue AS parent ON parent.id = issue.parent_id WHERE issue.id = ?").get(issueId),
      assignees: JSON.parse(row.assignees),
      milestone: named(row.milestone),
      priority,
      due_date,
      estimate: named(row.estimate),
    },
  };
}

/** The options of the source of the Tracker, in the order of the Tracker. A Linear team is an option of the workspace, which `readTeams` gives. */
export function readOptions(db: Database, tracker: TrackerName, source: string): TrackerOption[] {
  return db
    .query<Omit<TrackerOption, "start"> & { start: 0 | 1 }, [TrackerName, string]>(
      "SELECT kind, parent, source_id AS id, name, start FROM option WHERE tracker = ? AND source = ? AND kind <> 'team' ORDER BY option.id",
    )
    .all(tracker, source)
    .map(({ start, ...option }) => (start === 1 ? { ...option, start: true } : option));
}

/** A Linear team that the sign-in of Linear can see: its key, its ID in Linear, its name, and the Repo of the config that names it, or null. */
export type Team = { key: string; id: string; name: string; repo: string | null };

/**
 * The Linear teams to move a Linear Issue to, as telemetry last read them: the teams of the Repos first, in the order of the config, and
 * then each other team by name.
 */
export function readTeams(db: Database, repos: readonly Pick<Config["repos"][number], "name" | "linear">[]): Team[] {
  const teams = db.query<Omit<Team, "repo">, []>("SELECT source AS key, source_id AS id, name FROM option WHERE tracker = 'linear' AND kind = 'team'").all();
  const configured = repos.flatMap(({ name, linear }) => linear.map((key) => ({ key: key.toLowerCase(), repo: name })));
  return teams
    .map((team) => {
      const at = configured.findIndex(({ key }) => key === team.key.toLowerCase());
      return { team: { ...team, repo: configured[at]?.repo ?? null }, rank: at === -1 ? configured.length : at };
    })
    .toSorted((a, b) => a.rank - b.rank || a.team.name.localeCompare(b.team.name, "en"))
    .map(({ team }) => team);
}
