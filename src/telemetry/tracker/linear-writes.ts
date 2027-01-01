import { z } from "zod";
import type { Linear } from "./linear.ts";
import { linearIssues } from "./linear-issues.ts";
import { closedStates } from "./phases.ts";
import { type FieldChange, type TrackerLink, type Writer, WriteRefused } from "./send.ts";
import { allPages, pageInfo, type TrackerIssue } from "./tracker.ts";

// The mutations come from the schema of the Linear SDK. `issueUpdate` takes no expected value or version. A blocked-by link of an Issue
// is a relation "blocks" from the blocker to the Issue. `issueDelete` with no `permanentlyDelete` moves the Issue to the trash.

/** The update of one input field of the Issue `$id` to `$value` of the GraphQL type. */
function update(input: string, type: string): string {
  return `mutation ($id: String!, $value: ${type}) { issueUpdate(id: $id, input: { ${input}: $value }) { success } }`;
}

const updates = {
  state: update("stateId", "String!"),
  projects: update("projectId", "String"),
  assignees: update("assigneeId", "String"),
  milestone: update("projectMilestoneId", "String"),
  priority: update("priority", "Int!"),
  estimate: update("estimate", "Int"),
  due_date: update("dueDate", "TimelessDate"),
  parent: update("parentId", "String"),
  team: update("teamId", "String!"),
  addLabel: update("addedLabelIds", "[String!]!"),
  removeLabel: update("removedLabelIds", "[String!]!"),
};
const addBlocker = "mutation ($id: String!, $value: String!) { issueRelationCreate(input: { type: blocks, issueId: $value, relatedIssueId: $id }) { success } }";
const removeRelation = "mutation ($relation: String!) { issueRelationDelete(id: $relation) { success } }";
const removes = {
  issue: "mutation ($id: String!) { issueDelete(id: $id) { success } }",
  project: "mutation ($id: String!) { projectDelete(id: $id) { success } }",
};
const create = `mutation ($id: String!, $team: String!, $title: String!, $description: String!, $state: String, $assignee: String, $priority: Int, $dueDate: TimelessDate,
  $project: String, $milestone: String, $labels: [String!]!) { issueCreate(input: { id: $id, teamId: $team, title: $title, description: $description, stateId: $state,
  assigneeId: $assignee, priority: $priority, dueDate: $dueDate, projectId: $project, projectMilestoneId: $milestone, labelIds: $labels }) { success } }`;

/** The mutation that sets the text `$value` of `$id`, which gives whether Linear took it and the text that it stored, under the aliases `set`, `node`, and `text`. */
function textMutation(call: string, input: string, node: string): string {
  return `mutation ($id: String!, $value: String!) { set: ${call}(id: $id, input: { ${input}: $value }) { success node: ${node} { text: ${input} } } }`;
}

const textMutations = {
  issue: { title: textMutation("issueUpdate", "title", "issue"), body: textMutation("issueUpdate", "description", "issue") },
  project: { summary: textMutation("projectUpdate", "description", "project"), body: textMutation("projectUpdate", "content", "project") },
};

/** The answer of each mutation: whether Linear took it. */
const answered = z.record(z.string(), z.object({ success: z.boolean() }));
/** The answer of a text mutation. Linear gives null for the description of an Issue and the content of a Project when it has none. */
const textAnswered = z.object({ set: z.union([z.object({ success: z.literal(false) }), z.object({ success: z.literal(true), node: z.object({ text: z.string().nullable() }) })]) });

