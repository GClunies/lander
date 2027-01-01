import type { Named } from "../../core/sync/values.ts";
import { priorities, type StatusChange, trackerWords } from "../../core/sync/change.ts";
import type { Write } from "../../core/sync/write.ts";
import type { StatusPlace, Writer } from "./send.ts";
import type { TrackerIssue } from "./tracker.ts";

// The rules that decide, from the target of an edit as the Tracker gives it now, what a run does with the edit: settle it, or send it.

/** A write that changes one field of an Issue, or one text of a Project. */
export type EditWrite = Exclude<Write, { kind: "create" | "delete" }>;
type ProjectEdit = Extract<EditWrite, { issue_id: null }>;
type IssueEdit = Exclude<EditWrite, ProjectEdit>;
export type StatusWrite = Extract<IssueEdit, { field: "status" }>;
/** A write of a text: the title or the body of an Issue, or the summary or the body of a Project. */
export type TextWrite = Extract<IssueEdit, { field: "title" | "body" }> | ProjectEdit;
/** A write of a field of an Issue other than its status and its texts. */
export type FieldWrite = Exclude<IssueEdit, { field: "status" | "title" | "body" }>;

/** What a run does with a write, from its target as the Tracker gives it now: settle it, or send it. */
export type Verdict = { outcome: "done" } | { outcome: "skipped" | "failed"; reason: string } | { send: () => Promise<void> };
export type Settled = Exclude<Verdict, { send: unknown }>;

export const done: Settled = { outcome: "done" };
const fieldWords = { state: "state", milestone: "milestone", projects: "Project", assignees: "assignee", parent: "parent", priority: "priority", estimate: "estimate", due_date: "due date", team: "team" } as const;

/** A value of the Tracker in a reason. */
function shown(value: Named | string | number | null, field?: FieldWrite["field"]): string {
  if (value === null) return "none";
  if (typeof value === "number") return field === "priority" ? (priorities[value] ?? String(value)) : String(value);
  return `"${typeof value === "string" ? value : value.name}"`;
}

/**
 * A value of a field as a key to compare. A value of the Tracker with an ID compares by its ID, and a number by its text, because a write
 * of an estimate holds the number that the Tracker gives as its ID.
 */
function keyOf(value: { id: string } | string | number | null): string | null {
  return value === null ? null : typeof value === "object" ? value.id : String(value);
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
    case "team":
      return issue.source;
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

/** A write of a field or a text that holds its value. */
type ValueWrite = FieldWrite | TextWrite;

/**
 * The outcome of a set from the value of the Tracker now, or null when the set goes out: done when the Tracker has the new value, null when
 * it has the base or the value of the earlier write of the field that `sentBefore` gives, and else skipped with the reason. `earlier` holds
 * the earlier writes of the field to the target.
 */
export function setOutcome(now: Named | string | number | null, write: Extract<ValueWrite, { kind: "set" }>, earlier: readonly ValueWrite[], reason: string): Settled | null {
  if (keyOf(now) === keyOf(write.value)) return done;
  const stored = Array.isArray(write.base) ? (write.base[0] ?? null) : write.base;
  const before = sentBefore(earlier, write, () => true);
  if ([keyOf(stored), ...(before?.kind === "set" ? [keyOf(before.value)] : [])].includes(keyOf(now))) return null;
  return { outcome: "skipped", reason };
}

/**
 * The verdict of a write of a field other than the status and the texts. A set is done when the Tracker has the new value, and skipped when
 * the Tracker has a value that is not a base. An add or a remove is done when the Tracker has or lacks the element, and else it goes out.
 */
export function fieldVerdict(writer: Writer, issue: TrackerIssue, key: string, write: FieldWrite, earlier: readonly Write[]): Verdict {
  const send = { send: () => writer.send(issue, write) };
  if (write.kind !== "set") {
    const has = trackerIds(issue, write.field).includes(write.value.id);
    return has === (write.kind === "add") ? done : send;
  }
  const now = trackerValue(issue, write.field);
  // The Tracker gives the parent by its ID, so the reason does not show it.
  const to = write.field === "parent" ? "" : ` to ${shown(now, write.field)}`;
  const reason = `The ${fieldWords[write.field]} of ${key} changed in ${trackerWords[write.tracker]}${to} after Lander read it, so Lander kept it.`;
  return setOutcome(now, write, earlier.filter((each): each is FieldWrite => each.field === write.field), reason) ?? send;
}

/** Whether the place has the status of the name now. The name null stands for each status that closes the Issue. */
function has(place: StatusPlace, name: string | null): boolean {
  return name === null ? place.closing.ids.includes(place.option?.id ?? "") : place.option?.name === name;
}

/** Whether a status change with the Project is for the place: null is the Issue itself, and `each` is each Project of the Issue. */
function isFor(project: StatusChange["project"], place: StatusPlace): boolean {
  return project === "each" ? place.project !== null : project?.id === place.project?.id;
}

/**
 * The verdict of a status write. The write goes to each place that `isFor` gives and that has an option with the name. The name null is
 * the first done state, as the close of a landed Linear Issue. When a place whose status is not a base would get the status, the write is
 * skipped and goes to no place, so one write has one outcome. Else each place that needs the status gets it, and the write is done when no
 * place needs it.
 */
export function statusVerdict(places: StatusPlace[], key: string, write: StatusWrite, earlier: readonly Write[]): Verdict {
  const { project, name } = write.value;
  const where = places.filter((place) => isFor(project, place));
  if (where.length === 0) return { outcome: "skipped", reason: project === "each" ? `${key} is in no open Project, so no Project got the status.` : `${key} is no longer in the open Project "${project?.name}".` };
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
    const before = sentBefore(statusWrites, write, (each) => isFor(each.value.project, place));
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
