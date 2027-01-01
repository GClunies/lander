import type { Database } from "bun:sqlite";
import type { TrackerName } from "../../../src/core/config/user-file.ts";
import { openDatabase } from "../../../src/core/database.ts";
import type { Named, Phase } from "../../../src/core/sync/values.ts";
import { readWrites } from "../../../src/core/sync/write.ts";
import type { Poll } from "../../../src/telemetry/pull-request/pull-request.ts";
import { recordIssue, writeProject } from "../../../src/telemetry/tracker/issue-rows.ts";
import { type FieldChange, sendWrites, type StatusPlace, type TrackerLink, type Writer, type Writers } from "../../../src/telemetry/tracker/send.ts";
import { githubPhases } from "../../../src/telemetry/tracker/phases.ts";
import type { TrackerIssue, TrackerProjectText } from "../../../src/telemetry/tracker/tracker.ts";
import { fakeGitHub, planningStatuses } from "../fake-github.ts";

// A made-up GitHub and Linear that keep each Issue in memory, behind the `Writer` of each Tracker, and a database with the Repo data
// that holds these Issues as a poll wrote them.

/** A status that an Issue itself can have, with the phase that its Tracker stores with it. */
type OwnStatus = Named & { phase: Phase };
const ownStatuses = {
  github: planningStatuses.map(({ id, name, category }): OwnStatus => ({ id, name, phase: githubPhases[category.key] })),
  linear: [
    { id: "ws1", name: "Todo", phase: "planned" },
    { id: "ws2", name: "In Progress", phase: "started" },
    { id: "ws9", name: "Done", phase: "completed" },
  ],
} satisfies Record<TrackerName, OwnStatus[]>;
const closedPhases: readonly Phase[] = ["completed", "cancelled", "duplicate"];

/** The state, the status, and the phase that the status of the name gives an Issue: the status decides the state, in GitHub as in Linear. */
export function inStatus(tracker: TrackerName, name: string): Pick<TrackerIssue, "state" | "status" | "phase"> {
  const position = ownStatuses[tracker].findIndex((each) => each.name === name);
  const status = ownStatuses[tracker][position];
  if (status === undefined) throw new Error(`The made-up ${tracker} has no status ${name}.`);
  return { state: closedPhases.includes(status.phase) ? "closed" : "open", status: { id: status.id, name, position }, phase: status.phase };
}

/**
 * An Issue of the Tracker with no value but the ones given. Each Linear Issue has a workflow state, and a GitHub Issue from before the
 * issue statuses has none.
 */
export function trackerIssue(tracker: TrackerName, issue: Pick<TrackerIssue, "source_id" | "key"> & Partial<TrackerIssue>): TrackerIssue {
  const closed = issue.state === "closed";
  return {
    source: tracker === "github" ? "acme/data" : "DATA",
    title: "",
    body: "",
    url: `https://example.com/${issue.key}`,
    ...(tracker === "linear" ? inStatus("linear", closed ? "Done" : "Todo") : { state: "open", status: null, phase: closed ? "completed" : "backlog" }),
    updated_at: "2026-12-01T00:00:00Z",
    labels: [],
    projects: [],
    blockers: [],
    parent: null,
    assignees: [],
    milestone: null,
    priority: tracker === "linear" ? 0 : null,
    due_date: null,
    estimate: null,
    pullRequests: [],
    ...issue,
  };
}

const billing = { source_id: "p1", title: "Billing", url: "https://github.com/orgs/acme/projects/1", updated_at: "2026-12-01T00:00:00Z", item_id: "item-14-p1" };
const linearDone = { id: "ws9", name: "Done" };

/**
 * The text that Linear stores for the Markdown of the description of an Issue or the content of a Project, as a mutation sent to Linear
 * on 2026-12-21 showed it: a `- ` bullet becomes `* `, CRLF becomes LF, and each line and the text lose their trailing spaces and blank lines.
 * Linear stores the text again with no change.
 */