const state = z.object({ id: z.string(), name: z.string(), type: z.string(), position: z.number() });
const teamStates = "query ($id: String!) { issue(id: $id) { state { id name } team { key states(first: 100) { nodes { id name type position } } } } }";
const issueStates = z.object({ issue: z.object({ state: z.object({ id: z.string(), name: z.string() }), team: z.object({ key: z.string(), states: z.object({ nodes: z.array(state) }) }) }) });
const relations = "query ($id: String!) { issue(id: $id) { inverseRelations(first: 50) { nodes { id type issue { id } } } } }";
const inverse = z.object({ issue: z.object({ inverseRelations: z.object({ nodes: z.array(z.object({ id: z.string(), type: z.string(), issue: z.object({ id: z.string() }) })) }) }) });
const byId = "query ($id: ID!) { issues(includeArchived: true, filter: { id: { eq: $id } }) { nodes { id } } }";
const found = z.object({ issues: z.object({ nodes: z.array(z.object({ id: z.string() })) }) });
/** The fields of a linked Issue: its ID, its key, its state, and its team. */
const linkedFields = "id identifier state { type } team { key }";
// The read by ID gives an Issue or a Project in the trash too, with `trashed`, and no node for an ID that Linear does not have.
const heads = {
  issue: `query ($id: ID!) { found: issues(includeArchived: true, filter: { id: { eq: $id } }) { nodes { trashed parent { ${linkedFields} } } } }`,
  project: "query ($id: ID!) { found: projects(includeArchived: true, filter: { id: { eq: $id } }) { nodes { trashed } } }",
};
const linked = z.object({ id: z.string(), identifier: z.string(), state: z.object({ type: z.string() }), team: z.object({ key: z.string() }) });
const foundIssue = z.object({ found: z.object({ nodes: z.array(z.object({ trashed: z.boolean().nullable(), parent: linked.nullable() })) }) });
const foundProject = z.object({ found: z.object({ nodes: z.array(z.object({ trashed: z.boolean().nullable() })) }) });
/** A page of the connection of the Issue or the Project `$id`, with the fields of each node, under the aliases `node` and `links`. */
const linksPage = (type: "issue" | "project", connection: string, node: string) =>
  `query ($id: String!, $after: String) { node: ${type}(id: $id) { links: ${connection}(first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes { ${node} } } } }`;
const pageOf = <T extends z.ZodType>(node: T) => z.object({ node: z.object({ links: z.object({ pageInfo, nodes: z.array(node) }) }) });
const issuePage = pageOf(linked);
const relationPage = pageOf(z.object({ type: z.string(), linked }));
const team = "query ($key: String!) { teams(filter: { key: { eq: $key } }) { nodes { id states(first: 100) { nodes { id name } } } } }";
const teams = z.object({ teams: z.object({ nodes: z.array(z.object({ id: z.string(), states: z.object({ nodes: z.array(z.object({ id: z.string(), name: z.string() })) }) })) }) });

/** The variables of an update of the change, or undefined for a change that needs a read first or that Linear does not take. */
function updateOf(change: FieldChange): { query: string; value: string | number | string[] | null } | undefined {
  switch (change.field) {
    case "priority":
    case "due_date":
      return { query: updates[change.field], value: change.value };
    case "milestone":
      return { query: updates.milestone, value: change.value?.id ?? null };
    case "estimate":
      return { query: updates.estimate, value: change.value === null ? null : Number(change.value.id) };
    case "parent":
      return { query: updates.parent, value: change.value?.id ?? null };
    case "projects":
    case "assignees":
      return change.kind === "set" ? { query: updates[change.field], value: change.value?.id ?? null } : undefined;
    case "labels":
      return { query: change.kind === "add" ? updates.addLabel : updates.removeLabel, value: [change.value.id] };
    default:
      return undefined;
  }
}

