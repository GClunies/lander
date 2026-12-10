import { z } from "zod";
import type { Linear } from "./linear.ts";
import { allPages, inHundreds, type PullRequestRef, type Tracker, type TrackerIssue } from "./tracker.ts";

// The Issues of Linear, with their labels, the blocking relations of Linear, the Project of each Issue, and the GitHub
// PRs that Linear attaches to each Issue. The fields come from the schema of the Linear SDK.

/** The types of workflow state of an Issue that is done. Each other type is open. */
const closedStates = ["completed", "canceled", "duplicate"];

const issueFields = `id identifier title description url updatedAt
  state { type }
  team { key }
  labels(first: 100) { nodes { name } }
  project { id name url updatedAt }
  inverseRelations(first: 50) { nodes { type issue { id } } }
  attachments(first: 20, filter: { sourceType: { eq: "github" } }) { nodes { url metadata } }`;

const openQuery = `query ($team: String!, $closed: [String!]!, $after: String) {
  issues(first: 100, after: $after, filter: { team: { key: { eq: $team } }, state: { type: { nin: $closed } } }) {
    pageInfo { hasNextPage endCursor }
    nodes { ${issueFields} }
  }
}`;

const currentQuery = `query ($ids: [ID!]!, $after: String) {
  issues(first: 100, after: $after, includeArchived: true, filter: { id: { in: $ids } }) {
    pageInfo { hasNextPage endCursor }
    nodes { ${issueFields} }
  }
}`;

const time = z.iso.datetime();

/** The attachment of a GitHub PR. Its metadata says how the PR links to the Issue, for example "closes". */
const pullAttachment = z.object({
  url: z.string().regex(/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/),
  metadata: z.object({ repoLogin: z.string(), repoName: z.string(), number: z.number(), linkKind: z.string() }),
});

const issue = z.object({
  id: z.string(),
  identifier: z.string(),
  title: z.string(),
  description: z.string().nullable(),
  url: z.string(),
  updatedAt: time,
  state: z.object({ type: z.enum(["triage", "backlog", "unstarted", "started", "completed", "canceled", "duplicate"]) }),
  team: z.object({ key: z.string() }),
  labels: z.object({ nodes: z.array(z.object({ name: z.string() })) }),
  project: z.object({ id: z.string(), name: z.string(), url: z.string(), updatedAt: time }).nullable(),
  inverseRelations: z.object({ nodes: z.array(z.object({ type: z.enum(["blocks", "duplicate", "related", "similar"]), issue: z.object({ id: z.string() }) })) }),
  /** Another GitHub attachment, for example of a GitHub Issue, keeps none of its fields. */
  attachments: z.object({ nodes: z.array(z.union([pullAttachment, z.object({})])) }),
});

const issues = z.object({
  issues: z.object({ pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }), nodes: z.array(issue) }),
});

/** The PRs that close the Issue. A PR that only mentions the Issue, or contributes to it, is not the PR of its payload. */
function closingPullRequests(attachments: z.output<typeof issue>["attachments"]["nodes"]): PullRequestRef[] {
  return attachments.flatMap((attachment) =>
    "metadata" in attachment && attachment.metadata.linkKind === "closes"
      ? [{ github_repo: `${attachment.metadata.repoLogin}/${attachment.metadata.repoName}`, number: attachment.metadata.number }]
      : [],
  );
}

function fromLinear(node: z.output<typeof issue>): TrackerIssue {
  return {
    source_id: node.id,
    source: node.team.key,
    key: node.identifier,
    title: node.title,
    body: node.description ?? "",
    url: node.url,
    state: closedStates.includes(node.state.type) ? "closed" : "open",
    updated_at: node.updatedAt,
    labels: node.labels.nodes.map((label) => label.name),
    project: node.project === null ? null : { source_id: node.project.id, title: node.project.name, url: node.project.url, updated_at: node.project.updatedAt },
    // A relation "A blocks B" is an inverse relation of B, so the issue of each inverse relation blocks this Issue.
    blockers: node.inverseRelations.nodes.filter((relation) => relation.type === "blocks").map((relation) => relation.issue.id),
    pullRequests: closingPullRequests(node.attachments.nodes),
  };
}

/** The Tracker of Linear Issues. A source is the key of a Linear team. */
export function linearIssues(linear: Linear): Tracker {
  return {
    name: "linear",
    async open(team) {
      const nodes = await allPages(async (after) => (await linear.graphql(openQuery, { team, closed: closedStates, after }, issues)).issues);
      return nodes.map(fromLinear);
    },
    async current(ids) {
      const nodes = await inHundreds(ids, (hundred) => allPages(async (after) => (await linear.graphql(currentQuery, { ids: hundred, after }, issues)).issues));
      return nodes.map(fromLinear);
    },
  };
}