export function linearMarkdown(text: string): string {
  const lines = text.replaceAll("\r\n", "\n").split("\n").map((line) => (line.startsWith("- ") ? `* ${line.slice(2)}` : line).trimEnd());
  return lines.join("\n").replace(/\n+$/, "");
}

/**
 * A made-up Tracker with these Issues and Projects. `statuses` holds the statuses of each GitHub Project by its ID. `sent` gets one line for each mutation. With `lag`, the read right after the next mutation still gives the Issue or the
 * Project before it. Linear rewrites the Markdown of each body that a mutation sets, as `linearMarkdown` does.
 */
function modelTracker(tracker: TrackerName, issues: TrackerIssue[], texts: TrackerProjectText[], statuses: Record<string, Named[]>, sent: string[]) {
  const world = new Map(issues.map((issue) => [issue.source_id, issue]));
  const projects = new Map(texts.map((project) => [project.source_id, project]));
  const state = { lag: false, stale: undefined as Map<string, TrackerIssue> | undefined, staleProjects: undefined as Map<string, TrackerProjectText> | undefined };
  /** Why the Tracker hides an Issue: a Linear Issue in the trash, or archived with its deleted Project. */
  const hidden = new Map<string, "trashed" | "archived">();
  /** The IDs of the Projects that the Tracker deleted, or moved to the trash. */
  const removedProjects = new Set<string>();
  const made: string[] = [];
  let moves = 0;
  const mutated = (issue: TrackerIssue, line: string, change: (now: TrackerIssue) => void) => {
    const now = world.get(issue.source_id);
    if (now === undefined) throw new Error(`No Issue ${issue.source_id}.`);
    if (state.lag) state.stale = new Map([[now.source_id, structuredClone(now)]]);
    state.lag = false;
    change(now);
    sent.push(`${tracker} ${now.key} ${line}`);
  };
  const toggle = <T>(list: T[], element: T, same: (a: T) => boolean, add: boolean) => (add ? [...list.filter((each) => !same(each)), element] : list.filter((each) => !same(each)));
  const project = (named: Named) => ({ source_id: named.id, title: named.name, url: "u", updated_at: "2026-12-01T00:00:00Z", item_id: tracker === "github" ? `item-${named.id}` : null, status: null });
  const stored = (field: string, text: string) => (tracker === "linear" && field === "body" ? linearMarkdown(text) : text);
  function apply(now: TrackerIssue, change: FieldChange): void {
    const add = change.kind === "add";
    switch (change.field) {
      case "priority":
      case "due_date":
      case "milestone":
        Object.assign(now, { [change.field]: change.value });
        break;
      case "state":
        // GitHub sets the status Done on a close, and Backlog when the Issue opens again.
        Object.assign(now, inStatus("github", change.value === "closed" ? "Done" : "Backlog"));
        break;
      case "estimate":
        now.estimate = change.value === null ? null : Number(change.value.id);
        break;
      case "labels":
        now.labels = toggle(now.labels, change.value, ({ id }) => id === change.value.id, add);
        break;
      case "blockers":
        now.blockers = toggle(now.blockers, change.value.id, (id) => id === change.value.id, add);
        break;
      case "parent":
        now.parent = change.value?.id ?? null;
        break;
      case "assignees":
        now.assignees = change.kind === "set" ? (change.value === null ? [] : [change.value]) : toggle(now.assignees, change.value, ({ id }) => id === change.value.id, add);
        break;
      case "projects":
        if (change.kind === "set") now.projects = change.value === null ? [] : [project(change.value)];
        else now.projects = toggle(now.projects, project(change.value), ({ source_id }) => source_id === change.value.id, add);
        break;
      case "team":
        // Linear keeps the ID of a moved Issue, and gives it the next key of its new team.
        moves += 1;
        now.source = change.value;
        now.key = `${change.value}-${moves}`;
        break;
    }
  }
  const writer: Writer = {
    async current(ids) {
      const view = state.stale ?? world;
      state.stale = undefined;
      return new Map(
        ids.map((id) => {
          const issue = view.get(id) ?? world.get(id);
          return [id, issue === undefined ? null : { issue: structuredClone(issue), hidden: hidden.get(id) ?? null }];
        }),
      );
    },
    async projects(ids) {
      const view = state.staleProjects ?? projects;
      state.staleProjects = undefined;
      return new Map(
        ids.map((id) => {
          const project = removedProjects.has(id) ? undefined : (view.get(id) ?? projects.get(id));
          return [id, project === undefined ? null : structuredClone(project)];
        }),
      );
    },
    async send(issue, change) {
      mutated(issue, `${change.field} ${change.kind} ${JSON.stringify(change.value)}`, (now) => apply(now, change));
    },
    async setText(change) {
      const text = stored(change.field, change.value);
      const line = `${change.field} set ${JSON.stringify(change.value)}`;
      if (change.kind === "issue") {
        const issue = world.get(change.id);
        if (issue === undefined) throw new Error(`No Issue ${change.id}.`);
        mutated(issue, line, (now) => void (now[change.field] = text));
        return text;
      }
      const project = projects.get(change.id);
      if (project === undefined || removedProjects.has(change.id)) throw new Error(`No Project ${change.id}.`);
      if (state.lag) state.staleProjects = new Map([[project.source_id, structuredClone(project)]]);
      state.lag = false;
      project[change.field] = text;
      sent.push(`${tracker} the Project ${project.title} ${line}`);
      return text;
    },
    async statuses(issue) {
      const set = async ({ name }: Named) => mutated(issue, `status ${name}`, (now) => void Object.assign(now, inStatus(tracker, name)));
      const own = { project: null, option: issue.status, options: ownStatuses[tracker].filter(({ phase }) => phase !== "duplicate"), set };
      if (tracker === "linear") return [{ ...own, name: "the Linear team DATA", closing: { ids: [linearDone.id], first: linearDone } }];
      const items = issue.projects.map(
        (item): StatusPlace => ({
          project: { id: item.source_id, name: item.title },
          name: `the GitHub Project "${item.title}"`,
          option: item.status,
          options: statuses[item.source_id] ?? [],
          closing: { ids: [], first: null },
          set: async (option) =>
            mutated(issue, `status ${item.title} ${option.name}`, (now) => {
              for (const each of now.projects) if (each.source_id === item.source_id) each.status = option;
            }),
        }),
      );
      return [{ ...own, name: `the GitHub repository ${issue.source}`, closing: { ids: [], first: null } }, ...items];
    },
    async made(_source, value) {
      return [...world.values()].filter((issue) => (value.id === null ? made.includes(issue.source_id) && issue.title === value.title : issue.source_id === value.id)).map(({ source_id }) => source_id);
    },
    async create(source, value) {
      const number = 100 + made.length;
      const id = value.id ?? `I_${number}`;
      const key = tracker === "github" ? `#${number}` : `${source}-${number}`;
      world.set(id, trackerIssue(tracker, { source_id: id, key, source, title: value.title, body: value.body, labels: value.labels, assignees: value.assignees, milestone: value.milestone }));
      made.push(id);
      sent.push(`${tracker} create ${value.title}`);
      return id;
    },
    async links({ kind, id }) {
      const live = [...world.values()].filter(({ source_id }) => !hidden.has(source_id));
      const linkOf = (as: TrackerLink["kind"]) => (each: TrackerIssue): TrackerLink => ({ kind: as, id: each.source_id, key: each.key, source: each.source, open: each.state === "open" });
      if (kind === "project") return removedProjects.has(id) ? null : live.filter(({ projects }) => projects.some(({ source_id }) => source_id === id)).map(linkOf("member"));
      const issue = world.get(id);
      if (issue === undefined || hidden.has(id)) return null;
      const parent = issue.parent === null ? undefined : world.get(issue.parent);
      return [
        ...issue.blockers.flatMap((blocker) => live.filter(({ source_id }) => source_id === blocker)).map(linkOf("blocker")),
        ...live.filter(({ blockers }) => blockers.includes(id)).map(linkOf("blocking")),
        ...(parent === undefined ? [] : [linkOf("parent")(parent)]),
        ...live.filter((each) => each.parent === id).map(linkOf("child")),
      ];
    },
    async remove({ kind, id }) {
      // GitHub deletes an Issue for good and leaves its sub-issues with no parent. Linear moves it to the trash with its sub-issues.
      // Both drop its blocked-by links.
      if (kind === "issue") {
        const issue = world.get(id);
        if (issue === undefined) throw new Error(`No Issue ${id}.`);
        for (const each of world.values()) each.blockers = each.blockers.filter((blocker) => blocker !== id);
        issue.blockers = [];
        for (const child of [...world.values()].filter(({ parent }) => parent === id)) {
          if (tracker === "github") child.parent = null;
          else hidden.set(child.source_id, "trashed");
        }
        if (tracker === "github") world.delete(id);
        else hidden.set(id, "trashed");
        sent.push(`${tracker} delete ${issue.key}`);
        return;
      }
      // GitHub drops the items of a Project that it deletes. Linear moves the Project to the trash and archives its Issues.
      removedProjects.add(id);
      for (const each of world.values()) {
        if (!each.projects.some(({ source_id }) => source_id === id)) continue;
        if (tracker === "github") each.projects = each.projects.filter(({ source_id }) => source_id !== id);
        else hidden.set(each.source_id, "archived");
      }
      sent.push(`${tracker} delete the Project ${id}`);
    },
  };
  return { world, projects, statuses, state, hidden, writer };
}

