import type { Database } from "bun:sqlite";
import { type Config, repoNames } from "../../core/config/load.ts";
import type { TrackerName } from "../../core/config/user-file.ts";
import { type Change, trackerWords } from "../../core/sync/change.ts";
import { type CreateWrite, type IssueLinks, type NewIssue, type ProjectLinks, readWrites, type Write, writeText } from "../../core/sync/write.ts";
import { type Named, type ProjectValues, readIssueValues, type StoredIssue } from "../../core/sync/values.ts";
import { GitHubError, RateLimited, Refused } from "../github.ts";
import type { Poll } from "../pull-request/pull-request.ts";
import { recordIssue, writeProject } from "./issue-rows.ts";
import { LinearRefused, LinearRequestError } from "./linear.ts";
import type { Tracker, TrackerIssue } from "./tracker.ts";
import { done, type EditWrite, fieldVerdict, type FieldWrite, setOutcome, type Settled, statusVerdict, type StatusWrite, type TextWrite, type Verdict } from "./verdict.ts";

/** The delete of an Issue or of a Project. */
type DeleteWrite = Extract<Write, { kind: "delete" }>;

/** A change of one field of an Issue other than its status and its texts, which a Tracker sends with one mutation. */
export type FieldChange = Exclude<Change, { field: "status" | "title" | "body" }>;

/** A change of a text of an Issue or of a Project, by its ID in the Tracker: the title or the body of an Issue, or the summary or the body of a Project. */
export type TextChange = ({ kind: "issue"; field: "title" | "body" } | { kind: "project"; field: keyof ProjectValues }) & { id: string; value: string };

