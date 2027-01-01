import { z } from "zod";
import { type GitHub, ownerAndName } from "../github.ts";
import { githubIssues } from "./github-issues.ts";
import { planningStatus, settable } from "./phases.ts";
import { type FieldChange, type StatusPlace, type TrackerLink, type Writer, WriteRefused } from "./send.ts";
import { statusField } from "./statuses.ts";
import { allPages, clockMargin, pageInfo, type TrackerIssue } from "./tracker.ts";

// The mutations come from https://docs.github.com/en/graphql/reference/mutations. None of them takes an expected value or a version.

/** A mutation of the Issue `$id` with the value `$value` of the GraphQL type. */
function mutation(type: string, call: string): string {
  return `mutation ($id: ID!, $value: ${type}) { ${call} { clientMutationId } }`;
}

const mutations = {
  milestone: mutation("ID", "updateIssue(input: { id: $id, milestoneId: $value })"),
  close: "mutation ($id: ID!) { closeIssue(input: { issueId: $id, stateReason: COMPLETED }) { clientMutationId } }",
  reopen: "mutation ($id: ID!) { reopenIssue(input: { issueId: $id }) { clientMutationId } }",
  addLabel: mutation("ID!", "addLabelsToLabelable(input: { labelableId: $id, labelIds: [$value] })"),
  removeLabel: mutation("ID!", "removeLabelsFromLabelable(input: { labelableId: $id, labelIds: [$value] })"),
  addAssignee: mutation("ID!", "addAssigneesToAssignable(input: { assignableId: $id, assigneeIds: [$value] })"),
  removeAssignee: mutation("ID!", "removeAssigneesFromAssignable(input: { assignableId: $id, assigneeIds: [$value] })"),
  addBlocker: mutation("ID!", "addBlockedBy(input: { issueId: $id, blockingIssueId: $value })"),
  removeBlocker: mutation("ID!", "removeBlockedBy(input: { issueId: $id, blockingIssueId: $value })"),
  addProject: mutation("ID!", "addProjectV2ItemById(input: { projectId: $value, contentId: $id })"),
  // The parent is `$value`, and the Issue is its sub-issue.
  setParent: mutation("ID!", "addSubIssue(input: { issueId: $value, subIssueId: $id, replaceParent: true })"),
  removeParent: mutation("ID!", "removeSubIssue(input: { issueId: $value, subIssueId: $id })"),
  deleteIssue: "mutation ($id: ID!) { deleteIssue(input: { issueId: $id }) { clientMutationId } }",
  deleteProject: "mutation ($id: ID!) { deleteProjectV2(input: { projectId: $id }) { clientMutationId } }",
  removeItem: "mutation ($project: ID!, $item: ID!) { deleteProjectV2Item(input: { projectId: $project, itemId: $item }) { clientMutationId } }",
  setStatus: mutation("ID!", "setIssueStatus(input: { issueId: $id, statusId: $value })"),
  setProjectStatus:
    "mutation ($project: ID!, $item: ID!, $field: ID!, $option: String!) { updateProjectV2ItemFieldValue(input: { projectId: $project, itemId: $item, fieldId: $field, value: { singleSelectOptionId: $option } }) { clientMutationId } }",
  create:
    "mutation ($repository: ID!, $title: String!, $body: String, $assignees: [ID!], $labels: [ID!], $milestone: ID, $projects: [ID!]) { createIssue(input: { repositoryId: $repository, title: $title, body: $body, assigneeIds: $assignees, labelIds: $labels, milestoneId: $milestone, projectV2Ids: $projects }) { issue { id } } }",
};

/** The mutation that sets the text `$value` of `$id`, which gives the text that GitHub stored under the aliases `set`, `node`, and `text`. */
function textMutation(call: string, node: string, field: string): string {
  return `mutation ($id: ID!, $value: String!) { set: ${call} { node: ${node} { text: ${field} } } }`;
}

const textMutations = {
  issue: {
    title: textMutation("updateIssue(input: { id: $id, title: $value })", "issue", "title"),
    body: textMutation("updateIssue(input: { id: $id, body: $value })", "issue", "body"),
  },
  project: {
    summary: textMutation("updateProjectV2(input: { projectId: $id, shortDescription: $value })", "projectV2", "shortDescription"),
    body: textMutation("updateProjectV2(input: { projectId: $id, readme: $value })", "projectV2", "readme"),
  },
};

/** The answer of each mutation but the create: one object for the mutation. */
const answered = z.record(z.string(), z.object({ clientMutationId: z.null() }));
/** The answer of a text mutation. The summary and the README of a Project are null when GitHub has none. */
const textAnswered = z.object({ set: z.object({ node: z.object({ text: z.string().nullable() }) }) });
const created = z.object({ createIssue: z.object({ issue: z.object({ id: z.string() }) }) });

/** The issue statuses of the repository of the Issue, and the items of the Issue in its Projects, as many as `lander doctor` reads of a repository, with the Status field of each Project and the Status of each item. */
const statusPlaces = `query ($id: ID!) { node(id: $id) { ... on Issue { repository { planningStatuses(first: 100) { nodes { ${planningStatus.query} } } } projectItems(first: 20, includeArchived: false) { nodes {
  id project { id title closed ${statusField.query} }
  fieldValueByName(name: "Status") { ... on ProjectV2ItemFieldSingleSelectValue { optionId name } } } } } } }`;
