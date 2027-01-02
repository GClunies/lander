// Records the responses that telemetry reads for the Issues of one source, as a fixture for the tests:
//
//   bun run record:issues github <owner/name>
//   bun run record:issues linear <team>
//
// It records the open Issues of the source, the Issues as they are now that block an open Issue and are closed, so
// that a test can show a blocker open at an earlier time, and the options of the source. For GitHub, it also records the
// responses of each PR that closes one of these Issues. The recording keeps each response as its shape parsed it. Linear
// data of the user is private, so a Linear recording has neutral text in place of each title, body, label name, name of
// a person, Project name, milestone name, and Linear URL, and made-up values in place of each UUID, Issue ID, and PR link.
import { z } from "zod";
import { openDatabase } from "../src/core/database.ts";
import { connectGitHub, ghToken, type GitHub } from "../src/telemetry/github.ts";
import { githubIssues } from "../src/telemetry/tracker/github-issues.ts";
import { connectLinear, type Linear, linearToken } from "../src/telemetry/tracker/linear.ts";
import { linearIssues } from "../src/telemetry/tracker/linear-issues.ts";
import { connectOptionReads } from "../src/telemetry/tracker/options.ts";
import { linkPullRequest } from "../src/telemetry/pull-request/pull-request.ts";
import { pseudonyms } from "./pseudonyms.ts";

const [tracker, source] = Bun.argv.slice(2);
if ((tracker !== "github" && tracker !== "linear") || source === undefined) {
  console.error("Usage: bun run record:issues github <owner/name>, or bun run record:issues linear <team>");
  process.exit(2);
}

const recording: Record<string, unknown> = {};
const github = connectGitHub(ghToken, fetch, Date.now);
const linear = connectLinear(linearToken, Date.now);
const recordingGitHub: GitHub = {
  ...github,
  async get(path, shape) {
    const body = await github.get(path, shape);
    recording[`GET ${path}`] = body;
    return body;
  },
  async graphql(query, variables, shape, options) {
    const data = await github.graphql(query, variables, shape, options);
    recording[`POST /graphql ${JSON.stringify(variables)}`] = { data };
    return data;
  },
};
const recordingLinear: Linear = {
  async graphql(query, variables, shape) {
    const data = await linear.graphql(query, variables, shape);
    recording[`POST /graphql ${JSON.stringify(variables)}`] = { data };
    return data;
  },
};

const reads = tracker === "github" ? githubIssues(recordingGitHub) : linearIssues(recordingLinear);
const open = await reads.open(source);
const openIds = new Set(open.map((issue) => issue.source_id));
const closedBlockers = [...new Set(open.flatMap((issue) => issue.blockers))].filter((id) => !openIds.has(id));
const blockers = closedBlockers.length === 0 ? [] : [...(await reads.current(closedBlockers)).values()].flatMap((answer) => (answer === null ? [] : [answer.issue]));
await connectOptionReads(recordingGitHub, recordingLinear)[tracker](source);

if (tracker === "github") {
  // The read of a PR writes its row, so each PR goes to a request in a database in memory.
  const db = openDatabase(":memory:");
  db.run("INSERT INTO repo (id, name) VALUES (1, 'recording')");
  db.run("INSERT INTO agent (id, repo_id, harness) VALUES (1, 1, 'recording')");
  db.run("INSERT INTO work (id, agent_id, request) VALUES (1, 1, 'recording')");
  for (const ref of [...open, ...blockers].flatMap((issue) => issue.pullRequests)) await linkPullRequest(db, recordingGitHub, Date.now, () => 1, ref);
}

const projects = new Map<string, number>();
const people = new Map<string, number>();
const milestones = new Map<string, number>();
const labelNames = new Map<string, number>();
const named = z.object({ id: z.string(), name: z.string() });
const nodes = <T extends z.ZodType>(node: T) => z.object({ nodes: z.array(node) });
const project = named.loose();

/** The number of a value in the order of its first use, from 1, so one value always gets the same number. */
function numberOf(numbers: Map<string, number>, value: string): number {
  const number = numbers.get(value) ?? numbers.size + 1;
  numbers.set(value, number);
  return number;
}

const label = ({ id, name }: z.output<typeof named>) => ({ id, name: `Label ${numberOf(labelNames, name)}` });
const person = ({ id }: z.output<typeof named>) => ({ id, name: `Person ${numberOf(people, id)}` });
const milestone = ({ id }: z.output<typeof named>) => ({ id, name: `Milestone ${numberOf(milestones, id)}` });
/** A Project with a neutral name, and a neutral URL when it has one. */
function neutralProject(value: z.output<typeof project>) {
  const number = numberOf(projects, value.id);
  return { ...value, name: `Project ${number}`, ...("url" in value ? { url: `https://linear.app/acme/project/project-${number}` } : {}) };
}

/**
 * A JSON replacer that puts neutral text in place of each title, body, label name, name of a person, Project name, milestone name, and
 * Linear URL, of each Issue and of the options of the team.
 */
function neutral(this: Record<string, unknown>, key: string, value: unknown) {
  if (typeof this.identifier === "string") {
    if (key === "title") return `Issue ${this.identifier}`;
    if (key === "description") return value === null ? null : "The body of the Issue.";
    if (key === "url") return `https://linear.app/acme/issue/${this.identifier}`;
    if (key === "labels") return { nodes: nodes(named).parse(value).nodes.map(label) };
    if (key === "assignee") return value === null ? null : person(named.parse(value));
    if (key === "projectMilestone") return value === null ? null : milestone(named.parse(value));
    if (key === "project") return value === null ? null : neutralProject(project.parse(value));
  }
  // A connection of the options keeps its page info.
  if (key === "issueLabels") {
    const page = nodes(named).loose().parse(value);
    return { ...page, nodes: page.nodes.map(label) };
  }
  if (key === "members") {
    const page = nodes(named).loose().parse(value);
    return { ...page, nodes: page.nodes.map(person) };
  }
  if (key === "projects") {
    const page = nodes(project.extend({ projectMilestones: nodes(named) })).loose().parse(value);
    return { ...page, nodes: page.nodes.map((each) => ({ ...neutralProject(each), projectMilestones: { nodes: each.projectMilestones.nodes.map(milestone) } })) };
  }
  return value;
}

const file = `tests/telemetry/recordings/${tracker}-${source.replace("/", "-")}-issues.json`;
const sorted = Object.fromEntries(Object.entries(recording).sort());
const text = JSON.stringify(sorted, tracker === "linear" ? neutral : undefined, 2);
await Bun.write(file, `${tracker === "linear" ? pseudonyms(text, source) : text}\n`);
console.log(`Recorded ${Object.keys(recording).length} responses in ${file}.`);
