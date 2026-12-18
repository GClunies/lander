import type { Database } from "bun:sqlite";
import type { TrackerName } from "../../../src/core/config/user-file.ts";
import { openDatabase } from "../../../src/core/database.ts";
import type { Named } from "../../../src/core/sync/values.ts";
import { readWrites } from "../../../src/core/sync/write.ts";
import type { Poll } from "../../../src/telemetry/pull-request.ts";
import { recordIssue } from "../../../src/telemetry/tracker/issues.ts";
import { type FieldChange, sendWrites, type StatusPlace, type Writer, type Writers } from "../../../src/telemetry/tracker/send.ts";
import type { TrackerIssue } from "../../../src/telemetry/tracker/tracker.ts";
import { fakeGitHub } from "../fake-github.ts";

// A made-up GitHub and Linear that keep each Issue in memory, behind the `Writer` of each Tracker, and a database with the Repo data
// that holds these Issues as a poll wrote them.

/** An Issue of the Tracker with no value but the ones given. */
export function trackerIssue(tracker: TrackerName, issue: Pick<TrackerIssue, "source_id" | "key"> & Partial<TrackerIssue>): TrackerIssue {
  return {
    source: tracker === "github" ? "acme/data" : "DATA",
    title: "",
    body: "",
    url: `https://example.com/${issue.key}`,
    state: "open",
    updated_at: "2026-12-01T00:00:00Z",
    labels: [],
    projects: [],
    blockers: [],
    assignees: [],
    milestone: null,
    workflow_state: null,
    priority: tracker === "linear" ? 0 : null,
    due_date: null,
    pullRequests: [],
    ...issue,
  };
}

const billing = { source_id: "p1", title: "Billing", url: "https://github.com/orgs/acme/projects/1", updated_at: "2026-12-01T00:00:00Z", item_id: "item-14-p1" };
const linearDone = { id: "ws9", name: "Done" };

/**
 * A made-up Tracker with these Issues. `statuses` holds the statuses of each GitHub Project by its ID, or of the Linear team under
 * "team". `sent` gets one line for each mutation. With `lag`, the read right after the next mutation still gives the Issue before it.
 */
function modelTracker(tracker: TrackerName, issues: TrackerIssue[], statuses: Record<string, Named[]>, sent: string[]) {
  const world = new Map(issues.map((issue) => [issue.source_id, issue]));
  const state = { lag: false, stale: undefined as Map<string, TrackerIssue> | undefined };
  const made: string[] = [];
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
  function apply(now: TrackerIssue, change: FieldChange): void {
    const add = change.kind === "add";
    switch (change.field) {
      case "title":
      case "body":
      case "priority":
      case "due_date":
      case "milestone":
        Object.assign(now, { [change.field]: change.value });
        break;
      case "state":
        now.state = change.value;
        break;
      case "labels":
        now.labels = toggle(now.labels, change.value, ({ id }) => id === change.value.id, add);
        break;
      case "blockers":
        now.blockers = toggle(now.blockers, change.value.id, (id) => id === change.value.id, add);
        break;
      case "assignees":
        now.assignees = change.kind === "set" ? (change.value === null ? [] : [change.value]) : toggle(now.assignees, change.value, ({ id }) => id === change.value.id, add);
        break;
      case "projects":
        if (change.kind === "set") now.projects = change.value === null ? [] : [project(change.value)];
        else now.projects = toggle(now.projects, project(change.value), ({ source_id }) => source_id === change.value.id, add);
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
          return [id, issue === undefined ? null : { issue: structuredClone(issue), hidden: null }];
        }),
      );
    },
    async send(issue, change) {
      mutated(issue, `${change.field} ${change.kind} ${JSON.stringify(change.value)}`, (now) => apply(now, change));
    },
    async statuses(issue) {
      const now = world.get(issue.source_id);
      if (now === undefined) return [];
      if (tracker === "linear") {
        const set = async (option: Named) =>
          mutated(now, `status ${option.name}`, (each) => {
            each.workflow_state = option;
            each.state = option.id === linearDone.id ? "closed" : "open";
          });
        return [{ project: null, name: "the Linear team DATA", option: now.workflow_state, options: statuses.team ?? [], closing: { ids: [linearDone.id], first: linearDone }, set }];
      }
      return now.projects.map(
        (item): StatusPlace => ({
          project: { id: item.source_id, name: item.title },
          name: `the GitHub Project "${item.title}"`,
          option: item.status,
          options: statuses[item.source_id] ?? [],
          closing: { ids: [], first: null },
          set: async (option) => mutated(now, `status ${item.title} ${option.name}`, () => void (item.status = option)),
        }),
      );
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
  };
  return { world, statuses, state, writer };
}

