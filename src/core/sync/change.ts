import type { TrackerName } from "../config/user-file.ts";
import type { IssueRef, Named, OptionKind } from "./values.ts";

// A change of an Issue: the kinds of change of each field with their values, the changes that each Tracker takes, and the words that
// name them in a write and in a reason.

/**
 * A status to set: the exact name of the option. With no Project, it is the status of the Issue itself: its GitHub issue status, or its
 * Linear workflow state. A Project is the GitHub Project of an item, and `each` is each item of a GitHub Issue in an open Project whose
 * Status field has the option, as the status of a rung. The name null is the first done state of the team of a Linear Issue, which closes
 * it, so the close keeps the workflow state as its base.
 */
export type StatusChange = { project: Named | "each" | null; name: string | null };

/** The kinds of change of each field, with the value of each. `add` and `remove` change one element of a list. */
export type Changes = {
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
  /** A value of the estimate scale of the Linear team of the Issue, or null, which clears the estimate. */
  estimate: { kind: "set"; value: Named | null };
  due_date: { kind: "set"; value: string | null };
  /** The key of the Linear team that the Issue moves to. */
  team: { kind: "set"; value: string };
};

/** A field of an Issue that a write can change. The user changes no parent: only the re-wire of a delete moves a sub-issue. */
export type Field = keyof Changes;

/** One change of one field of an Issue. */
export type Change = { [F in Field]: { field: F } & Changes[F] }[Field];

/** The edit that closes a done Issue, whether the user confirms it or telemetry derives it. */
export const closeChanges = {
  github: { field: "state", kind: "set", value: "closed" },
  linear: { field: "status", kind: "set", value: { project: null, name: null } },
} as const satisfies Record<TrackerName, Change>;

/** The source ID prefix of the one automatic close write of an Issue. */
export const automaticClosePrefix = "closed:";

/**
 * The kinds of change that the user can make, from the board or the CLI, to each field of an Issue of each Tracker. A GitHub Issue has
 * many Projects and many assignees, and a Linear Issue has one of each. An Issue opens and closes by its status, and only GitHub takes
 * the state too.
 */
export const editable = {
  github: { projects: ["add", "remove"], title: ["set"], status: ["set"], body: ["set"], state: ["set"], labels: ["add", "remove"], blockers: ["add", "remove"], assignees: ["add", "remove"], milestone: ["set"] },
  linear: { projects: ["set"], title: ["set"], status: ["set"], body: ["set"], labels: ["add", "remove"], blockers: ["add", "remove"], assignees: ["set"], milestone: ["set"], priority: ["set"], estimate: ["set"], due_date: ["set"], team: ["set"] },
} as const satisfies Record<TrackerName, Partial<Record<Field, readonly Change["kind"][]>>>;

/** The name of each Linear priority, by its number. */
export const priorities = ["none", "urgent", "high", "medium", "low"] as const;

export const trackerWords = { github: "GitHub", linear: "Linear" } as const;
export const sourceWords = { github: "GitHub repository", linear: "Linear team" } as const;
export const kindWords = { label: "label", person: "person to assign", milestone: "milestone", project: "Project", status: "status", estimate: "estimate" } as const satisfies Record<OptionKind, string>;

/** The place of the options of a source, for example `the GitHub repository acme/data`. */
export function placeOf(tracker: TrackerName, source: string): string {
  return `the ${sourceWords[tracker]} ${source}`;
}
