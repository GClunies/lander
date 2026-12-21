import type { Database } from "bun:sqlite";
import { repoNames } from "../../core/agent.ts";
import type { Config } from "../../core/config/load.ts";
import type { TrackerName } from "../../core/config/user-file.ts";
import { type Change, type CreateWrite, type IssueLinks, type NewIssue, priorities, type ProjectLinks, readWrites, trackerWords, type Write, writeText } from "../../core/sync/write.ts";
import { type Named, readIssueValues, type StoredIssue } from "../../core/sync/values.ts";
import { GitHubError, RateLimited, Refused } from "../github.ts";
import type { Poll } from "../pull-request.ts";
import { recordIssue } from "./issues.ts";
import { LinearRefused, LinearRequestError } from "./linear.ts";
import type { Tracker, TrackerIssue } from "./tracker.ts";

/** A write that changes one field of an Issue. */
type EditWrite = Exclude<Write, { kind: "create" | "delete" }>;
/** The delete of an Issue or of a Project. */
type DeleteWrite = Extract<Write, { kind: "delete" }>;
type StatusWrite = Extract<EditWrite, { field: "status" }>;
type FieldWrite = Exclude<EditWrite, { field: "status" }>;

/** A change of one field of an Issue other than its status, which a Tracker sends with one mutation. */
export type FieldChange = Exclude<Change, { field: "status" }>;

/** A place of the status of an Issue: the item of a GitHub Issue in one open Project, or a Linear Issue in its team. */
export type StatusPlace = {
  /** The GitHub Project of the item, or null for a Linear Issue. */
  project: Named | null;
  /** The place in a reason, for example `the GitHub Project "Lander"` or `the Linear team DATA`. */
  name: string;
  /** The status of the place now, or null when it has none. */
  option: Named | null;
  /** The statuses that the place has, in the order of the Tracker. */
  options: Named[];
  /** The IDs of the statuses that close the Issue, and the first done state, which the close of a landed Issue sets. None for a GitHub Project. */
  closing: { ids: string[]; first: Named | null };
  set(option: Named): Promise<void>;
};

/** An Issue or a Project that a delete removes, by its ID in the Tracker. */
type TrackerTarget = { kind: "issue" | "project"; id: string };

/** A kind of link that a delete breaks: a blocker of the Issue, an Issue that it blocks, its parent, its sub-issue, or an Issue of the Project. */
type LinkKind = "blocker" | "blocking" | "parent" | "child" | "member";

/**
 * One link of an Issue or a Project as the Tracker gives it now: its kind, and the linked Issue with its ID in the Tracker, its key, its
 * GitHub repository or Linear team, and whether it is open.
 */
export type TrackerLink = { kind: LinkKind; id: string; key: string; source: string; open: boolean };

/**
 * The reads and the mutations of one Tracker that a write needs. A refusal of the Tracker throws Refused of GitHub, LinearRefused, or
 * WriteRefused, and each other GitHubError, LinearRequestError, or RateLimited is a failure that can pass.
 */
export type Writer = {
  /** The read by ID of the Tracker, as a poll reads it. */
  current: Tracker["current"];
  /** Sends the change to the Issue as the Tracker gives it now. */
  send(issue: TrackerIssue, change: FieldChange): Promise<void>;
  /** The places of the status of the Issue. */
  statuses(issue: TrackerIssue): Promise<StatusPlace[]>;
  /**
   * The IDs of the Issues of the source that an earlier send of the create may have made, the likeliest first: the Issue with the ID of
   * the create, or, for a create with no ID that went out at `sentAt`, each newer Issue of the signed-in user with its exact title and
   * body, the closest after `sentAt` first.
   */
  made(source: string, value: NewIssue, sentAt: number | null): Promise<string[]>;
  /** Creates the Issue in the source, and gives its ID in the Tracker. */
  create(source: string, value: NewIssue): Promise<string>;
  /** Each link of the Issue or the Project now, each connection to its last page, or null when the target is gone: deleted, or in the trash. */
  links(target: TrackerTarget): Promise<TrackerLink[] | null>;
  /** Deletes the Issue or the Project with the delete of the Tracker. */
  remove(target: TrackerTarget): Promise<void>;
};

