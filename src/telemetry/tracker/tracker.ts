import { z } from "zod";
import type { TrackerName } from "../../core/config/user-file.ts";
import type { Named, Phase, ProjectValues } from "../../core/sync/values.ts";

/** A PR that a Tracker links to an Issue by typed data: the closing reference of GitHub, or the attachment of Linear. */
export type PullRequestRef = { github_repo: string; number: number };

/** A Project as a Tracker gives it: its ID in the Tracker, its title, its URL, and the time of its last change. */
type ProjectHead = { source_id: string; title: string; url: string; updated_at: string };

/**
 * A Project of an Issue. For a GitHub Project, `item_id` is the ID of the item of the Issue in the Project, which a write of its Status or
 * of its removal names, and `status` is the option of the Status field of that item. A Linear Project has neither.
 */
export type TrackerProject = ProjectHead & { item_id: string | null; status: Named | null };

/** A Project as the read of Projects by ID gives it, with its summary and its body. A text that the Tracker gives as null is empty. */
export type TrackerProjectText = ProjectHead & ProjectValues;

/** One Issue as a Tracker gives it. Each Tracker parses its responses into this one shape. A field that a Tracker does not have is null. */
export type TrackerIssue = {
  /** The ID of the Issue in the Tracker. */
  source_id: string;
  /** The GitHub repository or the Linear team of the Issue. The config gives the Repo of each one. */
  source: string;
  key: string;
  title: string;
  body: string;
  url: string;
  state: "open" | "closed";
  /** The time of the last change of the Issue in the Tracker. */
  updated_at: string;
  /** The labels of the Issue, in the order of the Tracker. */
  labels: Named[];
  /** Each Project of the Issue, in the order of the Tracker: the Project of each GitHub Project item, or the one Linear Project. */
  projects: TrackerProject[];
  /** The IDs in the Tracker of the Issues that block this Issue. */
  blockers: string[];
  /** The ID in the Tracker of the parent of this Issue, or null for an Issue that is no sub-issue. */
  parent: string | null;
  /** The people assigned to the Issue. A Linear Issue has one at most. */
  assignees: Named[];
  /** The GitHub milestone, or the Linear project milestone. */
  milestone: Named | null;
  /**
   * The GitHub issue status or the Linear workflow state, with its place in the order of its Tracker: its index in the
   * `planningStatuses` of its GitHub repository, or its `position` in its Linear team, which orders only the states of one type. Null for
   * a GitHub Issue with no status.
   */
  status: (Named & { position: number }) | null;
  phase: Phase;
  /** The Linear priority: 0 none, 1 urgent, 2 high, 3 medium, 4 low. */
  priority: number | null;
  /** The Linear due date, as `YYYY-MM-DD`. */
  due_date: string | null;
  /** The Linear estimate: the number that Linear stores, which the estimate scale of the team of the Issue labels. */
  estimate: number | null;
  pullRequests: PullRequestRef[];
};

/**
 * The answer of a Tracker for one ID of a read by ID: the Issue as it is now, with the reason that the Tracker hides it
 * from the read of open Issues, or null when the Tracker has no Issue with the ID, because it was deleted. The state of
 * a hidden Issue is the state that the Tracker gives it, for example open for a trashed Linear Issue in a backlog state.
 * The Issue of a moved Issue can have another ID and another source, for example a GitHub Issue that moved to another
 * repository.
 */
export type Current = { issue: TrackerIssue; hidden: "trashed" | "archived" | null } | null;

/**
 * One comment on an Issue as a Tracker gives it: its ID in the Tracker, its author, whether the signed-in user of Lander wrote it, which
 * GitHub gives as `viewerDidAuthor` and Linear as `user.isMe`, its body, and the time it was posted, in milliseconds since the Unix epoch.
 */
export type TrackerComment = { source_id: string; author: string; author_kind: "person" | "bot"; by_user: boolean; body: string; posted_at: number };

/** The reads of one Tracker. The name of the Tracker is also its key in each Repo of the config. */
export type Tracker = {
  name: TrackerName;
  /**
   * A mark of the newest change of a source, which changes with each change that moves an Issue or a PR of the source in its list, for
   * example a new Issue, a comment, a label, an assignee, or a close, or null when the Tracker has no mark that its rate limit does not count.
   */
  newest(source: string): Promise<string | null>;
  /** The open Issues of a source: a GitHub repository, or a Linear team. */
  open(source: string): Promise<TrackerIssue[]>;
  /** The closed Issues of a source that changed at or after `since`, in milliseconds since the Unix epoch. */
  closed(source: string, since: number): Promise<TrackerIssue[]>;
  /** The answer for each of these IDs, by the ID. */
  current(ids: string[]): Promise<Map<string, Current>>;
  /** The newest 100 comments of the Issue with each of these IDs, by the ID. A deleted Issue gives no comments. */
  comments(ids: string[]): Promise<Map<string, TrackerComment[]>>;
  /** The answer for each of these IDs of Projects, by the ID: the Project, or null when the Tracker has none, or has it in the Linear trash. */
  projects(ids: string[]): Promise<Map<string, TrackerProjectText | null>>;
};

/** How much the clock of this Mac and the clock of a Tracker can differ. A read of what changed since a time of this Mac starts so much earlier. */
export const clockMargin = 10 * 60_000;

/** The page info of a connection of the GraphQL APIs of GitHub and Linear. */
export const pageInfo = z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() });

type Page<T> = { pageInfo: z.output<typeof pageInfo>; nodes: T[] };

/** Reads each page of a connection. The read of a page needs the cursor of the page before it. */
export async function allPages<T>(read: (after: string | null) => Promise<Page<T>>): Promise<T[]> {
  const nodes: T[] = [];
  let after: string | null = null;
  for (;;) {
    const page: Page<T> = await read(after);
    nodes.push(...page.nodes);
    if (!page.pageInfo.hasNextPage) return nodes;
    after = page.pageInfo.endCursor;
  }
}

/** Reads the answers for each 100 IDs, one request at a time. The IDs are sorted, so the same IDs give the same requests. */
export async function inHundreds<T>(ids: string[], read: (hundred: string[]) => Promise<Map<string, T>>): Promise<Map<string, T>> {
  const sorted = ids.toSorted();
  const answers = new Map<string, T>();
  for (let start = 0; start < sorted.length; start += 100) for (const [id, answer] of await read(sorted.slice(start, start + 100))) answers.set(id, answer);
  return answers;
}