const places = z.object({
  node: z.object({
    repository: z.object({ planningStatuses: z.object({ nodes: z.array(planningStatus.shape) }) }),
    projectItems: z.object({
      nodes: z.array(
        z.object({
          id: z.string(),
          project: z.object({ id: z.string(), title: z.string(), closed: z.boolean(), field: statusField.shape.nullable() }),
          // A value of another type of field has no fields here.
          fieldValueByName: z.union([z.object({ optionId: z.string(), name: z.string() }), z.object({})]).nullable(),
        }),
      ),
    }),
  }),
});

/** The fields of a linked Issue: its ID, its number, its state, and its repository. */
const linkedFields = "id number state repository { nameWithOwner }";
/** The parent of the Issue `$id`. */
const issueHead = `query ($id: ID!) { node(id: $id) { ... on Issue { parent { ${linkedFields} } } } }`;
/** A page of the connection of the node `$id` of the type, with the fields of each node, under the alias `links`. */
const linksPage = (type: "Issue" | "ProjectV2", connection: string, node: string) =>
  `query ($id: ID!, $after: String) { node(id: $id) { ... on ${type} { links: ${connection}(first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes { ${node} } } } } }`;
const linked = z.object({ id: z.string(), number: z.number(), state: z.enum(["OPEN", "CLOSED"]), repository: z.object({ nameWithOwner: z.string() }) });
// GitHub gives the node null, with an error of the type NOT_FOUND, for an Issue or a Project that it does not have.
const foundIssue = z.object({ node: z.object({ parent: linked.nullable() }).nullable() });
const issuePage = z.object({ node: z.object({ links: z.object({ pageInfo, nodes: z.array(linked) }) }).nullable() });
// The content of an item that is not an Issue, for example a draft or a PR, keeps none of its fields, so it is no Issue, as an item that
// the user cannot see.
const itemPage = z.object({ node: z.object({ links: z.object({ pageInfo, nodes: z.array(z.object({ content: z.union([linked, z.object({}).transform(() => null)]).nullable() })) }) }).nullable() });

/** GitHub has no node for the target of a read of links, also on a later page of the read, because the target was deleted. */
class Gone extends Error {}

/** The node of a read of links, or Gone when GitHub gives none. */
function found<T>(node: T | null): T {
  if (node === null) throw new Gone();
  return node;
}

const viewer = z.object({ viewer: z.object({ login: z.string() }) });
const repositoryId = z.object({ repository: z.object({ id: z.string() }) });
const newest = `query ($owner: String!, $name: String!, $login: String!, $after: String) { repository(owner: $owner, name: $name) {
  issues(first: 50, after: $after, filterBy: { createdBy: $login }, orderBy: { field: CREATED_AT, direction: DESC }) { pageInfo { hasNextPage endCursor } nodes { id createdAt title body } } } }`;
const newestIssues = z.object({
  repository: z.object({ issues: z.object({ pageInfo, nodes: z.array(z.object({ id: z.string(), createdAt: z.iso.datetime(), title: z.string(), body: z.string() })) }) }),
});

/** The mutation of a change of the Issue as GitHub gives it now, with its `$value`, or with no value for a mutation that takes only the Issue. */
function requestOf(issue: TrackerIssue, change: FieldChange): { query: string; value?: string | null } {
  const adds = change.kind === "add";
  switch (change.field) {
    case "milestone":
      return { query: mutations.milestone, value: change.value?.id ?? null };
    case "state":
      return { query: change.value === "closed" ? mutations.close : mutations.reopen };
    case "labels":
      return { query: adds ? mutations.addLabel : mutations.removeLabel, value: change.value.id };
    case "blockers":
      return { query: adds ? mutations.addBlocker : mutations.removeBlocker, value: change.value.id };
    case "parent":
      // No parent removes the Issue from the parent that it has now.
      return change.value === null ? { query: mutations.removeParent, value: issue.parent } : { query: mutations.setParent, value: change.value.id };
    case "assignees":
      if (change.kind !== "set") return { query: adds ? mutations.addAssignee : mutations.removeAssignee, value: change.value.id };
      break;
    case "projects":
      if (change.kind === "add") return { query: mutations.addProject, value: change.value.id };
      break;
    case "priority":
    case "due_date":
      break;
  }
  throw new WriteRefused(`A GitHub Issue takes no ${change.kind} of ${change.field}.`);
}

