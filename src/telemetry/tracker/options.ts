import type { Database } from "bun:sqlite";
import { z } from "zod";
import type { Config } from "../../core/config/load.ts";
import type { TrackerName } from "../../core/config/user-file.ts";
import { readOptions, type Team, type TrackerOption } from "../../core/sync/values.ts";
import { type GitHub, GitHubError, ownerAndName } from "../github.ts";
import type { FailedRead } from "../process/background.ts";
import { type Linear, LinearRequestError } from "./linear.ts";
import { githubPhases, linearType, planningStatus, settable } from "./phases.ts";
import { statusField } from "./statuses.ts";
import { allPages, pageInfo } from "./tracker.ts";

// The values that a user can pick for an Issue of a source, as each Tracker gives them. The GitHub fields come from
// https://docs.github.com/en/graphql/reference/objects#repository, and the Linear fields from the schema of the Linear SDK.

/** A connection that gives options: the arguments of its first page, and the fields of each node. */
type Connection = { args: string; fields: string };

/** The selection of the connection, with the cursor `$after` for a page after the first. */
function selection(name: string, { args, fields }: Connection, after: boolean): string {
  return `${name}(${args}${after ? ", after: $after" : ""}) { pageInfo { hasNextPage endCursor } nodes { ${fields} } }`;
}

/** Each connection of a repository that gives options. */
const githubConnections = {
  labels: { args: "first: 100", fields: "id name" },
  assignableUsers: { args: "first: 100", fields: "id login" },
  milestones: { args: "first: 100, states: [OPEN]", fields: "id title" },
  planningStatuses: { args: "first: 100", fields: planningStatus.query },
  projectsV2: { args: "first: 20", fields: `id title closed ${statusField.query}` },
};
type GitHubConnection = keyof typeof githubConnections;

/** The first page of each connection in one request. */
const githubQuery = `query ($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) { ${(Object.keys(githubConnections) as GitHubConnection[]).map((name) => selection(name, githubConnections[name], false)).join(" ")} }
}`;

/** A page after the first of one connection, under the alias `connection`. */
const githubPage = (name: GitHubConnection) =>
  `query ($owner: String!, $name: String!, $after: String) { repository(owner: $owner, name: $name) { connection: ${selection(name, githubConnections[name], true)} } }`;

const named = z.object({ id: z.string(), name: z.string() });
const page = <T extends z.ZodType>(node: T) => z.object({ pageInfo, nodes: z.array(node) });

const githubNodes = {
  labels: named,
  assignableUsers: z.object({ id: z.string(), login: z.string() }),
  milestones: z.object({ id: z.string(), title: z.string() }),
  planningStatuses: planningStatus.shape,
  /** GitHub answers NOT_FOUND, and gives null, for the field of a Project with no field Status. */
  projectsV2: z.object({ id: z.string(), title: z.string(), closed: z.boolean(), field: statusField.shape.nullable() }),
};

const githubOptions = z.object({
  repository: z.object({
    labels: page(githubNodes.labels),
    assignableUsers: page(githubNodes.assignableUsers),
    milestones: page(githubNodes.milestones),
    planningStatuses: page(githubNodes.planningStatuses),
    projectsV2: page(githubNodes.projectsV2),
  }),
});

/** The Projects that the team can reach. The Projects and the parents of the milestones come from this one filter. */
const teamProjects = "{ accessibleTeams: { some: { key: { eq: $team } } } }";

// Linear refuses a query whose complexity is above 10,000 (https://linear.app/developers/rate-limiting), and a connection
// multiplies the complexity of its nodes by its argument `first`. So the only nested connections are those of the one team, and
// the Projects and their milestones are two connections at the root, each with the filter of the team.
// A label with no team is a label of the workspace, which each team has. A label group is not a label that an Issue takes.
/** Each connection that gives the options of a team: whether it is a connection of the team or of the root, the arguments of its first page, and the fields of each node. */
const linearConnections = {
  issueLabels: { ofTeam: false, args: "first: 250, filter: { isGroup: { eq: false }, or: [{ team: { key: { eq: $team } } }, { team: { null: true } }] }", fields: "id name" },
  members: { ofTeam: true, args: "first: 250, filter: { active: { eq: true } }", fields: "id name" },
  projects: { ofTeam: false, args: `first: 250, filter: ${teamProjects}`, fields: "id name" },
  projectMilestones: { ofTeam: false, args: `first: 250, filter: { project: ${teamProjects} }`, fields: "id name project { id }" },
  states: { ofTeam: true, args: "first: 250", fields: "id name type position" },
  gitAutomationStates: { ofTeam: true, args: "first: 250", fields: "event targetBranch { id } state { id }" },
};
type LinearConnection = keyof typeof linearConnections;