/** The reads and the mutations of each Tracker. Each test replaces them with a fake. */
export type Writers = Record<TrackerName, Writer>;

/** The Tracker has no way to take the write, for example a status that no place of the Issue has. */
export class WriteRefused extends Error {}

/** What a run does with a write, from the Issue as the Tracker gives it now: settle it, or send it. */
type Verdict = { outcome: "done" } | { outcome: "skipped" | "failed"; reason: string } | { send: () => Promise<void> };
type Settled = Exclude<Verdict, { send: unknown }>;

const done: Settled = { outcome: "done" };
const fieldWords = { title: "title", body: "body", state: "state", milestone: "milestone", projects: "Project", assignees: "assignee", parent: "parent", priority: "priority", due_date: "due date" } as const;

/** A value of the Tracker in a reason. */
function shown(value: Named | string | number | null, field?: FieldWrite["field"]): string {
  if (value === null) return "none";
  if (typeof value === "number") return field === "priority" ? (priorities[value] ?? String(value)) : String(value);
  return `"${typeof value === "string" ? value : value.name}"`;
}

/** A value of a field as a key to compare. A value of the Tracker with an ID compares by its ID. */
function keyOf(value: { id: string } | string | number | null): string | number | null {
  return value === null || typeof value !== "object" ? value : value.id;
}

/** The value of a field of an Issue as the Tracker gives it now. */
function trackerValue(issue: TrackerIssue, field: Exclude<FieldWrite["field"], "labels" | "blockers">): Named | string | number | null {
  switch (field) {
    case "projects": {
      const [first] = issue.projects;
      return first === undefined ? null : { id: first.source_id, name: first.title };
    }
    case "assignees":
      return issue.assignees[0] ?? null;
    default:
      return issue[field];
  }
}

/** The IDs of the elements of a list field of an Issue as the Tracker gives it now. */
function trackerIds(issue: TrackerIssue, field: "labels" | "projects" | "blockers" | "assignees"): string[] {
  switch (field) {
    case "projects":
      return issue.projects.map(({ source_id }) => source_id);
    case "blockers":
      return issue.blockers;
    default:
      return issue[field].map(({ id }) => id);
  }
}

/**
 * The last earlier write of the field to the place, when Lander sent its mutation and the Tracker showed it after this write was made:
 * the value that it gave is a base of this write too. A write that was done with no send proves no value of Lander, because a person
 * may have set that value.
 */
function sentBefore<W extends Write>(earlier: readonly W[], write: Write, place: (each: W) => boolean): W | undefined {
  const last = earlier.findLast(place);
  return last?.outcome === "done" && last.sent_at !== null && last.settled_at >= write.made_at ? last : undefined;
}

/**
 * The verdict of a write of a field other than the status. A set is done when the Tracker has the new value, and skipped when the
 * Tracker has a value that is not a base. An add or a remove is done when the Tracker has or lacks the element, and else it goes out.
 */
function fieldVerdict(writer: Writer, issue: TrackerIssue, key: string, write: FieldWrite, earlier: readonly Write[]): Verdict {
  const send = { send: () => writer.send(issue, write) };
  if (write.kind !== "set") {
    const has = trackerIds(issue, write.field).includes(write.value.id);
    return has === (write.kind === "add") ? done : send;
  }
  const now = trackerValue(issue, write.field);
  if (keyOf(now) === keyOf(write.value)) return done;
  const stored = Array.isArray(write.base) ? (write.base[0] ?? null) : write.base;
  const before = sentBefore(earlier.filter((each): each is FieldWrite => each.field === write.field), write, () => true);
  if ([keyOf(stored), ...(before?.kind === "set" ? [keyOf(before.value)] : [])].includes(keyOf(now))) return send;
  // The body can be long, and the Tracker gives the parent by its ID, so the reason shows neither.
  const to = write.field === "body" || write.field === "parent" ? "" : ` to ${shown(now, write.field)}`;
  return { outcome: "skipped", reason: `The ${fieldWords[write.field]} of ${key} changed in ${trackerWords[write.tracker]}${to} after Lander read it, so Lander kept it.` };
}

