import type { Database } from "bun:sqlite";
import { ended, type IssueRow } from "../agent.ts";
import type { Config } from "../config/load.ts";
import { addCreate, type CreateTarget, unsetFields } from "./write.ts";

/** The agent proposes either creating the Issue alone or also starting an agent on it. */
export type FollowUpAction = "create" | "start";

/** `startAgent` is the choice of the user for the last create. `hasAgent` says whether an agent ever worked on the new Issue. */
type FollowUpResult =
  | { kind: "open"; failure: string | null }
  | { kind: "pending" }
  | { kind: "created"; key: string; url: string; startAgent: boolean; hasAgent: boolean }
  | { kind: "dismissed" };

/**
 * A piece of work that an agent left open on its Issue: `body` says what is open, and `title` is the title of the Issue that it proposes, or
 * the title that the user gave to its last create.
 */
export type FollowUp = { id: number; title: string; body: string; action: FollowUpAction; result: FollowUpResult };

/**
 * Adds a follow-up of the agent that runs on the Issue. An Issue with no agent that runs, an empty title, and an empty body each throw the
 * reason, and add nothing.
 */
export function addFollowUp(db: Database, issue: Pick<IssueRow, "id" | "key">, title: string, body: string, action: FollowUpAction = "create"): void {
  if (title.trim() === "") throw new Error("The title of a follow-up cannot be empty.");
  if (body.trim() === "") throw new Error("The body of a follow-up says what is open, so it cannot be empty.");
  const { changes } = db
    .query<never, [number, string, string, FollowUpAction]>(
      `INSERT INTO follow_up (issue_id, agent_id, title, body, action)
      SELECT work.issue_id, agent.id, ?2, ?3, ?4 FROM work JOIN agent ON agent.id = work.agent_id WHERE work.issue_id = ?1 AND NOT ${ended}`,
    )
    .run(issue.id, title.trim(), body.trim(), action);
  if (changes === 0) throw new Error(`${issue.key} has no agent that runs, so Lander added no follow-up.`);
}

type FollowUpRow = Omit<FollowUp, "result"> & {
  dismissed_at: number | null;
  write_id: number | null;
  start_agent: number;
  outcome: "done" | "failed" | null;
  reason: string | null;
  key: string | null;
  url: string | null;
  has_agent: number;
};

function resultOf({ dismissed_at, write_id, outcome, reason, start_agent, key, url, has_agent }: FollowUpRow): FollowUpResult {
  if (dismissed_at !== null) return { kind: "dismissed" };
  if (write_id === null || outcome === "failed") return { kind: "open", failure: reason };
  if (key === null || url === null) return { kind: "pending" };
  return { kind: "created", key, url, startAgent: start_agent === 1, hasAgent: has_agent === 1 };
}

/** The follow-ups of the Issue whose agent ended, oldest first. The follow-ups of an agent that runs are not the last word of it yet. */
export function readFollowUps(db: Database, issueId: number): FollowUp[] {
  return db
    .query<FollowUpRow, [number]>(
      `SELECT follow_up.id, coalesce(write.value ->> '$.title', follow_up.title) AS title, follow_up.body, follow_up.action, follow_up.dismissed_at, follow_up.write_id, follow_up.start_agent,
        write.outcome, write.reason, made.key, made.url,
        (EXISTS (SELECT 1 FROM work WHERE work.issue_id = made.id) OR EXISTS (SELECT 1 FROM agent_end WHERE agent_end.issue_id = made.id)) AS has_agent
      FROM follow_up JOIN agent ON agent.id = follow_up.agent_id LEFT JOIN write ON write.id = follow_up.write_id LEFT JOIN issue AS made ON made.id = write.issue_id
      WHERE follow_up.issue_id = ? AND ${ended} ORDER BY follow_up.id`,
    )
    .all(issueId)
    .map((row) => ({ id: row.id, title: row.title, body: row.body, action: row.action, result: resultOf(row) }));
}

/**
 * Adds the create of the Issue of a follow-up, with the title, in the target, and gives the ID of the write. The target is the source of the
 * Issue that the agent worked on, as the user confirmed it, so a move of that Issue since then changes nothing. The body names that Issue. A
 * create that `addCreate` refuses throws the reason, and adds nothing. `startAgent` records the choice of the user for this create.
 */
export function createFollowUp(db: Database, repos: Config["repos"], id: number, target: CreateTarget, title: string, now: number, startAgent = false): number {
  return db
    .transaction(() => {
      const row = db
        .query<{ key: string; body: string }, [number]>("SELECT issue.key, follow_up.body FROM follow_up JOIN issue ON issue.id = follow_up.issue_id WHERE follow_up.id = ?")
        .get(id);
      if (row === null) throw new Error(`No follow-up has the ID ${id}.`);
      // A GitHub create that runs again finds its Issue by its exact title and body, so neither has a space at an end that the Tracker could trim.
      const fields = { ...unsetFields, title: title.trim(), body: `${row.body}\n\nFound during the work on ${row.key}.` };
      const writeId = addCreate(db, repos, target, fields, now);
      db.run("UPDATE follow_up SET write_id = ?, start_agent = ? WHERE id = ?", [writeId, Number(startAgent), id]);
      return writeId;
    })
    .immediate();
}

/** Dismisses a follow-up, so its actions go away. It writes nothing to a Tracker. */
export function dismissFollowUp(db: Database, id: number, now: number): void {
  db.run("UPDATE follow_up SET dismissed_at = ? WHERE id = ?", [now, id]);
}
