import { z } from "zod";
import { type GitHub, ownerAndName } from "../github.ts";
import { author, authorOf } from "../shapes.ts";
import { githubPhases, planningStatus } from "./phases.ts";
import { allPages, inHundreds, pageInfo, type Tracker, type TrackerComment, type TrackerIssue } from "./tracker.ts";

// The Issues of GitHub, with their issue status, labels, assignees, and milestone, the native blocked-by links and the parent of GitHub,
// each Project item of each Issue with its Status, the PRs that close each Issue, and the comments of an Issue. The fields come from
// https://docs.github.com/en/graphql/reference/objects#issue.

const issueFields = `id number title body url state updatedAt
  status { ${planningStatus.query} }
  repository { nameWithOwner planningStatuses(first: 100) { nodes { id } } }
  labels(first: 100) { nodes { id name } }
  assignees(first: 20) { nodes { id login } }
  milestone { id title }
  projectItems(first: 20, includeArchived: false) { nodes { id project { id title url updatedAt } fieldValueByName(name: "Status") { ... on ProjectV2ItemFieldSingleSelectValue { name optionId } } } }
  blockedBy(first: 50) { nodes { id } }
  parent { id }
  closedByPullRequestsReferences(first: 10, includeClosedPrs: true) { nodes { number repository { nameWithOwner } } }`;

// A page of 20 Issues: GitHub counts each nested connection of `issueFields` once for each Issue of the page, so a page of 20 costs
// 1 point, and a page of 100 costs 6, which a poll of 11 repositories every 30 seconds would make 7,920 points an hour.
const openQuery = `query ($owner: String!, $name: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    issues(first: 20, after: $after, states: [OPEN]) {
      pageInfo { hasNextPage endCursor }
      nodes { ${issueFields} }
    }
  }
}`;

/** The variable `since` comes first, so the warning of a failed read names this read and not the read of the open Issues. */
const closedQuery = `query ($since: DateTime!, $owner: String!, $name: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    issues(first: 20, after: $after, states: [CLOSED], filterBy: { since: $since }) {
      pageInfo { hasNextPage endCursor }
      nodes { ${issueFields} }
    }
  }
}`;

const currentQuery = `query ($ids: [ID!]!) {
  nodes(ids: $ids) { ... on Issue { ${issueFields} } }
}`;

/**
 * `viewerDidAuthor` tells whether the account of the gh CLI wrote a comment. `last` gives the newest comments, oldest first, so a comment
 * that an agent posts on a long Issue is read. The variable is not `ids`, so the warning of a failed read of comments names its own
 * request, and not the read by ID of the Issues.
 */
const commentsQuery = `query ($issues: [ID!]!) {
  nodes(ids: $issues) { ... on Issue { comments(last: 100) { nodes { id body createdAt viewerDidAuthor author { login __typename } } } } }
}`;

const projectsQuery = `query ($ids: [ID!]!) {
  nodes(ids: $ids) { ... on ProjectV2 { id title url shortDescription readme updatedAt } }
}`;

const time = z.iso.datetime();
const editPage = z.object({ node: z.object({ id: z.string(), edits: z.object({ pageInfo, nodes: z.array(z.object({ at: time })) }) }).nullable() });

/** The title and body revisions of a GitHub Issue, for signals from before version 41. Each connection has its own cursor. */
export async function githubEditTimes(github: GitHub, id: string) {
  const edits = async (field: string, connection: string, selection: string) => {
    const query = `query ($${field}: ID!, $after: String) {
      node(id: $${field}) { ... on Issue { id edits: ${connection} {
        pageInfo { hasNextPage endCursor } nodes { ${selection} }
      } } }
    }`;
    const events = await allPages<{ at: string }>(async (after) => {
      const { node } = await github.graphql(query, { [field]: id, after }, editPage, { nullWhenNotFound: true });
      return node?.id === id ? node.edits : { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] };
    });
    return new Set(events.map(({ at }) => at));
  };
  const title = await edits("title", "timelineItems(first: 100, after: $after, itemTypes: [RENAMED_TITLE_EVENT])", "... on RenamedTitleEvent { at: createdAt }");
  const body = await edits("body", "userContentEdits(first: 100, after: $after)", "at: editedAt");
  return { title, body };
}