/** Whether the place has the status of the name now. The name null stands for each status that closes the Issue. */
function has(place: StatusPlace, name: string | null): boolean {
  return name === null ? place.closing.ids.includes(place.option?.id ?? "") : place.option?.name === name;
}

/**
 * The verdict of a status write. A status with a Project goes to the item in that Project, and a status with no Project goes to each
 * place that has an option with the name, as the status of a rung, or to the first done state for the name null, as the close of a
 * landed Linear Issue. When a place whose status is not a base would get the status, the write is skipped and goes to no place, so
 * one write has one outcome. Else each place that needs the status gets it, and the write is done when no place needs it.
 */
function statusVerdict(places: StatusPlace[], key: string, write: StatusWrite, earlier: readonly Write[]): Verdict {
  const { project, name } = write.value;
  const where = project === null ? places : places.filter((place) => place.project?.id === project.id);
  if (where.length === 0) return { outcome: "skipped", reason: project === null ? `${key} is in no open Project, so it has no status.` : `${key} is no longer in the open Project "${project.name}".` };
  const optionOf = (place: StatusPlace) => (name === null ? (place.closing.first ?? undefined) : place.options.find((each) => each.name === name));
  if (!where.some((place) => has(place, name) || optionOf(place) !== undefined)) {
    return { outcome: "failed", reason: `There is no ${name === null ? "done state" : `status "${name}"`} in ${where.map((place) => place.name).join(", ")}.` };
  }
  const targets = where.flatMap((place) => {
    const option = optionOf(place);
    return option === undefined || has(place, name) ? [] : [{ place, option }];
  });
  const statusWrites = earlier.filter((each): each is StatusWrite => each.field === "status");
  const kept = targets.filter(({ place }) => {
    const stored = write.base.find((each) => (each.project?.id ?? null) === (place.project?.id ?? null))?.option ?? null;
    const before = sentBefore(statusWrites, write, (each) => each.value.project === null || each.value.project.id === place.project?.id);
    return (place.option?.id ?? null) !== (stored?.id ?? null) && (before === undefined || !has(place, before.value.name));
  });
  if (kept.length > 0) {
    const changes = kept.map(({ place }) => `The status of ${key} in ${place.name} changed to ${shown(place.option)} after Lander read it, so Lander kept it.`);
    return { outcome: "skipped", reason: changes.join(" ") };
  }
  if (targets.length === 0) return done;
  return {
    send: async () => {
      for (const { place, option } of targets) await place.set(option);
    },
  };
}

/**
 * Reads the Issue of the edit by ID, and gives the Issue as the Tracker gives it now with the verdict of the edit. An Issue that was
 * deleted, moved, trashed, or archived fails the edit, with no Issue.
 */
async function look(writer: Writer, stored: StoredIssue, write: EditWrite, earlier: readonly Write[]): Promise<{ issue: TrackerIssue | null; verdict: Verdict }> {
  const answer = (await writer.current([stored.source_id])).get(stored.source_id) ?? null;
  const where = trackerWords[stored.tracker];
  const fails = (reason: string) => ({ issue: null, verdict: { outcome: "failed", reason } as const });
  if (answer === null) return fails(`${stored.key} was deleted in ${where}.`);
  if (answer.issue.source_id !== stored.source_id) return fails(`${stored.key} moved to ${answer.issue.source} as ${answer.issue.key}.`);
  if (answer.hidden !== null) return fails(`${stored.key} was ${answer.hidden} in ${where}.`);
  const { issue } = answer;
  const verdict = write.field === "status" ? statusVerdict(await writer.statuses(issue), stored.key, write, earlier) : fieldVerdict(writer, issue, stored.key, write, earlier);
  return { issue, verdict };
}

/** The context of one run of the sends: the IDs of the rows of the Repos of the config, and their sources in each Tracker, in lower case. */
type Run = { poll: Poll; writers: Writers; repoIds: readonly number[]; sources: Record<TrackerName, ReadonlySet<string>> };

/**
 * Settles a write with its outcome, and writes the Issue as the read of the run gives it through the one writer of the rows, in one
 * transaction, so a base of a later write is the value that the Tracker has. A create links to the row of its Issue.
 */