/** The writes of Lander to Linear Issues. A source is the key of a Linear team. */
export function linearWriter(linear: Linear): Writer {
  async function mutate(query: string, variables: Record<string, string | number | string[] | null>): Promise<void> {
    const answer = await linear.graphql(query, variables, answered);
    if (Object.values(answer).some(({ success }) => !success)) throw new WriteRefused("Linear did not take the change.");
  }
  const statesOf = async (issue: TrackerIssue) => (await linear.graphql(teamStates, { id: issue.source_id }, issueStates)).issue;
  /** The team with the key, with its ID and its workflow states. A key that no team has is a refusal. */
  const teamOf = async (key: string) => {
    const [match] = (await linear.graphql(team, { key }, teams)).teams.nodes;
    if (match === undefined) throw new WriteRefused(`Linear has no team ${key}.`);
    return match;
  };

  /** Sends the change. A Linear Issue opens and closes only by its workflow state, which is its status. */
  async function send(issue: TrackerIssue, change: FieldChange): Promise<void> {
    const id = issue.source_id;
    const plain = updateOf(change);
    if (plain !== undefined) return mutate(plain.query, { id, value: plain.value });
    // Linear keeps the ID of the Issue on a move, gives it a key of the new team, and maps its workflow state to one of the same type.
    if (change.field === "team") return mutate(updates.team, { id, value: (await teamOf(change.value)).id });
    if (change.field === "blockers" && change.kind === "add") return mutate(addBlocker, { id, value: change.value.id });
    if (change.field === "blockers" && change.kind === "remove") {
      const blocker = change.value.id;
      const links = (await linear.graphql(relations, { id }, inverse)).issue.inverseRelations.nodes.filter((relation) => relation.type === "blocks" && relation.issue.id === blocker);
      for (const link of links) await mutate(removeRelation, { relation: link.id });
      return;
    }
    throw new WriteRefused(`A Linear Issue takes no ${change.kind} of ${change.field}.`);
  }

  const reads = linearIssues(linear);
  return {
    current: reads.current,
    projects: reads.projects,
    send,
    async setText(change) {
      const query = change.kind === "issue" ? textMutations.issue[change.field] : textMutations.project[change.field];
      const { set } = await linear.graphql(query, { id: change.id, value: change.value }, textAnswered);
      if (!set.success) throw new WriteRefused("Linear did not take the change.");
      return set.node.text ?? "";
    },
    async statuses(issue) {
      const { state: now, team } = await statesOf(issue);
      const done = team.states.nodes.filter(({ type }) => type === "completed").toSorted((a, b) => a.position - b.position);
      return [
        {
          project: null,
          name: `the Linear team ${team.key}`,
          option: now,
          options: team.states.nodes.map(({ id, name }) => ({ id, name })),
          closing: { ids: team.states.nodes.filter(({ type }) => closedStates.includes(type)).map(({ id }) => id), first: done[0] === undefined ? null : { id: done[0].id, name: done[0].name } },
          set: (option) => mutate(updates.state, { id: issue.source_id, value: option.id }),
        },
      ];
    },
    async made(_source, value) {
      return (await linear.graphql(byId, { id: value.id }, found)).issues.nodes.map(({ id }) => id);
    },
    async create(source, value) {
      // `addCreate` gives each Linear create the ID of its Issue.
      const { id } = value;
      if (id === null) throw new WriteRefused("A Linear create needs the ID of its Issue.");
      const match = await teamOf(source);
      const status = value.status === null ? undefined : match.states.nodes.find(({ name }) => name === value.status);
      if (status === undefined && value.status !== null) throw new WriteRefused(`The Linear team ${source} has no status "${value.status}".`);
      const variables = {
        id,
        team: match.id,
        title: value.title,
        description: value.body,
        state: status?.id ?? null,
        assignee: value.assignees[0]?.id ?? null,
        priority: value.priority,
        dueDate: value.due_date,
        project: value.projects[0]?.id ?? null,
        milestone: value.milestone?.id ?? null,
        labels: value.labels.map(({ id }) => id),
      };
      // A variable that is not given leaves its field of the input out, so Linear gives the field its default.
      await mutate(create, Object.fromEntries(Object.entries(variables).filter(([, given]) => given !== null)));
      return id;
    },
    async links({ kind, id }) {
      const linkOf = (each: z.output<typeof linked>, as: TrackerLink["kind"]): TrackerLink => ({ kind: as, id: each.id, key: each.identifier, source: each.team.key, open: !closedStates.includes(each.state.type) });
      const issues = async (connection: string, as: TrackerLink["kind"]) =>
        (await allPages(async (after) => (await linear.graphql(linksPage(kind, connection, linkedFields), { id, after }, issuePage)).node.links)).map((each) => linkOf(each, as));
      if (kind === "project") {
        const [project] = (await linear.graphql(heads.project, { id }, foundProject)).found.nodes;
        return project === undefined || project.trashed === true ? null : issues("issues", "member");
      }
      const [issue] = (await linear.graphql(heads.issue, { id }, foundIssue)).found.nodes;
      if (issue === undefined || issue.trashed === true) return null;
      // A relation "A blocks B" is a relation of A and an inverse relation of B.
      const blocks = async (connection: string, side: string, as: TrackerLink["kind"]) =>
        (await allPages(async (after) => (await linear.graphql(linksPage("issue", connection, `type linked: ${side} { ${linkedFields} }`), { id, after }, relationPage)).node.links))
          .filter(({ type }) => type === "blocks")
          .map(({ linked: each }) => linkOf(each, as));
      return [...(await blocks("inverseRelations", "issue", "blocker")), ...(await blocks("relations", "relatedIssue", "blocking")), ...(issue.parent === null ? [] : [linkOf(issue.parent, "parent")]), ...(await issues("children", "child"))];
    },
    async remove({ kind, id }) {
      await mutate(removes[kind], { id });
    },
  };
}