/** An error that stands for a stop of telemetry: no code of telemetry catches it. */
export class Stop extends Error {}

/**
 * The Repo data with the GitHub Issues #14 and #15 of acme/data and the Linear Issues DATA-7 and DATA-8, in made-up Trackers and in a
 * database as a poll wrote them, with the options of each source. #14 is in the Project Billing with the status Todo, has the label bug
 * and the assignee mona. DATA-7 is in the Linear Project Import, in the state Todo, with the priority medium and the estimate M of the
 * T-shirt scale of DATA. Each Project has a summary and a body. A database that the test gives keeps its rows, and gets these.
 */
export function syncWorld(db: Database = openDatabase(":memory:")) {
  const sent: string[] = [];
  const warnings: string[] = [];
  let clock = 1_000;
  const github = modelTracker(
    "github",
    [
      trackerIssue("github", { source_id: "i14", key: "#14", title: "Export", body: "All rows.", labels: [{ id: "l1", name: "bug" }], assignees: [{ id: "u1", name: "mona" }], projects: [{ ...billing, status: { id: "st1", name: "Todo" } }] }),
      trackerIssue("github", { source_id: "i15", key: "#15", title: "Report" }),
    ],
    [{ source_id: "p1", title: "Billing", url: billing.url, updated_at: billing.updated_at, summary: "The bills.", body: "Each bill of each month." }],
    {
      p1: [
        { id: "st1", name: "Todo" },
        { id: "st2", name: "QA" },
        { id: "st3", name: "Done" },
      ],
      p2: [{ id: "rt1", name: "Planned" }],
    },
    sent,
  );
  const linear = modelTracker(
    "linear",
    [
      trackerIssue("linear", { source_id: "lin-7", key: "DATA-7", title: "Import", priority: 3, estimate: 3, projects: [{ source_id: "lp1", title: "Import", url: "u", updated_at: "2026-12-01T00:00:00Z", item_id: null, status: null }] }),
      trackerIssue("linear", { source_id: "lin-8", key: "DATA-8", title: "Parse" }),
    ],
    [{ source_id: "lp1", title: "Import", url: "u", updated_at: "2026-12-01T00:00:00Z", summary: "The imports.", body: "Each import of each day." }],
    {},
    sent,
  );
  db.exec(`
    INSERT OR IGNORE INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO option (tracker, source, kind, parent, source_id, name) VALUES
      ('github', 'acme/data', 'label', NULL, 'l1', 'bug'), ('github', 'acme/data', 'label', NULL, 'l2', 'docs'),
      ('github', 'acme/data', 'person', NULL, 'u1', 'mona'), ('github', 'acme/data', 'person', NULL, 'u2', 'hubot'),
      ('github', 'acme/data', 'project', NULL, 'p1', 'Billing'), ('github', 'acme/data', 'project', NULL, 'p2', 'Roadmap'),
      ('github', 'acme/data', 'status', 'p1', 'st1', 'Todo'), ('github', 'acme/data', 'status', 'p1', 'st2', 'QA'),
      ${planningStatuses.slice(0, -1).map(({ id, name }) => `('github', 'acme/data', 'status', NULL, '${id}', '${name}'), `).join("")}
      ('github', 'acme/data', 'milestone', NULL, 'm1', 'v1'),
      ('linear', 'DATA', 'status', NULL, 'ws1', 'Todo'), ('linear', 'DATA', 'status', NULL, 'ws2', 'In Progress'),
      ('linear', 'DATA', 'person', NULL, 'lu1', 'Mona Lisa'), ('linear', 'DATA', 'label', NULL, 'll1', 'Bug'),
      ('linear', 'DATA', 'project', NULL, 'lp1', 'Import'), ('linear', 'DATA', 'project', NULL, 'lp2', 'Export'), ('linear', 'DATA', 'milestone', 'lp1', 'lm1', 'Beta'),
      ('linear', 'DATA', 'estimate', NULL, '1', 'XS'), ('linear', 'DATA', 'estimate', NULL, '2', 'S'), ('linear', 'DATA', 'estimate', NULL, '3', 'M'),
      ('linear', 'DATA', 'estimate', NULL, '5', 'L'), ('linear', 'DATA', 'estimate', NULL, '8', 'XL');
  `);
  const poll: Poll = { db, github: fakeGitHub(() => undefined).github, warn: (message) => warnings.push(message), now: () => clock };
  for (const [name, model] of [["github", github], ["linear", linear]] as const) {
    db.transaction(() => {
      for (const issue of model.world.values()) recordIssue(poll, name, issue, 1, [1]);
      for (const project of model.projects.values()) writeProject(poll, name, project);
    })();
  }
  const writers: Writers = { github: github.writer, linear: linear.writer };
  const idOf = (key: string) => db.query<{ id: number }, [string]>("SELECT id FROM issue WHERE key = ?").get(key)?.id ?? 0;
  const projectIdOf = (sourceId: string) => db.query<{ id: number }, [string]>("SELECT id FROM project WHERE source_id = ?").get(sourceId)?.id ?? 0;
  const allWrites = () => readWrites(db, { ids: db.query<{ id: number }, []>("SELECT id FROM write ORDER BY id").all().map(({ id }) => id) });
  return {
    db,
    poll,
    sent,
    warnings,
    github,
    linear,
    writers,
    idOf,
    projectIdOf,
    /** One run of the sends, with `writers` as the test leaves them. */
    send: () => sendWrites(poll, writers, [{ name: "data", github: ["acme/data"], linear: ["DATA"] }]),
    /** The outcome and the reason of each write, oldest first. */
    outcomes: () => allWrites().map(({ field, outcome, reason }) => ({ field, outcome, reason })),
    /** The source ID, the outcome, and the reason of each write, oldest first. */
    writes: () => allWrites().map(({ source_id, outcome, reason }) => ({ source_id, outcome, reason })),
    /** A poll that reads the Issue as its Tracker has it now. */
    read: (tracker: TrackerName, id: string) => {
      const issue = { github, linear }[tracker].world.get(id);
      if (issue === undefined) throw new Error(`The world has no Issue ${id}.`);
      db.transaction(() => recordIssue(poll, tracker, issue, 1, [1]))();
    },
    tick: (ms = 1) => void (clock += ms),
  };
}
