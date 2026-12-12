import { z } from "zod";
import type { TrackerName } from "../../core/config/user-file.ts";
import { quote } from "../../harness/command.ts";
import { type GitHub, ownerAndName } from "../github.ts";
import type { Linear } from "./linear.ts";

/**
 * The Status field of a GitHub Project, a single-select field, with its options. GitHub answers NOT_FOUND for a Project with no field of
 * the name. The fields come from https://docs.github.com/en/graphql/reference/objects#projectv2singleselectfield.
 */
export const statusField = {
  query: 'field(name: "Status") { ... on ProjectV2SingleSelectField { id options { id name } } }',
  shape: z.object({ id: z.string(), options: z.array(z.object({ id: z.string(), name: z.string() })) }),
};

/**
 * The status that Lander sets on the Issue of each Tracker when its payload lands, if Lander set the status of a rung on the Issue. A
 * Linear Issue closes in a done state of its team, which is its status. A GitHub Issue that closes keeps the Status of its Project items,
 * so Lander sets "Done", the default option of the Status field of a GitHub Project.
 */
export const landedStatuses = { github: "Done", linear: undefined } as const satisfies Record<TrackerName, string | undefined>;

const linkedProjects = `query ($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { projectsV2(first: 20) { nodes { title closed url ${statusField.query} } } } }`;
const projects = z.object({
  repository: z.object({ projectsV2: z.object({ nodes: z.array(z.object({ title: z.string(), closed: z.boolean(), url: z.string(), field: statusField.shape })) }) }),
});

// The fields come from the schema of the Linear SDK.
const teamStates = "query ($team: String!) { workflowStates(first: 250, filter: { team: { key: { eq: $team } } }) { nodes { name } } }";
const named = z.object({ workflowStates: z.object({ nodes: z.array(z.object({ name: z.string() })) }) });

/**
 * A place of the statuses that Lander can set on an Issue of a source, for example `The GitHub Project "Lander" of GClunies/lander`, with
 * the names of its statuses, and the status that Lander sets there when a payload lands, with the command that opens the place to add it.
 */
type StatusPlace = { place: string; statuses: string[]; landed?: { status: string; repair: string } };

/**
 * The statuses of a source: the name of its places together, for example `the open GitHub Projects of GClunies/lander`, and each place.
 * Lander sets a status in each place that has it, so a status needs only one place.
 */
type SourceStatuses = { name: string; places: StatusPlace[] };

/** The statuses of a source of each Tracker: the Linear team, or the open GitHub Projects linked to the GitHub repository. */
export type StatusReads = Record<TrackerName, (source: string) => Promise<SourceStatuses>>;

/** Reads the statuses of each Tracker through the GraphQL API of GitHub and of Linear. */
export function connectStatusReads(github: GitHub, linear: Linear): StatusReads {
  return {
    async github(source) {
      const { nodes } = (await github.graphql(linkedProjects, ownerAndName(source), projects)).repository.projectsV2;
      const places = nodes
        .filter(({ closed }) => !closed)
        .map(({ title, url, field }) => ({
          place: `The GitHub Project "${title}" of ${source}`,
          statuses: field.options.map(({ name }) => name),
          landed: { status: landedStatuses.github, repair: `open ${quote(url)}` },
        }));
      return { name: `the open GitHub Projects of ${source}`, places };
    },
    async linear(team) {
      const { nodes } = (await linear.graphql(teamStates, { team }, named)).workflowStates;
      return { name: `the Linear team ${team}`, places: [{ place: `The Linear team ${team}`, statuses: nodes.map(({ name }) => name) }] };
    },
  };
}
