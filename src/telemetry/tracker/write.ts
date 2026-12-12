import type { Database } from "bun:sqlite";
import { z } from "zod";
import type { Config } from "../../core/config/load.ts";
import type { TrackerName } from "../../core/config/user-file.ts";
import { readPayloadRows } from "../../core/rows.ts";
import { settingsOf } from "../../core/rungs.ts";
import { recordSignal } from "../../core/signal.ts";
import { type Stage, stage } from "../../core/stage.ts";
import { type GitHub, GitHubError } from "../github.ts";
import { type Linear, LinearRequestError } from "./linear.ts";
import { landedStatuses, statusField } from "./statuses.ts";

/** A Tracker has no status with the name of the `status` of a rung. `lander doctor` reports the name. */
export class MissingStatus extends Error {}

/** The writes of Lander to one Tracker, each by the ID of the Issue in the Tracker. */
type Writer = {
  /** Closes the Issue as done. */
  close(sourceId: string): Promise<void>;
  /** Sets the status with the name on the Issue, and gives false when the Issue has no place for a status: a GitHub Issue in no open Project. */
  setStatus(sourceId: string, status: string): Promise<boolean>;
};

/** The writes of Lander to each Tracker. */
export type Writers = Record<TrackerName, Writer>;

// The fields come from https://docs.github.com/en/graphql/reference/mutations#closeissue and #updateprojectv2itemfieldvalue.
const closeIssue = "mutation ($id: ID!) { closeIssue(input: { issueId: $id, stateReason: COMPLETED }) { issue { state } } }";
const closed = z.object({ closeIssue: z.object({ issue: z.object({ state: z.literal("CLOSED") }) }) });
/** The items of the Issue in its Projects, as many as `lander doctor` reads of a repository, with the Status field of each Project. */
const projectItems = `query ($id: ID!) { node(id: $id) { ... on Issue { projectItems(first: 20, includeArchived: false) { nodes { id project { id title closed ${statusField.query} } } } } } }`;
const items = z.object({
  node: z.object({ projectItems: z.object({ nodes: z.array(z.object({ id: z.string(), project: z.object({ id: z.string(), title: z.string(), closed: z.boolean(), field: statusField.shape }) })) }) }),
});
const setField =
  "mutation ($project: ID!, $item: ID!, $field: ID!, $option: String!) { updateProjectV2ItemFieldValue(input: { projectId: $project, itemId: $item, fieldId: $field, value: { singleSelectOptionId: $option } }) { projectV2Item { id } } }";
const fieldSet = z.object({ updateProjectV2ItemFieldValue: z.object({ projectV2Item: z.object({ id: z.string() }) }) });

// The fields come from the schema of the Linear SDK. Each team has its own workflow states, and the done states have the type "completed", in an order.
const doneStates = 'query ($id: String!) { issue(id: $id) { team { states(filter: { type: { eq: "completed" } }) { nodes { id position } } } } }';
const state = z.object({ id: z.string(), position: z.number() });
const states = z.object({ issue: z.object({ team: z.object({ states: z.object({ nodes: z.tuple([state], state) }) }) }) });
const namedStates = "query ($id: String!, $name: String!) { issue(id: $id) { team { key states(filter: { name: { eq: $name } }) { nodes { id } } } } }";
const named = z.object({ issue: z.object({ team: z.object({ key: z.string(), states: z.object({ nodes: z.array(z.object({ id: z.string() })) }) }) }) });
const moveIssue = "mutation ($id: String!, $state: String!) { issueUpdate(id: $id, input: { stateId: $state }) { success } }";
const moved = z.object({ issueUpdate: z.object({ success: z.literal(true) }) });

/**
 * Writes to Issues through the GraphQL API of GitHub and of Linear. A Linear Issue closes in the first done state of its team. A status
 * is the workflow state of the team of a Linear Issue, or the option of the Status field with the exact name in each open Project of a
 * GitHub Issue that has the option, as `lander doctor` checks the open Projects of a repository.
 */
export function connectWriters(github: GitHub, linear: Linear): Writers {
  return {
    github: {
      async close(id) {
        await github.graphql(closeIssue, { id }, closed);
      },
      async setStatus(id, status) {
        const open = (await github.graphql(projectItems, { id }, items)).node.projectItems.nodes.filter(({ project }) => !project.closed);
        if (open.length === 0) return false;
        const sets = open.flatMap(({ id: item, project }) => {
          const option = project.field.options.find(({ name }) => name === status);
          return option === undefined ? [] : [{ project: project.id, item, field: project.field.id, option: option.id }];
        });
        if (sets.length === 0) throw new MissingStatus(`No open GitHub Project of the Issue has the status "${status}": ${open.map(({ project }) => `"${project.title}"`).join(", ")}.`);
        for (const set of sets) await github.graphql(setField, set, fieldSet);
        return true;
      },
    },
    linear: {
      async close(id) {
        const [first, ...others] = (await linear.graphql(doneStates, { id }, states)).issue.team.states.nodes;
        const done = others.reduce((a, b) => (b.position < a.position ? b : a), first);
        await linear.graphql(moveIssue, { id, state: done.id }, moved);
      },
      async setStatus(id, status) {
        const { team } = (await linear.graphql(namedStates, { id, name: status }, named)).issue;
        const [found] = team.states.nodes;
        if (found === undefined) throw new MissingStatus(`The Linear team ${team.key} has no status "${status}".`);
        await linear.graphql(moveIssue, { id, state: found.id }, moved);
        return true;
      },
    },
  };
}