/** An error that stands for a stop of telemetry: no code of telemetry catches it. */
export class Stop extends Error {}

/**
 * The Repo data with the GitHub Issues #14 and #15 of acme/data and the Linear Issues DATA-7 and DATA-8, in made-up Trackers and in a
 * database as a poll wrote them, with the options of each source. #14 is in the Project Billing with the status Todo, has the label bug
 * and the assignee mona. DATA-7 is in the Linear Project Import, in the state Todo, with the priority medium. A database that the test
 * gives keeps its rows, and gets these.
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
      trackerIssue("linear", { source_id: "lin-7", key: "DATA-7", title: "Import", workflow_state: { id: "ws1", name: "Todo" }, priority: 3, projects: [{ source_id: "lp1", title: "Import", url: "u", updated_at: "2026-12-01T00:00:00Z", item_id: null, status: null }] }),
      trackerIssue("linear", { source_id: "lin-8", key: "DATA-8", title: "Parse" }),
    ],
    {
      team: [
        { id: "ws1", name: "Todo" },
        { id: "ws2", name: "In Progress" },
        linearDone,
      ],
    },
    sent,
  );
  db.exec(`
    INSERT OR IGNORE INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO option (tracker, source, kind, parent, source_id, name) VALUES
      ('github', 'acme/data', 'label', NULL, 'l1', 'bug'), ('github', 'acme/data', 'label', NULL, 'l2', 'docs'),
      ('github', 'acme/data', 'person', NULL, 'u1', 'mona'), ('github', 'acme/data', 'person', NULL, 'u2', 'hubot'),
      ('github', 'acme/data', 'project', NULL, 'p1', 'Billing'), ('github', 'acme/data', 'project', NULL, 'p2', 'Roadmap'),
      ('github', 'acme/data', 'status', 'p1', 'st1', 'Todo'), ('github', 'acme/data', 'status', 'p1', 'st2', 'QA'),
      ('github', 'acme/data', 'milestone', NULL, 'm1', 'v1'),
      ('linear', 'DATA', 'status', NULL, 'ws1', 'Todo'), ('linear', 'DATA', 'status', NULL, 'ws2', 'In Progress'),
      ('linear', 'DATA', 'person', NULL, 'lu1', 'Mona Lisa'), ('linear', 'DATA', 'label', NULL, 'll1', 'Bug'),
      ('linear', 'DATA', 'project', NULL, 'lp1', 'Import'), ('linear', 'DATA', 'project', NULL, 'lp2', 'Export'), ('linear', 'DATA', 'milestone', 'lp1', 'lm1', 'Beta');
  `);
  const poll: Poll = { db, github: fakeGitHub(() => undefined).github, warn: (message) => warnings.push(message), now: () => clock };
  for (const [name, model] of [["github", github], ["linear", linear]] as const) {
    db.transaction(() => {
      for (const issue of model.world.values()) recordIssue(poll, name, issue, 1, [1]);
    })();
  }
  const writers: Writers = { github: github.writer, linear: linear.writer };
  const idOf = (key: string) => db.query<{ id: number }, [string]>("SELECT id FROM issue WHERE key = ?").get(key)?.id ?? 0;
  return {
    db,
    poll,
    sent,
    warnings,
    github,
    linear,
    writers,
    idOf,
    /** One run of the sends, with `writers` as the test leaves them. */
    send: () => sendWrites(poll, writers, [1]),
    /** The outcome and the reason of each write, oldest first. */
    outcomes: () => readWrites(db, { ids: db.query<{ id: number }, []>("SELECT id FROM write ORDER BY id").all().map(({ id }) => id) }).map(({ field, outcome, reason }) => ({ field, outcome, reason })),
    tick: (ms = 1) => void (clock += ms),
  };
}