const repository = z.object({ nameWithOwner: z.string() });
const named = z.object({ id: z.string(), name: z.string() });
/** The value of the field Status of an item. A field of another type keeps none of its fields. */
const statusValue = z.union([z.object({ name: z.string(), optionId: z.string() }), z.object({})]).nullable();
const issue = z.object({
  id: z.string(),
  number: z.number(),
  title: z.string(),
  body: z.string(),
  url: z.string(),
  state: z.enum(["OPEN", "CLOSED"]),
  /** Null for an Issue with no status, for example each Issue from before GitHub had issue statuses. */
  status: planningStatus.shape.nullable(),
  updatedAt: time,
  repository: repository.extend({ planningStatuses: z.object({ nodes: z.array(z.object({ id: z.string() })) }) }),
  labels: z.object({ nodes: z.array(named) }),
  assignees: z.object({ nodes: z.array(z.object({ id: z.string(), login: z.string() })) }),
  milestone: z.object({ id: z.string(), title: z.string() }).nullable(),
  projectItems: z.object({
    nodes: z.array(z.object({ id: z.string(), project: z.object({ id: z.string(), title: z.string(), url: z.string(), updatedAt: time }), fieldValueByName: statusValue })),
  }),
  blockedBy: z.object({ nodes: z.array(z.object({ id: z.string() })) }),
  parent: z.object({ id: z.string() }).nullable(),
  closedByPullRequestsReferences: z.object({ nodes: z.array(z.object({ number: z.number(), repository })) }),
});

/** The Issue or PR of a repository with the newest update, or none for a repository with neither. GitHub lists each PR with the Issues. */
const newestItem = z.array(z.object({ id: z.number(), updated_at: time })).max(1);

/** A page of the Issues of a repository, open or closed. */
const repositoryIssues = z.object({
  repository: z.object({
    issues: z.object({ pageInfo, nodes: z.array(issue) }),
  }),
});

/** The nodes of `count` IDs, in the order of the IDs. A deleted Issue gives null. */
const currentIssues = (count: number) => z.object({ nodes: z.array(issue.nullable()).length(count) });

const comment = z.object({ id: z.string(), body: z.string(), createdAt: time, viewerDidAuthor: z.boolean(), author });
const issueComments = (count: number) => z.object({ nodes: z.array(z.object({ comments: z.object({ nodes: z.array(comment) }) }).nullable()).length(count) });

function fromGitHubComment(node: z.output<typeof comment>): TrackerComment {
  const { name, kind } = authorOf(node.author);
  return { source_id: node.id, author: name, author_kind: kind, by_user: node.viewerDidAuthor, body: node.body, posted_at: Date.parse(node.createdAt) };
}

/** A Project of the read by ID. GitHub gives a Project that never had a summary or a README null for it. */
const project = z.object({ id: z.string(), title: z.string(), url: z.string(), shortDescription: z.string().nullable(), readme: z.string().nullable(), updatedAt: time });

/** The nodes of `count` IDs of Projects, in the order of the IDs. A deleted Project gives null. */
const currentProjects = (count: number) => z.object({ nodes: z.array(project.nullable()).length(count) });

