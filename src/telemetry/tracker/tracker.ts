import { z } from "zod";
import type { TrackerName } from "../../core/config/user-file.ts";

/** A PR that a Tracker links to an Issue by typed data: the closing reference of GitHub, or the attachment of Linear. */
export type PullRequestRef = { github_repo: string; number: number };

/** One Issue as a Tracker gives it. Each Tracker parses its responses into this one shape. */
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
  /** The names of the labels of the Issue, in the order of the Tracker. */
  labels: string[];
  project: { source_id: string; title: string; url: string; updated_at: string } | null;
  /** The IDs in the Tracker of the Issues that block this Issue. */
  blockers: string[];
  pullRequests: PullRequestRef[];
};

/** The reads of one Tracker. The name of the Tracker is also its key in each Repo of the config. */
export type Tracker = {
  name: TrackerName;
  /** The open Issues of a source: a GitHub repository, or a Linear team. */
  open(source: string): Promise<TrackerIssue[]>;
  /** The Issues with these IDs, as they are now. */
  current(ids: string[]): Promise<TrackerIssue[]>;
};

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

/** Reads the items for each 100 IDs, one request at a time. The IDs are sorted, so the same IDs give the same requests. */
export async function inHundreds<T>(ids: string[], read: (hundred: string[]) => Promise<T[]>): Promise<T[]> {
  const sorted = ids.toSorted();
  const items: T[] = [];
  for (let start = 0; start < sorted.length; start += 100) items.push(...(await read(sorted.slice(start, start + 100))));
  return items;
}
