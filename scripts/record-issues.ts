// Records the responses that telemetry reads for the Issues of one source, as a fixture for the tests:
//
//   bun run record:issues github <owner/name>
//   bun run record:issues linear <team>
//
// It records the open Issues of the source, and the Issues as they are now that block an open Issue and are closed, so
// that a test can show a blocker open at an earlier time. For GitHub, it also records the responses of each PR that
// closes one of these Issues. The recording keeps each response as its shape parsed it. Linear data of the user is
// private, so a Linear recording has neutral text in place of each title, body, label name, Project name, and Linear
// URL, and made-up values in place of each UUID, Issue ID, and PR link.
import { z } from "zod";
import { openDatabase } from "../src/core/database.ts";
import { connectGitHub, ghToken, type GitHub } from "../src/telemetry/github.ts";
import { githubIssues } from "../src/telemetry/tracker/github-issues.ts";
import { connectLinear, type Linear, linearToken } from "../src/telemetry/tracker/linear.ts";
import { linearIssues } from "../src/telemetry/tracker/linear-issues.ts";
import { linkPullRequest } from "../src/telemetry/pull-request.ts";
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

if (tracker === "github") {
  // The read of a PR writes its row, so each PR goes to a request in a database in memory.
  const db = openDatabase(":memory:");
  db.run("INSERT INTO repo (id, name) VALUES (1, 'recording')");
  db.run("INSERT INTO agent (id, repo_id, harness) VALUES (1, 1, 'recording')");
  db.run("INSERT INTO work (id, agent_id, request) VALUES (1, 1, 'recording')");
  for (const ref of [...open, ...blockers].flatMap((issue) => issue.pullRequests)) await linkPullRequest(db, recordingGitHub, Date.now, () => 1, ref);
}

const projects = new Map<string, number>();
const labelNames = new Map<string, number>();
const labels = z.object({ nodes: z.array(z.object({ name: z.string() })) });

/** The number of a value in the order of its first use, from 1, so one value always gets the same number. */
function numberOf(numbers: Map<string, number>, value: string): number {
  const number = numbers.get(value) ?? numbers.size + 1;
  numbers.set(value, number);
  return number;
}

/** A JSON replacer that puts neutral text in place of each title, body, label name, Project name, and Linear URL. */
function neutral(this: Record<string, unknown>, key: string, value: unknown) {
  if (typeof this.identifier === "string") {
    if (key === "title") return `Issue ${this.identifier}`;
    if (key === "description") return value === null ? null : "The body of the Issue.";
    if (key === "url") return `https://linear.app/acme/issue/${this.identifier}`;
    if (key === "labels") return { nodes: labels.parse(value).nodes.map(({ name }) => ({ name: `Label ${numberOf(labelNames, name)}` })) };
  }
  if (typeof this.id === "string" && "name" in this && (key === "name" || key === "url")) {
    const number = numberOf(projects, this.id);
    return key === "name" ? `Project ${number}` : `https://linear.app/acme/project/project-${number}`;
  }
  return value;
}

const file = `tests/telemetry/recordings/${tracker}-${source.replace("/", "-")}-issues.json`;
const sorted = Object.fromEntries(Object.entries(recording).sort());
const text = JSON.stringify(sorted, tracker === "linear" ? neutral : undefined, 2);
await Bun.write(file, `${tracker === "linear" ? pseudonyms(text, source) : text}\n`);
console.log(`Recorded ${Object.keys(recording).length} responses in ${file}.`);