function fromGitHub(node: z.output<typeof issue>): TrackerIssue {
  const { status, repository } = node;
  return {
    source_id: node.id,
    source: repository.nameWithOwner,
    key: `#${node.number}`,
    title: node.title,
    body: node.body,
    url: node.url,
    state: node.state === "OPEN" ? "open" : "closed",
    updated_at: node.updatedAt,
    labels: node.labels.nodes,
    projects: node.projectItems.nodes.map(({ id, project, fieldValueByName: value }) => ({
      source_id: project.id,
      title: project.title,
      url: project.url,
      updated_at: project.updatedAt,
      item_id: id,
      status: value !== null && "optionId" in value ? { id: value.optionId, name: value.name } : null,
    })),
    blockers: node.blockedBy.nodes.map((blocker) => blocker.id),
    parent: node.parent?.id ?? null,
    assignees: node.assignees.nodes.map(({ id, login }) => ({ id, name: login })),
    milestone: node.milestone === null ? null : { id: node.milestone.id, name: node.milestone.title },
    status: status === null ? null : { id: status.id, name: status.name, position: repository.planningStatuses.nodes.findIndex(({ id }) => id === status.id) },
    phase: status !== null ? githubPhases[status.category.key] : node.state === "OPEN" ? "backlog" : "completed",
    priority: null,
    due_date: null,
    estimate: null,
    pullRequests: node.closedByPullRequestsReferences.nodes.map((pr) => ({ github_repo: pr.repository.nameWithOwner, number: pr.number })),
  };
}

/** The Tracker of GitHub Issues. A source is a GitHub repository as "owner/name". */
export function githubIssues(github: GitHub): Tracker {
  return {
    name: "github",
    async newest(source) {
      // The client sends the ETag of the last answer, so an unchanged list gets a 304, which GitHub does not count against the rate limit.
      const [item] = await github.get(`/repos/${source}/issues?state=all&sort=updated&direction=desc&per_page=1`, newestItem);
      return item === undefined ? "" : `${item.id}:${item.updated_at}`;
    },
    async open(source) {
      const { owner, name } = ownerAndName(source);
      const nodes = await allPages(async (after) => (await github.graphql(openQuery, { owner, name, after }, repositoryIssues)).repository.issues);
      return nodes.map(fromGitHub);
    },
    async closed(source, since) {
      const variables = { since: new Date(since).toISOString(), ...ownerAndName(source) };
      const nodes = await allPages(async (after) => (await github.graphql(closedQuery, { ...variables, after }, repositoryIssues)).repository.issues);
      return nodes.map(fromGitHub);
    },
    current(ids) {
      // GitHub gives the node of a transferred Issue for its old ID, with another ID, so each node pairs with its ID by its
      // place. The shape has one node for each ID. GitHub hides no Issue from the read of open Issues.
      return inHundreds(ids, async (hundred) => {
        const { nodes } = await github.graphql(currentQuery, { ids: hundred }, currentIssues(hundred.length), { nullWhenNotFound: true });
        return new Map(
          hundred.map((id, index) => {
            const node = nodes[index] ?? null;
            return [id, node === null ? null : { issue: fromGitHub(node), hidden: null }];
          }),
        );
      });
    },
    comments(ids) {
      // As for `current`, each node pairs with its ID by its place.
      return inHundreds(ids, async (hundred) => {
        const { nodes } = await github.graphql(commentsQuery, { issues: hundred }, issueComments(hundred.length), { nullWhenNotFound: true });
        return new Map(
          hundred.flatMap((id, index): [string, TrackerComment[]][] => {
            const node = nodes[index] ?? null;
            if (node === null) return [];
            return [[id, node.comments.nodes.map(fromGitHubComment)]];
          }),
        );
      });
    },
    projects(ids) {
      return inHundreds(ids, async (hundred) => {
        const { nodes } = await github.graphql(projectsQuery, { ids: hundred }, currentProjects(hundred.length), { nullWhenNotFound: true });
        return new Map(
          hundred.map((id, index) => {
            const node = nodes[index] ?? null;
            return [id, node === null ? null : { source_id: node.id, title: node.title, url: node.url, updated_at: node.updatedAt, summary: node.shortDescription ?? "", body: node.readme ?? "" }];
          }),
        );
      });
    },
  };
}
