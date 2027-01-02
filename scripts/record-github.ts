// Records the GitHub responses that telemetry reads for one PR, as a fixture for the tests:
//
//   bun run record:github <owner/name> <number> [<commit>...]
//
// Each extra commit is also recorded as the head of the open PR, so that a test can show the PR at an earlier time.
// The recording keeps each response as its shape parsed it, that is, with only the fields that telemetry reads.
import { openDatabase } from "../src/core/database.ts";
import { connectGitHub, ghToken, type GitHub } from "../src/telemetry/github.ts";
import { pollPullRequests } from "../src/telemetry/pull-request/pull-request.ts";
import * as shapes from "../src/telemetry/shapes.ts";

const [repo, number, ...heads] = Bun.argv.slice(2);
if (repo === undefined || number === undefined) {
  console.error("Usage: bun run record:github <owner/name> <number> [<commit>...]");
  process.exit(2);
}

const github = connectGitHub(ghToken, fetch, Date.now);
const recording: Record<string, unknown> = {};
const pullPath = `/repos/${repo}/pulls/${number}`;

/** A GitHub that records each response. With a head, it shows the PR as open at that commit, and does not record the PR. */
function recorder(head: string | undefined): GitHub {
  return {
    ...github,
    async get(path, shape) {
      const body = await github.get(path, shape);
      if (path === pullPath && head !== undefined) {
        const pull = shapes.pull.parse(body);
        return shape.parse({ ...pull, state: "open", merged: false, head: { ...pull.head, sha: head } });
      }
      recording[`GET ${path}`] = body;
      return body;
    },
    async graphql(query, variables, shape) {
      const data = await github.graphql(query, variables, shape);
      recording[`POST /graphql ${JSON.stringify(variables)}`] = { data };
      return data;
    },
  };
}

for (const head of [undefined, ...heads]) {
  const db = openDatabase(":memory:");
  db.run("INSERT INTO repo (id, name) VALUES (1, 'recording')");
  db.run("INSERT INTO agent (id, repo_id, harness) VALUES (1, 1, 'recording')");
  db.run("INSERT INTO work (id, agent_id, request) VALUES (1, 1, 'recording')");
  db.run(
    "INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state) VALUES (1, ?, ?, 'change', 1, 0, '', 0, 'open')",
    [repo, Number(number)],
  );
  await pollPullRequests(db, recorder(head), (message) => {
    console.error(message);
    process.exitCode = 1;
  }, Date.now);
}

const file = `tests/telemetry/recordings/${repo.replace("/", "-")}-${number}.json`;
await Bun.write(file, `${JSON.stringify(Object.fromEntries(Object.entries(recording).sort()), null, 2)}\n`);
console.log(`Recorded ${Object.keys(recording).length} responses in ${file}.`);