const linearNodes = {
  issueLabels: named,
  members: named,
  projects: named,
  projectMilestones: named.extend({ project: z.object({ id: z.string() }) }),
  states: named.extend({ type: linearType, position: z.number() }),
  /** A rule of the Git automation of the team: the state that Linear gives an Issue at an event of its PR. A rule with a target branch is only for the PRs to that branch. */
  gitAutomationStates: z.object({ event: z.string(), targetBranch: z.object({ id: z.string() }).nullable(), state: z.object({ id: z.string() }).nullable() }),
};

/** The estimate settings of a team, which are fields of the team and no connection, so they add no complexity. */
const estimation = { issueEstimationType: z.enum(["notUsed", "exponential", "fibonacci", "linear", "tShirt"]), issueEstimationAllowZero: z.boolean(), issueEstimationExtended: z.boolean() };
type Estimation = z.output<z.ZodObject<typeof estimation>>;

const numbered = (numbers: number[]) => numbers.map((number) => ({ id: String(number), name: String(number) }));

/** Each number of the Fibonacci scale with its T-shirt size, which Linear stores as that number (https://linear.app/docs/issue-property, section Estimates). */
const sizes = [[1, "XS"], [2, "S"], [3, "M"], [5, "L"], [8, "XL"], [13, "XXL"], [21, "XXXL"]] as const;

/**
 * The values of each estimate scale of Linear, each with the number that Linear stores as its ID and its label as its name: the five
 * values of the scale and then the two that the extended scale adds.
 */
const scales = {
  exponential: numbered([1, 2, 4, 8, 16, 32, 64]),
  fibonacci: numbered(sizes.map(([number]) => number)),
  linear: numbered([1, 2, 3, 4, 5, 6, 7]),
  tShirt: sizes.map(([number, name]) => ({ id: String(number), name })),
};

/**
 * The values of the estimate scale of a team, in order: none for a team with estimates off, and the zero first when the team allows it.
 * Linear documents no label of the zero of a T-shirt scale, so it is `0` on each scale.
 */
function estimateOptions({ issueEstimationType: type, issueEstimationAllowZero: zero, issueEstimationExtended: extended }: Estimation): TrackerOption[] {
  if (type === "notUsed") return [];
  return [...(zero ? numbered([0]) : []), ...scales[type].slice(0, extended ? undefined : 5)].map((value) => option("estimate", value));
}

/** The selections in the one team with the key. */
const teamSelection = (selections: string) => `teams(first: 1, filter: { key: { eq: $team } }) { nodes { ${selections} } }`;
/** One team has the key, so a key that no team has does not fit the shape. */
const teamShape = <T extends z.ZodType>(team: T) => z.object({ teams: z.object({ nodes: z.tuple([team]) }) });

/** The first page of each connection of the team, or of each connection at the root. */
const linearSelections = (ofTeam: boolean) =>
  (Object.keys(linearConnections) as LinearConnection[])
    .filter((name) => linearConnections[name].ofTeam === ofTeam)
    .map((name) => selection(name, linearConnections[name], false))
    .join(" ");

/** The first page of each connection in one request. */
const linearQuery = `query ($team: String!) {
  ${teamSelection(`${Object.keys(estimation).join(" ")} ${linearSelections(true)}`)}
  ${linearSelections(false)}
}`;

const linearOptions = teamShape(z.object({ ...estimation, members: page(linearNodes.members), states: page(linearNodes.states), gitAutomationStates: page(linearNodes.gitAutomationStates) })).extend({
  issueLabels: page(linearNodes.issueLabels),
  projects: page(linearNodes.projects),
  projectMilestones: page(linearNodes.projectMilestones),
});