/** The writes of Lander to GitHub Issues. A source is a GitHub repository as "owner/name". */
export function githubWriter(github: GitHub): Writer {
  const mutate = (query: string, variables: Record<string, string | null>) => github.graphql(query, variables, answered);

  /** Sends the change. A removed Project removes each item of the Issue in the Project. */
  async function send(issue: TrackerIssue, change: FieldChange): Promise<void> {
    if (change.field === "projects" && change.kind === "remove") {
      const project = change.value.id;
      for (const { item_id: item } of issue.projects.filter((each) => each.source_id === project)) await mutate(mutations.removeItem, { project, item });
      return;
    }
    const { query, ...value } = requestOf(issue, change);
    await mutate(query, { id: issue.source_id, ...value });
  }

  const reads = githubIssues(github);
  return {
    current: reads.current,
    projects: reads.projects,
    send,
    async setText(change) {
      const query = change.kind === "issue" ? textMutations.issue[change.field] : textMutations.project[change.field];
      return (await github.graphql(query, { id: change.id, value: change.value }, textAnswered)).set.node.text ?? "";
    },
    async statuses(issue) {
      const { repository, projectItems } = (await github.graphql(statusPlaces, { id: issue.source_id }, places, { nullWhenNotFound: true })).node;
      const own: StatusPlace = {
        project: null,
        name: `the GitHub repository ${issue.source}`,
        option: issue.status,
        options: settable(repository.planningStatuses.nodes),
        closing: { ids: [], first: null },
        set: async (option) => void (await mutate(mutations.setStatus, { id: issue.source_id, value: option.id })),
      };
      const items = projectItems.nodes.flatMap(({ id: item, project, fieldValueByName: value }): StatusPlace[] => {
        const { field } = project;
        if (project.closed || field === null) return [];
        return [
          {
            project: { id: project.id, name: project.title },
            name: `the GitHub Project "${project.title}"`,
            option: value !== null && "optionId" in value ? { id: value.optionId, name: value.name } : null,
            options: field.options,
            closing: { ids: [], first: null },
            set: async (option) => void (await mutate(mutations.setProjectStatus, { project: project.id, item, field: field.id, option: option.id })),
          },
        ];
      });
      return [own, ...items];
    },
    async made(source, value, sentAt) {
      // Telemetry records the ID that GitHub gives as soon as the create returns.
      if (value.id !== null) return [value.id];
      if (sentAt === null) return [];
      const { login } = (await github.graphql("query { viewer { login } }", {}, viewer)).viewer;
      const since = sentAt - clockMargin;
      const found: { id: string; at: number }[] = [];
      // The Issues come newest first, so the read ends at the first page that reaches an Issue from before the margin.
      for (let after: string | null = null; ; ) {
        const page: z.output<typeof newestIssues>["repository"]["issues"] = (await github.graphql(newest, { ...ownerAndName(source), login, after }, newestIssues)).repository.issues;
        const recent = page.nodes.filter((node) => Date.parse(node.createdAt) >= since);
        found.push(...recent.filter((node) => node.title === value.title && node.body === value.body).map((node) => ({ id: node.id, at: Date.parse(node.createdAt) })));
        if (recent.length < page.nodes.length || !page.pageInfo.hasNextPage) break;
        after = page.pageInfo.endCursor;
      }
      // The Issue closest after the send time is the likeliest one. An Issue before the send time is one only because the clocks differ.
      const rank = ({ at }: { at: number }) => [Number(at < sentAt), Math.abs(at - sentAt)] as const;
      return found.toSorted((a, b) => rank(a)[0] - rank(b)[0] || rank(a)[1] - rank(b)[1]).map(({ id }) => id);
    },
    async create(source, value) {
      const { repository } = await github.graphql("query ($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { id } }", ownerAndName(source), repositoryId);
      const variables = {
        repository: repository.id,
        title: value.title,
        body: value.body,
        assignees: value.assignees.map(({ id }) => id),
        labels: value.labels.map(({ id }) => id),
        milestone: value.milestone?.id ?? null,
        projects: value.projects.map(({ id }) => id),
      };
      return (await github.graphql(mutations.create, variables, created)).createIssue.issue.id;
    },
    async links({ kind, id }) {
      const linkOf = (each: z.output<typeof linked>, as: TrackerLink["kind"]): TrackerLink => ({ kind: as, id: each.id, key: `#${each.number}`, source: each.repository.nameWithOwner, open: each.state === "OPEN" });
      const notFound = { nullWhenNotFound: true };
      try {
        if (kind === "project") {
          const items = await allPages(async (after) => found((await github.graphql(linksPage("ProjectV2", "items", `content { ... on Issue { ${linkedFields} } }`), { id, after }, itemPage, notFound)).node).links);
          return items.flatMap(({ content }) => (content === null ? [] : [linkOf(content, "member")]));
        }
        const { parent } = found((await github.graphql(issueHead, { id }, foundIssue, notFound)).node);
        const issues = async (connection: string, as: TrackerLink["kind"]) =>
          (await allPages(async (after) => found((await github.graphql(linksPage("Issue", connection, linkedFields), { id, after }, issuePage, notFound)).node).links)).map((each) => linkOf(each, as));
        return [...(await issues("blockedBy", "blocker")), ...(await issues("blocking", "blocking")), ...(parent === null ? [] : [linkOf(parent, "parent")]), ...(await issues("subIssues", "child"))];
      } catch (error) {
        if (error instanceof Gone) return null;
        throw error;
      }
    },
    async remove({ kind, id }) {
      await mutate(kind === "issue" ? mutations.deleteIssue : mutations.deleteProject, { id });
    },
  };
}
