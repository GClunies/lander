import { z } from "zod";
import type { Linear } from "./linear.ts";
import { closedStates, linearPhases, linearType } from "./phases.ts";
import { allPages, type Current, inHundreds, pageInfo, type PullRequestRef, type Tracker, type TrackerComment, type TrackerIssue } from "./tracker.ts";

// The Issues of Linear, with their workflow state, labels, assignee, project milestone, priority, estimate, and due date, the blocking
// relations and the parent of Linear, the Project of each Issue, the GitHub PRs that Linear attaches to each Issue, and the
// comments of an Issue. The fields come from the schema of the Linear SDK.

const issueFields = `id identifier title description url updatedAt priority estimate dueDate
  state { id name type position }
  team { key }
  labels(first: 100) { nodes { id name } }
  assignee { id name }
  projectMilestone { id name }
  project { id name url updatedAt }
  inverseRelations(first: 50) { nodes { type issue { id } } }
  parent { id }
  attachments(first: 20, filter: { sourceType: { eq: "github" } }) { nodes { url metadata } }`;

const openQuery = `query ($team: String!, $closed: [String!]!, $after: String) {
  issues(first: 100, after: $after, filter: { team: { key: { eq: $team } }, state: { type: { nin: $closed } } }) {
    pageInfo { hasNextPage endCursor }
    nodes { ${issueFields} }
  }
}`;

const closedQuery = `query ($since: DateTimeOrDuration!, $team: String!, $closed: [String!]!, $after: String) {
  issues(first: 100, after: $after, filter: { team: { key: { eq: $team } }, state: { type: { in: $closed } }, updatedAt: { gte: $since } }) {
    pageInfo { hasNextPage endCursor }
    nodes { ${issueFields} }
  }
}`;

// The read of open Issues gives no archived Issue, and a trashed Issue is archived too, so only the read by ID asks why
// Linear hides an Issue.
const currentQuery = `query ($ids: [ID!]!, $after: String) {
  issues(first: 100, after: $after, includeArchived: true, filter: { id: { in: $ids } }) {
    pageInfo { hasNextPage endCursor }
    nodes { ${issueFields} trashed archivedAt }
  }
}`;

/**
 * `user.isMe` tells whether the signed-in user wrote a comment. A comment of a bot has no user. Linear gives the newest comments first.
 * The variable is not `ids`, so the warning of a failed read of comments names its own request, and not the read by ID of the Issues.
 */
const commentsQuery = `query ($issues: [ID!]!, $after: String) {
  issues(first: 100, after: $after, includeArchived: true, filter: { id: { in: $issues } }) {
    pageInfo { hasNextPage endCursor }
    nodes { id comments(first: 100) { nodes { id body createdAt user { name isMe } botActor { name } } } }
  }
}`;

// The read by ID gives a Project in the trash too, with `trashed`, and no node for a Project that Linear does not have.
const projectsQuery = `query ($ids: [ID!]!, $after: String) {
  projects(first: 100, after: $after, includeArchived: true, filter: { id: { in: $ids } }) {
    pageInfo { hasNextPage endCursor }
    nodes { id name url description content updatedAt trashed }
  }
}`;

const time = z.iso.datetime();
const named = z.object({ id: z.string(), name: z.string() });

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
  /** 0 none, 1 urgent, 2 high, 3 medium, 4 low. The schema gives a Float. */
  priority: z.number().int().min(0).max(4),
  /** The schema gives a Float, and the update takes an Int, so each estimate is a whole number. */
  estimate: z.number().int().min(0).nullable(),
  dueDate: z.iso.date().nullable(),
  state: named.extend({ type: linearType, position: z.number() }),
  team: z.object({ key: z.string() }),
  labels: z.object({ nodes: z.array(named) }),
  assignee: named.nullable(),
  projectMilestone: named.nullable(),
  project: z.object({ id: z.string(), name: z.string(), url: z.string(), updatedAt: time }).nullable(),
  inverseRelations: z.object({ nodes: z.array(z.object({ type: z.enum(["blocks", "duplicate", "related", "similar"]), issue: z.object({ id: z.string() }) })) }),
  parent: z.object({ id: z.string() }).nullable(),
  /** Another GitHub attachment, for example of a GitHub Issue, keeps none of its fields. */
  attachments: z.object({ nodes: z.array(z.union([pullAttachment, z.object({})])) }),
});

const issues = z.object({
  issues: z.object({ pageInfo, nodes: z.array(issue) }),
});

/** An Issue of a read by ID. `trashed` is true for an Issue in the trash. */
const currentIssue = issue.extend({ trashed: z.boolean().nullable(), archivedAt: time.nullable() });

const currentIssues = z.object({
  issues: z.object({ pageInfo, nodes: z.array(currentIssue) }),
});