/** A page of the teams of the workspace. Linear gives each team that the sign-in can see, and no archived team. */
const teamsPage = "query ($after: String) { teams(first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes { id key name } } }";
const teamsShape = z.object({ teams: page(z.object({ id: z.string(), key: z.string(), name: z.string() })) });

/** A page after the first of one connection, under the alias `connection`. */
async function linearPage<T extends z.ZodType>(linear: Linear, team: string, name: LinearConnection, node: T, after: string) {
  const { ofTeam } = linearConnections[name];
  const connection = `connection: ${selection(name, linearConnections[name], true)}`;
  const query = `query ($team: String!, $after: String) { ${ofTeam ? teamSelection(connection) : connection} }`;
  const shape = z.object({ connection: page(node) });
  if (ofTeam) return (await linear.graphql(query, { team, after }, teamShape(shape))).teams.nodes[0].connection;
  return (await linear.graphql(query, { team, after }, shape)).connection;
}

type Page<T> = { pageInfo: z.output<typeof pageInfo>; nodes: T[] };

/** Each node of a connection: the first page, which the read of all the connections gave, and then each page after it. */
function allNodes<T>(first: Page<T>, next: (after: string) => Promise<Page<T>>): Promise<T[]> {
  return allPages((after) => (after === null ? Promise.resolve(first) : next(after)));
}

/** An option of the kind with no parent. */
function option(kind: TrackerOption["kind"], { id, name }: { id: string; name: string }): TrackerOption {
  return { kind, parent: null, id, name };
}

/** The options of the statuses that an Issue itself can have, with the mark on the status with the ID `start`, if the source has one that a start sets. */
function statusOptions(statuses: { id: string; name: string }[], start: string | undefined): TrackerOption[] {
  return statuses.map((status) => (status.id === start ? { ...option("status", status), start: true } : option("status", status)));
}

/** A Linear team as the read of the teams gives it. */
type TrackerTeam = Omit<Team, "repo">;

/** Reads the options of a source of each Tracker, a GitHub repository or the key of a Linear team, and the teams of the Linear workspace. */
type OptionReads = Record<TrackerName, (source: string) => Promise<TrackerOption[]>> & { teams: () => Promise<TrackerTeam[]> };

/**
 * The options of a source of each Tracker, in the order of the Tracker. A GitHub repository gives its labels, the people that can be
 * assigned, its open milestones, its open linked Projects, its issue statuses as `settable` gives them, and the Status options of each
 * Project. A Linear team gives its labels with the labels of the workspace, its active members, the Projects that it can reach, the
 * milestones of each, its workflow states, and the values of its estimate scale. The teams of the Linear workspace are each team that a
 * Linear Issue can move to. The status that a start sets is the first started issue status of a GitHub repository, and in a Linear team, the
 * state of its Git automation for the event `start` with no target branch, so a team with no such rule has none.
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
      const statuses = await allNodes(repository.planningStatuses, next("planningStatuses", githubNodes.planningStatuses));
      return [
        ...(await allNodes(repository.labels, next("labels", githubNodes.labels))).map((label) => option("label", label)),
        ...(await allNodes(repository.assignableUsers, next("assignableUsers", githubNodes.assignableUsers))).map(({ id, login }) => option("person", { id, name: login })),
        ...(await allNodes(repository.milestones, next("milestones", githubNodes.milestones))).map(({ id, title }) => option("milestone", { id, name: title })),
        ...projects.map(({ id, title }) => option("project", { id, name: title })),
        ...statusOptions(settable(statuses), statuses.find(({ category }) => githubPhases[category.key] === "started")?.id),
        ...projects.flatMap(({ id, field }) => (field?.options ?? []).map((status): TrackerOption => ({ kind: "status", parent: id, ...status }))),
      ];
    },
    async linear(team) {
      const first = await linear.graphql(linearQuery, { team }, linearOptions);
      const [ofTeam] = first.teams.nodes;
      const next =
        <T extends z.ZodType>(name: LinearConnection, node: T) =>
        (after: string) =>
          linearPage(linear, team, name, node, after);
      const labels = await allNodes(first.issueLabels, next("issueLabels", linearNodes.issueLabels));
      const members = await allNodes(ofTeam.members, next("members", linearNodes.members));
      const projects = await allNodes(first.projects, next("projects", linearNodes.projects));
      const milestones = await allNodes(first.projectMilestones, next("projectMilestones", linearNodes.projectMilestones));
      const ordered = (await allNodes(ofTeam.states, next("states", linearNodes.states))).toSorted((a, b) => linearType.options.indexOf(a.type) - linearType.options.indexOf(b.type) || a.position - b.position);
      const rules = await allNodes(ofTeam.gitAutomationStates, next("gitAutomationStates", linearNodes.gitAutomationStates));
      return [
        ...labels.map((label) => option("label", label)),
        ...members.map((member) => option("person", member)),
        ...projects.map((project) => option("project", project)),
        ...milestones.map(({ id, name, project }): TrackerOption => ({ kind: "milestone", parent: project.id, id, name })),
        ...statusOptions(ordered, rules.find(({ event, targetBranch }) => event === "start" && targetBranch === null)?.state?.id),
        ...estimateOptions(ofTeam),
      ];
    },
    async teams() {
      return (await allPages(async (after) => (await linear.graphql(teamsPage, { after }, teamsShape)).teams)).toSorted((a, b) => a.key.localeCompare(b.key, "en"));
    },
  };
}

/**
 * Reads the teams of the Linear workspace, and replaces the stored teams in one transaction when they changed. A failed read keeps them,
 * and goes to `failed` as a failed read of the options of each Linear team of `sources`, whose Issues offer the teams.
 */
