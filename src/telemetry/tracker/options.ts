import type { Database } from "bun:sqlite";
import { z } from "zod";
import type { Config } from "../../core/config/load.ts";
import type { TrackerName } from "../../core/config/user-file.ts";
import { readOptions, type TrackerOption } from "../../core/sync/values.ts";
import { type GitHub, GitHubError, ownerAndName } from "../github.ts";
import { type Linear, LinearRequestError } from "./linear.ts";
import { statusField } from "./statuses.ts";
import { allPages, pageInfo } from "./tracker.ts";

// The values that a user can pick for an Issue of a source, as each Tracker gives them. The GitHub fields come from
// https://docs.github.com/en/graphql/reference/objects#repository, and the Linear fields from the schema of the Linear SDK.

/** A connection of a repository that gives options: its name, the arguments of its first page, and the fields of each node. */
const githubConnections = {
  labels: { args: "first: 100", fields: "id name" },
  assignableUsers: { args: "first: 100", fields: "id login" },
  milestones: { args: "first: 100, states: [OPEN]", fields: "id title" },
  projectsV2: { args: "first: 20", fields: `id title closed ${statusField.query}` },
};
type GitHubConnection = keyof typeof githubConnections;

/** The selection of the connection, with the cursor `$after` for a page after the first. */
function githubSelection(name: GitHubConnection, after: boolean): string {
  const { args, fields } = githubConnections[name];
  return `${name}(${args}${after ? ", after: $after" : ""}) { pageInfo { hasNextPage endCursor } nodes { ${fields} } }`;
}

/** The first page of each connection in one request. */
const githubQuery = `query ($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) { ${(Object.keys(githubConnections) as GitHubConnection[]).map((name) => githubSelection(name, false)).join(" ")} }
}`;

/** A page after the first of one connection, under the alias `connection`. */
const githubPage = (name: GitHubConnection) =>
  `query ($owner: String!, $name: String!, $after: String) { repository(owner: $owner, name: $name) { connection: ${githubSelection(name, true)} } }`;

const named = z.object({ id: z.string(), name: z.string() });
const page = <T extends z.ZodType>(node: T) => z.object({ pageInfo, nodes: z.array(node) });

const githubNodes = {
  labels: named,
  assignableUsers: z.object({ id: z.string(), login: z.string() }),
  milestones: z.object({ id: z.string(), title: z.string() }),
  /** GitHub answers NOT_FOUND, and gives null, for the field of a Project with no field Status. */
  projectsV2: z.object({ id: z.string(), title: z.string(), closed: z.boolean(), field: statusField.shape.nullable() }),
};

const githubOptions = z.object({
  repository: z.object({ labels: page(githubNodes.labels), assignableUsers: page(githubNodes.assignableUsers), milestones: page(githubNodes.milestones), projectsV2: page(githubNodes.projectsV2) }),
});

// A label with no team is a label of the workspace, which each team has. A label group is not a label that an Issue takes.
const linearConnections = {
  members: { args: "first: 250, filter: { active: { eq: true } }", fields: "id name" },
  projects: { args: "first: 100", fields: "id name projectMilestones(first: 250) { nodes { id name } }" },
  issueLabels: { args: "first: 250, filter: { isGroup: { eq: false }, or: [{ team: { key: { eq: $team } } }, { team: { null: true } }] }", fields: "id name" },
};
type LinearConnection = keyof typeof linearConnections;

/** The selection of the connection, with the cursor `$after` for a page after the first. */
function linearSelection(name: LinearConnection, after: boolean): string {
  const { args, fields } = linearConnections[name];
  return `${name}(${args}${after ? ", after: $after" : ""}) { pageInfo { hasNextPage endCursor } nodes { ${fields} } }`;
}

/** The first page of each connection in one request. */
const linearQuery = `query ($team: String!) {
  teams(filter: { key: { eq: $team } }) { nodes { ${linearSelection("members", false)} ${linearSelection("projects", false)} states(first: 250) { nodes { id name type position } } } }
  ${linearSelection("issueLabels", false)}
}`;

/** A page after the first of a connection of the team, or of the labels, under the alias `connection`. */
const linearTeamPage = (name: "members" | "projects") => `query ($team: String!, $after: String) { teams(filter: { key: { eq: $team } }) { nodes { connection: ${linearSelection(name, true)} } } }`;
const linearLabelPage = `query ($team: String!, $after: String) { connection: ${linearSelection("issueLabels", true)} }`;

/** The order of the types of workflow state in Linear, from the start of the work to its end. */
const stateTypes = ["triage", "backlog", "unstarted", "started", "completed", "canceled", "duplicate"] as const;

const linearProject = named.extend({ projectMilestones: z.object({ nodes: z.array(named) }) });
const linearOptions = z.object({
  /** One team has the key, so a key that no team has does not fit the shape. */
  teams: z.object({
    nodes: z.tuple([
      z.object({
        members: page(named),
        projects: page(linearProject),
        states: z.object({ nodes: z.array(named.extend({ type: z.enum(stateTypes), position: z.number() })) }),
      }),
    ]),
  }),
  issueLabels: page(named),
});

type Page<T> = { pageInfo: z.output<typeof pageInfo>; nodes: T[] };