function settle({ poll, repoIds }: Run, write: Write, outcome: Settled, issue: TrackerIssue | null): void {
  poll.db
    .transaction(() => {
      // A delete settles with no Issue, and the delete of a Project has no Repo to write an Issue to.
      const issueId = issue === null || write.kind === "delete" ? write.issue_id : recordIssue(poll, write.tracker, issue, write.repo_id, repoIds);
      poll.db.run("UPDATE write SET issue_id = ?, settled_at = ?, outcome = ?, reason = ? WHERE id = ? AND outcome IS NULL", [
        issueId,
        poll.now(),
        outcome.outcome,
        "reason" in outcome ? outcome.reason : null,
        write.id,
      ]);
    })
    .immediate();
  if (outcome.outcome === "failed") poll.warn(`The write ${write.id} failed: ${outcome.reason}`);
}

/**
 * Records that the write goes out, in its own transaction before the call, so a later write of its field knows that Lander sent it, and
 * a GitHub create that runs again after a stop looks for its Issue.
 */
function markSent({ db, now }: Poll, write: Write): void {
  db.transaction(() => db.run("UPDATE write SET sent_at = ? WHERE id = ? AND sent_at IS NULL", [now(), write.id])).immediate();
}

/**
 * Sends one edit: reads the Issue, settles the write when the Tracker has the new value or a value that is not a base, and else sends the
 * mutation and reads the Issue again. Gives true when the write stays pending, because the read after the mutation does not show the
 * new value yet.
 */
async function sendEdit(run: Run, write: EditWrite): Promise<boolean> {
  const writer = run.writers[write.tracker];
  const stored = readIssueValues(run.poll.db, write.issue_id);
  const earlier = readWrites(run.poll.db, { issue: stored.id }).filter((each) => each.id < write.id && each.field === write.field);
  let { issue, verdict } = await look(writer, stored, write, earlier);
  if ("send" in verdict) {
    markSent(run.poll, write);
    await verdict.send();
    ({ issue, verdict } = await look(writer, stored, write, earlier));
    if ("send" in verdict) return true;
  }
  settle(run, write, verdict, issue);
  return false;
}

/**
 * Sends one create: links the Issue that an earlier send made, if a read finds one that no other create links, and else creates the
 * Issue. The create commits its send time before the call, so the next run looks for the Issue, and a GitHub create commits the ID that
 * GitHub gives as soon as the call ends, so each later run reads the Issue by it. The create is done when a read by ID gives the Issue.
 * Gives true when it stays pending.
 */
async function sendCreate(run: Run, write: CreateWrite): Promise<boolean> {
  const { db } = run.poll;
  const writer = run.writers[write.tracker];
  const linked = db.query<{ id: number }, [number, TrackerName, string]>(
    "SELECT write.id FROM write JOIN issue ON issue.id = write.issue_id WHERE write.kind = 'create' AND write.id <> ? AND issue.tracker = ? AND issue.source_id = ?",
  );
  let id = (await writer.made(write.source, write.value, write.sent_at)).find((each) => linked.get(write.id, write.tracker, each) === null);
  if (id === undefined) {
    markSent(run.poll, write);
    const made = await writer.create(write.source, write.value);
    if (write.value.id === null) db.transaction(() => db.run("UPDATE write SET value = json_set(value, '$.id', ?) WHERE id = ?", [made, write.id])).immediate();
    id = made;
  }
  const answer = (await writer.current([id])).get(id) ?? null;
  if (answer === null) return true;
  settle(run, write, done, answer.issue);
  return false;
}

/** What a write goes to in a reason, for example `#12`, `the Project "Billing"`, or `a new Issue in acme/data`. */
function targetText(db: Database, write: Write): string {
  if (write.kind === "create") return `a new Issue in ${write.source}`;
  return write.field === "project" ? `the Project "${write.project.title}"` : readIssueValues(db, write.issue_id).key;
}