async function pollTeams(db: Database, reads: OptionReads, sources: readonly string[], failed: (failure: FailedRead) => void): Promise<void> {
  let teams: TrackerTeam[];
  try {
    teams = await reads.teams();
  } catch (error) {
    if (!(error instanceof LinearRequestError)) throw error;
    for (const source of sources) failed({ tracker: "linear", source, read: "options", error });
    return;
  }
  db.transaction(() => {
    const stored = db.query<TrackerTeam, []>("SELECT source_id AS id, source AS key, name FROM option WHERE tracker = 'linear' AND kind = 'team' ORDER BY id").all();
    if (Bun.deepEquals(stored, teams)) return;
    db.run("DELETE FROM option WHERE tracker = 'linear' AND kind = 'team'");
    const insert = db.query<never, [string, string, string]>("INSERT INTO option (tracker, source, kind, parent, source_id, name) VALUES ('linear', ?, 'team', NULL, ?, ?)");
    for (const { id, key, name } of teams) insert.run(key, id, name);
  }).immediate();
}

/**
 * Reads the options of each source of each Repo, and replaces the stored options of each source whose read gave them and changed, in
 * one transaction, so the board and the CLI offer them with no network call. With a Linear team in a Repo, it reads the teams of the
 * Linear workspace too, once, as `pollTeams` does. A source whose read fails keeps its options, and a GitHubError or a LinearRequestError
 * goes to `failed`. RateLimited of GitHub stops the poll.
 */
export async function pollOptions(db: Database, reads: OptionReads, repos: Pick<Config["repos"][number], "github" | "linear">[], failed: (failure: FailedRead) => void): Promise<void> {
  for (const tracker of ["github", "linear"] as const) {
    const sources = new Map(repos.flatMap((repo) => repo[tracker]).map((source) => [source.toLowerCase(), source]));
    for (const source of sources.values()) {
      let options: TrackerOption[];
      try {
        options = await reads[tracker](source);
      } catch (error) {
        if (!(error instanceof GitHubError || error instanceof LinearRequestError)) throw error;
        failed({ tracker, source, read: "options", error });
        continue;
      }
      db.transaction(() => {
        if (Bun.deepEquals(readOptions(db, tracker, source), options)) return;
        db.run("DELETE FROM option WHERE tracker = ? AND source = ? AND kind <> 'team'", [tracker, source]);
        const insert = db.query<never, [TrackerName, string, string, string | null, string, string, number]>(
          "INSERT INTO option (tracker, source, kind, parent, source_id, name, start) VALUES (?, ?, ?, ?, ?, ?, ?)",
        );
        for (const { kind, parent, id, name, start = false } of options) insert.run(tracker, source, kind, parent, id, name, Number(start));
      }).immediate();
    }
    if (tracker === "linear" && sources.size > 0) await pollTeams(db, reads, [...sources.values()], failed);
  }
}