const comment = z.object({
  id: z.string(),
  body: z.string(),
  createdAt: time,
  user: z.object({ name: z.string(), isMe: z.boolean() }).nullable(),
  botActor: z.object({ name: z.string().nullable() }).nullable(),
});

const issueComments = z.object({
  issues: z.object({ pageInfo, nodes: z.array(z.object({ id: z.string(), comments: z.object({ nodes: z.array(comment) }) })) }),
});

/** A comment as a Tracker gives it. Linear gives no user for a comment of a deleted account, and a bot can have no name. */
function commentOf(node: z.output<typeof comment>): TrackerComment {
  return {
    source_id: node.id,
    author: node.user?.name ?? node.botActor?.name ?? "",
    author_kind: node.botActor === null ? "person" : "bot",
    by_user: node.user?.isMe === true,
    body: node.body,
    posted_at: Date.parse(node.createdAt),
  };
}

/** A Project of the read by ID. Linear gives null for the content of a Project that never had one. */
const currentProjects = z.object({
  projects: z.object({
    pageInfo,
    nodes: z.array(z.object({ id: z.string(), name: z.string(), url: z.string(), description: z.string(), content: z.string().nullable(), updatedAt: time, trashed: z.boolean().nullable() })),
  }),
});

/** The PRs that close the Issue. A PR that only mentions the Issue, or contributes to it, is not a PR of the Issue. */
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
    labels: node.labels.nodes,
    projects: node.project === null ? [] : [{ source_id: node.project.id, title: node.project.name, url: node.project.url, updated_at: node.project.updatedAt, item_id: null, status: null }],
    // A relation "A blocks B" is an inverse relation of B, so the issue of each inverse relation blocks this Issue.
    blockers: node.inverseRelations.nodes.filter((relation) => relation.type === "blocks").map((relation) => relation.issue.id),
    parent: node.parent?.id ?? null,
    assignees: node.assignee === null ? [] : [node.assignee],
    milestone: node.projectMilestone,
    status: { id: node.state.id, name: node.state.name, position: node.state.position },
    phase: linearPhases[node.state.type],
    priority: node.priority,
    due_date: node.dueDate,
    estimate: node.estimate,
    pullRequests: closingPullRequests(node.attachments.nodes),
  };
}

/** The answer for an Issue of a read by ID. Linear hides each Issue in the trash and each archived Issue from the read of open Issues. */
function current(node: z.output<typeof currentIssue> | undefined): Current {
  if (node === undefined) return null;
  return { issue: fromLinear(node), hidden: node.trashed === true ? "trashed" : node.archivedAt === null ? null : "archived" };
}

/** The Tracker of Linear Issues. A source is the key of a Linear team. */
export function linearIssues(linear: Linear): Tracker {
  return {
    name: "linear",
    // Linear has a budget of its own, 12,500 requests an hour, so each poll reads each team in full.
    newest: () => Promise.resolve(null),
    async open(team) {
      const nodes = await allPages(async (after) => (await linear.graphql(openQuery, { team, closed: closedStates, after }, issues)).issues);
      return nodes.map(fromLinear);
    },
    async closed(team, since) {
      const variables = { since: new Date(since).toISOString(), team, closed: closedStates };
      const nodes = await allPages(async (after) => (await linear.graphql(closedQuery, { ...variables, after }, issues)).issues);
      return nodes.map(fromLinear);
    },
    current(ids) {
      // Linear leaves out a purged Issue, so an ID with no node has no Issue.
      return inHundreds(ids, async (hundred) => {
        const nodes = await allPages(async (after) => (await linear.graphql(currentQuery, { ids: hundred, after }, currentIssues)).issues);
        const byId = new Map(nodes.map((node) => [node.id, node]));
        return new Map(hundred.map((id) => [id, current(byId.get(id))]));
      });
    },
    comments(ids) {
      return inHundreds(ids, async (hundred) => {
        const nodes = await allPages(async (after) => (await linear.graphql(commentsQuery, { issues: hundred, after }, issueComments)).issues);
        return new Map(nodes.map((node) => [node.id, node.comments.nodes.map(commentOf)]));
      });
    },
    projects(ids) {
      return inHundreds(ids, async (hundred) => {
        const nodes = await allPages(async (after) => (await linear.graphql(projectsQuery, { ids: hundred, after }, currentProjects)).projects);
        const byId = new Map(nodes.map((node) => [node.id, node]));
        return new Map(
          hundred.map((id) => {
            const node = byId.get(id);
            return [id, node === undefined || node.trashed === true ? null : { source_id: node.id, title: node.name, url: node.url, updated_at: node.updatedAt, summary: node.description, body: node.content ?? "" }];
          }),
        );
      });
    },
  };
}
