import type { Database } from "bun:sqlite";
import { z } from "zod";
import type { TrackerName } from "../../core/config/user-file.ts";
import { readPayloadRows } from "../../core/rows.ts";
import { recordSignal } from "../../core/signal.ts";
import { stage } from "../../core/stage.ts";
import { type GitHub, GitHubError } from "../github.ts";
import { type Linear, LinearRequestError } from "./linear.ts";

/** The one write of Lander to a Tracker: each Tracker closes an Issue as done, by the ID of the Issue in the Tracker. */
export type Closers = Record<TrackerName, (sourceId: string) => Promise<void>>;

// The fields come from https://docs.github.com/en/graphql/reference/mutations#closeissue.
const closeIssue = "mutation ($id: ID!) { closeIssue(input: { issueId: $id, stateReason: COMPLETED }) { issue { state } } }";
const closed = z.object({ closeIssue: z.object({ issue: z.object({ state: z.literal("CLOSED") }) }) });

// The fields come from the schema of the Linear SDK. Each team has its own done states, with the type "completed", in an order.
const doneStates = 'query ($id: String!) { issue(id: $id) { team { states(filter: { type: { eq: "completed" } }) { nodes { id position } } } } }';
const state = z.object({ id: z.string(), position: z.number() });
const states = z.object({ issue: z.object({ team: z.object({ states: z.object({ nodes: z.tuple([state], state) }) }) }) });
const moveIssue = "mutation ($id: String!, $state: String!) { issueUpdate(id: $id, input: { stateId: $state }) { success } }";
const moved = z.object({ issueUpdate: z.object({ success: z.literal(true) }) });

/** Closes Issues through the GraphQL API of GitHub and of Linear. A Linear Issue moves to the first done state of its team. */
export function connectClosers(github: GitHub, linear: Linear): Closers {
  return {
    async github(id) {
      await github.graphql(closeIssue, { id }, closed);
    },
    async linear(id) {
      const [first, ...others] = (await linear.graphql(doneStates, { id }, states)).issue.team.states.nodes;
      const done = others.reduce((a, b) => (b.position < a.position ? b : a), first);
      await linear.graphql(moveIssue, { id, state: done.id }, moved);
    },
  };
}

/** An open Issue with a payload, with the ID of the Issue in its Tracker. */
type OpenIssue = { payload_id: number; issue_id: number; tracker: TrackerName; source_id: string; key: string; url: string };

/**
 * Closes the Issue of each landed payload that its Tracker did not close, one time: a signal records the close, so an Issue that the
 * user opens again stays open. A close that fails gives a warning, and the next poll tries again. RateLimited of GitHub stops the poll.
 */
export async function closeLanded(db: Database, closers: Closers, warn: (message: string) => void, now: () => number): Promise<void> {
  const landed = db
    .query<OpenIssue, []>(
      `SELECT payload.id AS payload_id, issue.id AS issue_id, issue.tracker, issue.source_id, issue.key, issue.url FROM payload JOIN issue ON issue.id = payload.issue_id
      WHERE issue.state = 'open' AND NOT EXISTS (SELECT 1 FROM signal WHERE signal.source_id = 'closed:' || issue.tracker || ':' || issue.source_id) ORDER BY payload.id`,
    )
    .all()
    .filter(({ payload_id }) => stage(readPayloadRows(db, payload_id)).kind === "landed");
  for (const issue of landed) {
    try {
      await closers[issue.tracker](issue.source_id);
    } catch (error) {
      if (!(error instanceof GitHubError || error instanceof LinearRequestError)) throw error;
      warn(`Lander could not close ${issue.key}, so the next poll tries again. ${error.message}`);
      continue;
    }
    recordSignal(db, {
      source_id: `closed:${issue.tracker}:${issue.source_id}`,
      observed_at: now(),
      pull_request_id: null,
      issue_id: issue.issue_id,
      fact: `Lander closed ${issue.key}, because it landed`,
      url: issue.url,
    });
  }
}