/** Each link that the user agreed to drop: the base of the delete. */
function agreed(base: IssueLinks | ProjectLinks): { kind: LinkKind; id: string }[] {
  if ("members" in base) return base.members.map(({ id }) => ({ kind: "member", id }));
  return [
    ...base.blockers.map(({ id }) => ({ kind: "blocker" as const, id })),
    ...base.blocking.map(({ id }) => ({ kind: "blocking" as const, id })),
    ...(base.parent === null ? [] : [{ kind: "parent" as const, id: base.parent.id }]),
    ...base.children.map(({ id }) => ({ kind: "child" as const, id })),
  ];
}

/** A link in a reason, from the key of the linked Issue and the name of the target. */
const linkWords: Record<LinkKind, (linked: string, target: string) => string> = {
  blocker: (linked, target) => `${linked} blocks ${target}`,
  blocking: (linked, target) => `${target} blocks ${linked}`,
  parent: (linked, target) => `${target} is a sub-issue of ${linked}`,
  child: (linked, target) => `${linked} is a sub-issue of ${target}`,
  member: (linked, target) => `${linked} is in ${target}`,
};

/**
 * Each link of the Tracker that the user did not agree to drop, as text. A link counts when its Issue is in a source of the config, as the
 * prompt counts the links from the rows: a blocked-by link only to an open Issue, the parent and each sub-issue in any state, and a member
 * when it is open or has a `work` row. A link needs no row, so a link to an Issue that no poll has read yet counts. A link of the base that
 * is gone is no change, because the delete then drops less than the user agreed to.
 */
function newLinks({ poll, sources }: Run, write: DeleteWrite, name: string, links: TrackerLink[]): string[] {
  const worked = poll.db.query<{ id: number }, [TrackerName, string]>("SELECT work.id FROM work JOIN issue ON issue.id = work.issue_id WHERE issue.tracker = ? AND issue.source_id = ?");
  const counts = ({ kind, id, source, open }: TrackerLink) => {
    if (!sources[write.tracker].has(source.toLowerCase())) return false;
    if (kind === "blocker" || kind === "blocking") return open;
    return kind !== "member" || open || worked.get(write.tracker, id) !== null;
  };
  const base = agreed(write.base);
  return links.filter((link) => counts(link) && !base.some(({ kind, id }) => kind === link.kind && id === link.id)).map(({ kind, key }) => linkWords[kind](key, name));
}

/**
 * The reasons that a delete cannot go out for its re-wire writes: a re-wire write that was skipped or failed, or that Lander has no row of.
 * A pending re-wire write is no reason: the delete waits for it.
 */
function unwired(db: Database, write: DeleteWrite, rewires: readonly Write[], name: string): string[] {
  return write.value.rewire.flatMap((id) => {
    const rewire = rewires.find((each) => each.id === id);
    if (rewire === undefined) return [`Lander kept ${name}, because Lander has no write ${id}, which the delete names as a re-wire write.`];
    if (rewire.outcome !== "skipped" && rewire.outcome !== "failed") return [];
    return [`Lander kept ${name}, because its re-wire write ${id} (${targetText(db, rewire)} ${writeText(rewire)}) ${rewire.outcome === "failed" ? "failed" : "was skipped"}: ${rewire.reason}`];
  });
}

/**
 * Sends one delete. It waits while one of its re-wire writes or an older write of its Tracker is pending, so its re-wire writes and each
 * other older write settle first, and it is skipped when one of its re-wire writes was skipped or failed, or has no row. It is done when the
 * read of the links gives no target, and skipped when the Tracker has a link that the user did not agree to drop. Else it commits
 * `sent_at`, sends the delete of the Tracker, and reads the links again, and it is done only when that read gives no target, also when the
 * delete threw, for example because a person deleted the target first. Gives true when it stays pending.
 */
