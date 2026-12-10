import { z } from "zod";
import type { GitHub } from "../github.ts";
import { allPages, inHundreds, type Tracker, type TrackerIssue } from "./tracker.ts";

// The Issues of GitHub, with their labels, the native blocked-by links of GitHub, the first Project of each Issue, and
// the PRs that close each Issue. The fields come from https://docs.github.com/en/graphql/reference/objects#issue.

const issueFields = `id number title body url state updatedAt
  repository { nameWithOwner }
  labels(first: 100) { nodes { name } }
  projectItems(first: 1, includeArchived: false) { nodes { project { id title url updatedAt } } }
  blockedBy(first: 50) { nodes { id } }
  closedByPullRequestsReferences(first: 10, includeClosedPrs: true) { nodes { number repository { nameWithOwner } } }`;

const openQuery = `query ($owner: String!, $name: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    issues(first: 100, after: $after, states: [OPEN]) {
      pageInfo { hasNextPage endCursor }
      nodes { ${issueFields} }
    }
  }
}`;

const currentQuery = `query ($ids: [ID!]!) {
  nodes(ids: $ids) { ... on Issue { ${issueFields} } }
}`;

const time = z.iso.datetime();
const repository = z.object({ nameWithOwner: z.string() });
const issue = z.object({
  id: z.string(),
  number: z.number(),
  title: z.string(),
  body: z.string(),
  url: z.string(),
  state: z.enum(["OPEN", "CLOSED"]),
  updatedAt: time,
  repository,
  labels: z.object({ nodes: z.array(z.object({ name: z.string() })) }),
  projectItems: z.object({ nodes: z.array(z.object({ project: z.object({ id: z.string(), title: z.string(), url: z.string(), updatedAt: time }) })) }),
  blockedBy: z.object({ nodes: z.array(z.object({ id: z.string() })) }),
  closedByPullRequestsReferences: z.object({ nodes: z.array(z.object({ number: z.number(), repository })) }),
});

const openIssues = z.object({
  repository: z.object({
    issues: z.object({ pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }), nodes: z.array(issue) }),
  }),
});

/** A deleted Issue gives null. */
const currentIssues = z.object({ nodes: z.array(issue.nullable()) });

function fromGitHub(node: z.output<typeof issue>): TrackerIssue {
  const project = node.projectItems.nodes[0]?.project;
  return {
    source_id: node.id,
    source: node.repository.nameWithOwner,
    key: `#${node.number}`,
    title: node.title,
    body: node.body,
    url: node.url,
    state: node.state === "OPEN" ? "open" : "closed",
    updated_at: node.updatedAt,
    labels: node.labels.nodes.map((label) => label.name),
    project: project === undefined ? null : { source_id: project.id, title: project.title, url: project.url, updated_at: project.updatedAt },
    blockers: node.blockedBy.nodes.map((blocker) => blocker.id),
    pullRequests: node.closedByPullRequestsReferences.nodes.map((pr) => ({ github_repo: pr.repository.nameWithOwner, number: pr.number })),
  };
}

/** The Tracker of GitHub Issues. A source is a GitHub repository as "owner/name". */
export function githubIssues(github: GitHub): Tracker {
  return {
    name: "github",
    async open(source) {
      const slash = source.indexOf("/");
      const [owner, name] = [source.slice(0, slash), source.slice(slash + 1)];
      const nodes = await allPages(async (after) => (await github.graphql(openQuery, { owner, name, after }, openIssues)).repository.issues);
      return nodes.map(fromGitHub);
    },
    async current(ids) {
      const nodes = await inHundreds(ids, async (hundred) => (await github.graphql(currentQuery, { ids: hundred }, currentIssues)).nodes);
      return nodes.flatMap((node) => (node === null ? [] : [fromGitHub(node)]));
    },
  };
}