/** A place of the status of an Issue: the Issue itself, in its GitHub repository or its Linear team, or the item of a GitHub Issue in one open Project. */
export type StatusPlace = {
  /** The GitHub Project of the item, or null for the Issue itself. */
  project: Named | null;
  /** The place in a reason, for example `the GitHub repository acme/data`, `the GitHub Project "Lander"`, or `the Linear team DATA`. */
  name: string;
  /** The status of the place now, or null when it has none. */
  option: Named | null;
  /** The statuses that Lander can set in the place, in the order of the Tracker. */
  options: Named[];
  /** The IDs of the statuses that close the Issue, and the first done state, which the close of a landed Linear Issue sets. None on GitHub, where the close is a change of the state. */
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
  /** The read of Projects by ID of the Tracker, as a poll reads it. */
  projects: Tracker["projects"];
  /** Sends the change to the Issue as the Tracker gives it now. */
  send(issue: TrackerIssue, change: FieldChange): Promise<void>;
  /** Sets the text, and gives the text that the Tracker stored, from the answer of the mutation. Linear can store a rewrite of the text. */
  setText(change: TextChange): Promise<string>;
  /** The places of the status of the Issue, the Issue itself first. */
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

/** The first part of the source ID of each write that sets the started status of an Issue, which the start of its agent asks for. */
export const startStatus = "start_status";

/** The Tracker has no way to take the write, for example a status that no place of the Issue has. */
export class WriteRefused extends Error {}

/** The Issue of the write as a read by ID gives it now, or the reason that fails the write: the Issue was deleted, moved, trashed, or archived. */
async function readIssue(writer: Writer, stored: StoredIssue): Promise<TrackerIssue | { failed: string }> {
  const answer = (await writer.current([stored.source_id])).get(stored.source_id) ?? null;
  const where = trackerWords[stored.tracker];
  if (answer === null) return { failed: `${stored.key} was deleted in ${where}.` };
  if (answer.issue.source_id !== stored.source_id) return { failed: `${stored.key} moved to ${answer.issue.source} as ${answer.issue.key}.` };
  if (answer.hidden !== null) return { failed: `${stored.key} was ${answer.hidden} in ${where}.` };
  return answer.issue;
}

/** Reads the Issue of the edit by ID, and gives the Issue as the Tracker gives it now with the verdict of the edit, or no Issue when the read fails the edit. */
async function look(writer: Writer, stored: StoredIssue, write: FieldWrite | StatusWrite, earlier: readonly Write[]): Promise<{ issue: TrackerIssue | null; verdict: Verdict }> {
  const issue = await readIssue(writer, stored);
  if ("failed" in issue) return { issue: null, verdict: { outcome: "failed", reason: issue.failed } };
  const verdict = write.field === "status" ? statusVerdict(await writer.statuses(issue), stored.key, write, earlier) : fieldVerdict(writer, issue, stored.key, write, earlier);
  return { issue, verdict };
}

/** The context of one run of the sends: the IDs of the rows of the Repos of the config, and their sources in each Tracker, in lower case. */
type Run = { poll: Poll; writers: Writers; repoIds: readonly number[]; sources: Record<TrackerName, ReadonlySet<string>> };

/**
 * Settles a write with its outcome, in one transaction with `record`, which writes the target as the read of the run gives it through the
 * one writer of the rows and gives the ID of the row of the Issue of the write, so a base of a later write is the value that the Tracker
 * has, and a create links to the row of its Issue. A write that settles done deletes its draft in the same transaction, and a write that
 * settles skipped or failed keeps its draft.
 */
function settle(poll: Poll, write: Write, outcome: Settled, record = (): number | null => write.issue_id): void {
  poll.db
    .transaction(() => {
      const issueId = record();
      if (outcome.outcome === "done") poll.db.run("DELETE FROM draft WHERE write_id = ?", [write.id]);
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
 * The write of the Issue as a read of the run gives it, for `settle`, or of no row when the read gave no Issue, or gave it in another
 * source than its row, because it moved: only the poll writes a moved Issue, in the Repo of its new source, or closes its row. `ownStatus`
 * says that the status of the Issue is the one that Lander set for the start of its agent.
 */
function recording(run: Run, write: Pick<CreateWrite, "issue_id" | "tracker" | "repo_id">, issue: TrackerIssue | null, ownStatus = false): () => number | null {
  return () => {
    const moved = run.poll.db.query<{ id: number }, [number | null, string]>("SELECT id FROM issue WHERE id = ? AND source <> ?");
    return issue === null || moved.get(write.issue_id, issue.source) !== null ? write.issue_id : recordIssue(run.poll, write.tracker, issue, write.repo_id, run.repoIds, ownStatus);
  };
}

/**
 * Sends one edit of a field of an Issue other than its texts: reads the Issue, settles the write when the Tracker has the new value or a
 * value that is not a base, and else sends the mutation and reads the Issue again. Gives true when the write stays pending, because the
 * read after the mutation does not show the new value yet.
 */
async function sendEdit(run: Run, write: FieldWrite | StatusWrite): Promise<boolean> {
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
  settle(run.poll, write, verdict, recording(run, write, issue, verdict.outcome === "done" && write.source_id.startsWith(`${startStatus}:`)));
  return false;
}

/** A text of the target of a write as the Tracker gives it now, with the write of the target to the rows, or the reason that fails the write. */
type Text = { now: string; record: () => number | null } | { failed: string };

/** The target of a write of a text: its name in a reason, the change that sets the text of the write, and the read of its text by ID. */
function textTarget(run: Run, write: TextWrite): { name: string; change: TextChange; read: () => Promise<Text> } {
  const writer = run.writers[write.tracker];
  if (write.issue_id === null) {
    const { source_id: id, title } = write.project;
    return {
      name: `the Project "${title}"`,
      change: { kind: "project", id, field: write.field, value: write.value },
      read: async () => {
        const project = (await writer.projects([id])).get(id) ?? null;
        if (project === null) return { failed: `The Project "${title}" was deleted in ${trackerWords[write.tracker]}.` };
        const record = () => {
          writeProject(run.poll, write.tracker, project);
          return null;
        };
        return { now: project[write.field], record };
      },
    };
  }
  const stored = readIssueValues(run.poll.db, write.issue_id);
  return {
    name: stored.key,
    change: { kind: "issue", id: stored.source_id, field: write.field, value: write.value },
    read: async () => {
      const issue = await readIssue(writer, stored);
      return "failed" in issue ? issue : { now: issue[write.field], record: recording(run, write, issue) };
    },
  };
}

/**
 * Sends one write of a text of an Issue or a Project: reads the target by ID, and settles the write when the Tracker has the text of the
 * write or a text that is not a base. Else it commits `sent_at`, sets the text, commits the text that the Tracker stored, from the answer of
 * the mutation, as the value of the write as soon as the call returns, and reads the target again, and the write is done only when that
 * read shows the stored text. A reason of a skip shows a title, and no body or summary, which can be long. Gives true when it stays pending.
 */
async function sendText(run: Run, write: TextWrite): Promise<boolean> {
  const { db } = run.poll;
  const target = textTarget(run, write);
  const writes = readWrites(db, write.issue_id === null ? { project: write.project.id } : { issue: write.issue_id });
  const earlier = writes.filter((each): each is TextWrite => each.id < write.id && each.field === write.field);
  const outcomeOf = (text: Text, sent: TextWrite): Settled | null => {
    if ("failed" in text) return { outcome: "failed", reason: text.failed };
    const to = write.field === "title" ? ` to "${text.now}"` : "";
    return setOutcome(text.now, sent, earlier, `The ${write.field} of ${target.name} changed in ${trackerWords[write.tracker]}${to} after Lander read it, so Lander kept it.`);
  };
  let text = await target.read();
  let outcome = outcomeOf(text, write);
  if (outcome === null) {
    markSent(run.poll, write);
    const value = await run.writers[write.tracker].setText(target.change);
    db.transaction(() => db.run("UPDATE write SET value = ? WHERE id = ?", [JSON.stringify(value), write.id])).immediate();
    text = await target.read();
    outcome = outcomeOf(text, { ...write, value });
    if (outcome === null) return true;
  }
  settle(run.poll, write, outcome, "failed" in text ? undefined : text.record);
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
  settle(run.poll, write, done, recording(run, write, answer.issue));
  return false;
}

/** What a write goes to in a reason, for example `#12`, `the Project "Billing"`, or `a new Issue in acme/data`. */
function targetText(db: Database, write: Write): string {
  if (write.kind === "create") return `a new Issue in ${write.source}`;
  return write.issue_id === null ? `the Project "${write.project.title}"` : readIssueValues(db, write.issue_id).key;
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
    settle(run.poll, write, { outcome: "skipped", reason: reasons.join(" ") });
    return false;
  }
  const writer = run.writers[write.tracker];
  const target: TrackerTarget = write.field === "project" ? { kind: "project", id: write.project.source_id } : { kind: "issue", id: readIssueValues(db, write.issue_id).source_id };
  const links = await writer.links(target);
  if (links !== null) {
    const added = newLinks(run, write, name, links);
    if (added.length > 0) {
      settle(run.poll, write, { outcome: "skipped", reason: `${added.join(", ")} now in ${trackerWords[write.tracker]}, after Lander showed its links, so Lander kept ${name}.` });
      return false;
    }
    markSent(run.poll, write);
    const failure = await writer.remove(target).then(() => null, (error: unknown) => ({ error }));
    if ((await writer.links(target)) !== null) {
      if (failure !== null) throw failure.error;
      return true;
    }
  }
  settle(run.poll, write, done);
  return false;
}

/**
 * The writes of one lane go out one at a time and in order: the writes of one field of one Issue, the writes of one text of one Project,
 * the creates of one source, or the deletes of one target.
 */
function laneOf(write: Write): string {
  if (write.kind === "create") return `create:${write.tracker}:${write.source.toLowerCase()}`;
  if (write.issue_id !== null) return `${write.issue_id}:${write.field}`;
  return write.kind === "delete" ? `project:${write.project.id}` : `project:${write.project.id}:${write.field}`;
}

/** Whether the edit sets a text: the title or the body of an Issue, or a text of a Project. */
function isText(write: EditWrite): write is TextWrite {
  return write.issue_id === null || write.field === "title" || write.field === "body";
}

/** Sends one write with the send of its kind, and gives true when it stays pending. */
function sendOne(run: Run, write: Write): Promise<boolean> {
  if (write.kind === "create") return sendCreate(run, write);
  if (write.kind === "delete") return sendDelete(run, write);
  return isText(write) ? sendText(run, write) : sendEdit(run, write);
}

/**
 * Sends the write unless its lane or its Tracker waits, settles it as `sendWrites` describes, and gives true when it stays pending. A lane
 * or a Tracker that must wait goes to `waiting`.
 */
async function attempt(run: Run, write: Write, waiting: Set<string>): Promise<boolean> {
  const { poll } = run;
  const lane = laneOf(write);
  if (waiting.has(lane) || waiting.has(write.tracker)) return true;
  try {
    if (!(await sendOne(run, write))) return false;
    waiting.add(lane);
    return true;
  } catch (error) {
    if (error instanceof RateLimited) {
      waiting.add(write.tracker);
      poll.warn(error.message);
      return true;
    }
    const failure = refusalOf(error);
    if ("refused" in failure) {
      settle(poll, write, { outcome: "failed", reason: failure.refused });
      return false;
    }
    waiting.add(lane);
    poll.warn(`Lander could not send the write ${write.id} to ${targetText(poll.db, write)}, so it tries again. ${failure.passing}`);
    return true;
  }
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
 * Sends each pending write, oldest first, and settles each one with its outcome. The writes of one field of one Issue or one Project, and
 * the creates of one source, go out one at a time and in order, so a write waits while an earlier write of its field is pending, and a
 * delete waits while an earlier write of its Tracker is pending. A move of an Issue to another team is a barrier of its Issue: it waits
 * while an earlier write of its Issue is pending, and each later write of its Issue waits while the move is pending, so no write goes to
 * the Issue while it moves. A write that settles in the run frees the writes after it in the same run. A refusal of the Tracker settles
 * the write failed with the reason and one warning, and a failure that can pass, for example of the network, keeps the write pending
 * with a warning that the coalescer of the poll writes one time. RateLimited of GitHub keeps each GitHub write of the run pending, with
 * the warning of the poll. `repos` are the Repos of the config: a settled write writes its Issue among their rows, and their sources
 * decide which links of the target of a delete count. Gives true when a move settled in the run, so the poll can write the moved Issue.
 */
export async function sendWrites(poll: Poll, writers: Writers, repos: readonly Pick<Config["repos"][number], "name" | "github" | "linear">[]): Promise<boolean> {
  const repoIds = poll.db
    .query<{ id: number }, [string]>("SELECT id FROM repo WHERE name IN (SELECT value FROM json_each(?)) ORDER BY id")
    .all(repoNames(repos))
    .map(({ id }) => id);
  const sourcesOf = (tracker: TrackerName) => new Set(repos.flatMap((repo) => repo[tracker].map((source) => source.toLowerCase())));
  const run: Run = { poll, writers, repoIds, sources: { github: sourcesOf("github"), linear: sourcesOf("linear") } };
  const waiting = new Set<string>();
  /** The IDs of the Issues with a write that stays pending in this run, and of those with a move that stays pending. */
  const unsettled = new Set<number>();
  const moving = new Set<number>();
  let moved = false;
  for (const write of readWrites(poll.db, "pending")) {
    const issue = write.issue_id;
    const barred = issue !== null && (moving.has(issue) || (write.field === "team" && unsettled.has(issue)));
    const pending = barred || (await attempt(run, write, waiting));
    if (pending && issue !== null) {
      unsettled.add(issue);
      if (write.field === "team") moving.add(issue);
    }
    moved ||= !pending && write.field === "team";
  }
  return moved;
}