async function sendDelete(run: Run, write: DeleteWrite): Promise<boolean> {
  const { db } = run.poll;
  const rewires = readWrites(db, { ids: write.value.rewire });
  if (rewires.some(({ outcome }) => outcome === null) || readWrites(db, "pending").some((each) => each.tracker === write.tracker && each.id < write.id)) return true;
  const name = targetText(db, write);
  const reasons = unwired(db, write, rewires, name);
  if (reasons.length > 0) {
    settle(run, write, { outcome: "skipped", reason: reasons.join(" ") }, null);
    return false;
  }
  const writer = run.writers[write.tracker];
  const target: TrackerTarget = write.field === "project" ? { kind: "project", id: write.project.source_id } : { kind: "issue", id: readIssueValues(db, write.issue_id).source_id };
  const links = await writer.links(target);
  if (links !== null) {
    const added = newLinks(run, write, name, links);
    if (added.length > 0) {
      settle(run, write, { outcome: "skipped", reason: `${added.join(", ")} now in ${trackerWords[write.tracker]}, after Lander showed its links, so Lander kept ${name}.` }, null);
      return false;
    }
    markSent(run.poll, write);
    const failure = await writer.remove(target).then(() => null, (error: unknown) => ({ error }));
    if ((await writer.links(target)) !== null) {
      if (failure !== null) throw failure.error;
      return true;
    }
  }
  settle(run, write, done, null);
  return false;
}

/** The writes of one lane go out one at a time and in order: the writes of one field of one Issue, the creates of one source, or the deletes of one target. */
function laneOf(write: Write): string {
  if (write.kind === "create") return `create:${write.tracker}:${write.source.toLowerCase()}`;
  return write.field === "project" ? `project:${write.project.id}` : `${write.issue_id}:${write.field}`;
}

/** The reason of a refusal of the Tracker, or the problem of a failure that can pass. Each other error is a fault of Lander, and it throws. */
function refusalOf(error: unknown): { refused: string } | { passing: string } {
  if (error instanceof WriteRefused) return { refused: error.message };
  if (error instanceof Refused) return { refused: `GitHub refused the write: ${error.problem}` };
  if (error instanceof LinearRefused) return { refused: `Linear refused the write: ${error.problem}` };
  if (error instanceof GitHubError || error instanceof LinearRequestError) return { passing: error.problem };
  throw error;
}

/**
 * Sends each pending write, oldest first, and settles each one with its outcome. The writes of one field of one Issue, and the creates
 * of one source, go out one at a time and in order, so a write waits while an earlier write of its field is pending, and a delete waits
 * while an earlier write of its Tracker is pending. A refusal of the Tracker settles the write failed with the reason and one warning,
 * and a failure that can pass, for example of the network, keeps the write pending with a warning that the coalescer of the poll writes
 * one time. RateLimited of GitHub keeps each GitHub write of the run pending, with the warning of the poll. `repos` are the Repos of the
 * config: a settled write writes its Issue among their rows, and their sources decide which links of the target of a delete count.
 */
export async function sendWrites(poll: Poll, writers: Writers, repos: readonly Pick<Config["repos"][number], "name" | "github" | "linear">[]): Promise<void> {
  const repoIds = poll.db
    .query<{ id: number }, [string]>("SELECT id FROM repo WHERE name IN (SELECT value FROM json_each(?)) ORDER BY id")
    .all(repoNames(repos))
    .map(({ id }) => id);
  const sourcesOf = (tracker: TrackerName) => new Set(repos.flatMap((repo) => repo[tracker].map((source) => source.toLowerCase())));
  const run: Run = { poll, writers, repoIds, sources: { github: sourcesOf("github"), linear: sourcesOf("linear") } };
  const waiting = new Set<string>();
  for (const write of readWrites(poll.db, "pending")) {
    const lane = laneOf(write);
    if (waiting.has(lane) || waiting.has(write.tracker)) continue;
    try {
      const pending = write.kind === "create" ? await sendCreate(run, write) : write.kind === "delete" ? await sendDelete(run, write) : await sendEdit(run, write);
      if (pending) waiting.add(lane);
    } catch (error) {
      if (error instanceof RateLimited) {
        waiting.add(write.tracker);
        poll.warn(error.message);
        continue;
      }
      const failure = refusalOf(error);
      if ("refused" in failure) settle(run, write, { outcome: "failed", reason: failure.refused }, null);
      else {
        waiting.add(lane);
        poll.warn(`Lander could not send the write ${write.id} to ${targetText(poll.db, write)}, so it tries again. ${failure.passing}`);
      }
    }
  }
}