/** Each node of a connection: the first page, which the read of all the connections gave, and then each page after it. */
function allNodes<T>(first: Page<T>, next: (after: string) => Promise<Page<T>>): Promise<T[]> {
  return allPages((after) => (after === null ? Promise.resolve(first) : next(after)));
}

/** An option of the kind with no parent. */
function option(kind: TrackerOption["kind"], { id, name }: { id: string; name: string }): TrackerOption {
  return { kind, parent: null, id, name };
}

/** Reads the options of a source of each Tracker: a GitHub repository, or the key of a Linear team. */
type OptionReads = Record<TrackerName, (source: string) => Promise<TrackerOption[]>>;

/**
 * The options of a source of each Tracker, in the order of the Tracker. A GitHub repository gives its labels, the people that can be
 * assigned, its open milestones, its open linked Projects, and the Status options of each. A Linear team gives its labels with the
 * labels of the workspace, its active members, its Projects with the milestones of each, and its workflow states.
 */
export function connectOptionReads(github: GitHub, linear: Linear): OptionReads {
  return {
    async github(source) {
      const variables = ownerAndName(source);
      const { repository } = await github.graphql(githubQuery, variables, githubOptions, { nullWhenNotFound: true });
      const next =
        <T extends z.ZodType>(name: GitHubConnection, node: T) =>
        async (after: string) =>
          (await github.graphql(githubPage(name), { ...variables, after }, z.object({ repository: z.object({ connection: page(node) }) }), { nullWhenNotFound: true })).repository.connection;
      const projects = (await allNodes(repository.projectsV2, next("projectsV2", githubNodes.projectsV2))).filter(({ closed }) => !closed);
      return [
        ...(await allNodes(repository.labels, next("labels", githubNodes.labels))).map((label) => option("label", label)),
        ...(await allNodes(repository.assignableUsers, next("assignableUsers", githubNodes.assignableUsers))).map(({ id, login }) => option("person", { id, name: login })),
        ...(await allNodes(repository.milestones, next("milestones", githubNodes.milestones))).map(({ id, title }) => option("milestone", { id, name: title })),
        ...projects.map(({ id, title }) => option("project", { id, name: title })),
        ...projects.flatMap(({ id, field }) => (field?.options ?? []).map((status): TrackerOption => ({ kind: "status", parent: id, ...status }))),
      ];
    },
    async linear(team) {
      const { teams, issueLabels } = await linear.graphql(linearQuery, { team }, linearOptions);
      const [first] = teams.nodes;
      const teamPage =
        <T extends z.ZodType>(name: "members" | "projects", node: T) =>
        async (after: string) =>
          (await linear.graphql(linearTeamPage(name), { team, after }, z.object({ teams: z.object({ nodes: z.tuple([z.object({ connection: page(node) })]) }) }))).teams.nodes[0].connection;
      const members = await allNodes(first.members, teamPage("members", named));
      const projects = await allNodes(first.projects, teamPage("projects", linearProject));
      const labels = await allNodes(issueLabels, async (after) => (await linear.graphql(linearLabelPage, { team, after }, z.object({ connection: page(named) }))).connection);
      const ordered = first.states.nodes.toSorted((a, b) => stateTypes.indexOf(a.type) - stateTypes.indexOf(b.type) || a.position - b.position);
      return [
        ...labels.map((label) => option("label", label)),
        ...members.map((member) => option("person", member)),
        ...projects.map((project) => option("project", project)),
        ...projects.flatMap(({ id, projectMilestones }) => projectMilestones.nodes.map((milestone): TrackerOption => ({ kind: "milestone", parent: id, ...milestone }))),
        ...ordered.map((state) => option("status", state)),
      ];
    },
  };
}

/**
 * Reads the options of each source of each Repo, and replaces the stored options of each source whose read gave them and changed, in
 * one transaction, so the board and the CLI offer them with no network call. A source whose read fails keeps its options, and a
 * GitHubError or a LinearRequestError gives a warning. RateLimited of GitHub stops the poll.
 */
export async function pollOptions(db: Database, reads: OptionReads, repos: Pick<Config["repos"][number], "github" | "linear">[], warn: (message: string) => void): Promise<void> {
  for (const tracker of ["github", "linear"] as const) {
    const sources = new Map(repos.flatMap((repo) => repo[tracker]).map((source) => [source.toLowerCase(), source]));
    for (const source of sources.values()) {
      let options: TrackerOption[];
      try {
        options = await reads[tracker](source);
      } catch (error) {
        if (!(error instanceof GitHubError || error instanceof LinearRequestError)) throw error;
        warn(error.message);
        continue;
      }
      db.transaction(() => {
        if (Bun.deepEquals(readOptions(db, tracker, source), options)) return;
        db.run("DELETE FROM option WHERE tracker = ? AND source = ?", [tracker, source]);
        const insert = db.query<never, [TrackerName, string, string, string | null, string, string]>(
          "INSERT INTO option (tracker, source, kind, parent, source_id, name) VALUES (?, ?, ?, ?, ?, ?)",
        );
        for (const { kind, parent, id, name } of options) insert.run(tracker, source, kind, parent, id, name);
      }).immediate();
    }
  }
}