/** An Issue with a payload, with the ID of the Issue in its Tracker. */
type PayloadIssue = { payload_id: number; issue_id: number; repo: string; tracker: TrackerName; source_id: string; key: string; state: "open" | "closed"; url: string };

/** One write to the Tracker of an Issue: the source ID of the signal that records it, what it does, and the write that gives the fact. */
type Write = { source_id: string; action: string; run: (writer: Writer) => Promise<string> };

/** The write of a status on the Issue, with the fact that it gives. */
function statusWrite(issue: PayloadIssue, source_id: string, status: string, because: string): Write {
  return {
    source_id,
    action: `set the status "${status}" on ${issue.key}`,
    run: async (writer) =>
      (await writer.setStatus(issue.source_id, status)) ? `Lander set the status "${status}" on ${issue.key}, because ${because}` : `Lander set no status on ${issue.key}, because it is in no open Project`,
  };
}

/**
 * The writes that the stage of the payload asks of its Tracker. A landed payload closes its open Issue, and it sets the landed status of
 * its Tracker on the Issue, open or closed, when a rung of its Repo has a `status`. A merge commit that is live on a rung
 * with a `status` sets the status, one time for the commit and the rung, so a fix PR whose merge commit climbs again sets it again.
 */
function writesOf(db: Database, config: Config, issue: PayloadIssue, current: Stage): Write[] {
  if (current.kind === "landed") {
    const close: Write = {
      source_id: `closed:${issue.tracker}:${issue.source_id}`,
      action: `close ${issue.key}`,
      run: async (writer) => {
        await writer.close(issue.source_id);
        return `Lander closed ${issue.key}, because it landed`;
      },
    };
    const landed = landedStatuses[issue.tracker];
    const setsStatuses = config.repos.find(({ name }) => name === issue.repo)?.rungs.some(({ status }) => status !== undefined) ?? false;
    return [
      ...(issue.state === "open" ? [close] : []),
      ...(landed !== undefined && setsStatuses ? [statusWrite(issue, `landed_status:${issue.tracker}:${issue.source_id}`, landed, "it landed")] : []),
    ];
  }
  if (current.kind !== "qa") return [];
  const status = settingsOf(db, config, current.climb)?.rung.status;
  if (status === undefined) return [];
  return [statusWrite(issue, `status:${issue.tracker}:${issue.source_id}:${current.climb.rung.id}:${current.climb.commit}`, status, `its merge commit is live on ${current.rung}`)];
}

/**
 * Writes to the Tracker of each Issue with a payload what the stage of the payload asks, one time: a signal records each write, so an
 * Issue that the user opens again stays open, and a status that a person sets later stays. Lander reads the state of an Issue only as
 * open or closed, so a status that it sets moves no payload. A write that fails gives a warning, and the next poll tries again.
 * RateLimited of GitHub stops the poll.
 */
export async function writeTrackers(db: Database, writers: Writers, config: Config, warn: (message: string) => void, now: () => number): Promise<void> {
  const issues = db
    .query<PayloadIssue, []>(
      "SELECT payload.id AS payload_id, issue.id AS issue_id, repo.name AS repo, issue.tracker, issue.source_id, issue.key, issue.state, issue.url FROM payload JOIN issue ON issue.id = payload.issue_id JOIN repo ON repo.id = issue.repo_id ORDER BY payload.id",
    )
    .all();
  const recorded = db.query<{ id: number }, [string]>("SELECT id FROM signal WHERE source_id = ?");
  for (const issue of issues) {
    for (const write of writesOf(db, config, issue, stage(readPayloadRows(db, issue.payload_id)))) {
      if (recorded.get(write.source_id) !== null) continue;
      let fact: string;
      try {
        fact = await write.run(writers[issue.tracker]);
      } catch (error) {
        if (!(error instanceof GitHubError || error instanceof LinearRequestError || error instanceof MissingStatus)) throw error;
        warn(`Lander could not ${write.action}, so the next poll tries again. ${error.message}`);
        continue;
      }
      recordSignal(db, { source_id: write.source_id, observed_at: now(), pull_request_id: null, issue_id: issue.issue_id, fact, url: issue.url });
    }
  }
}
