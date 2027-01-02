// Records the GitHub responses that telemetry reads for the review queue of one public GitHub repository, as a fixture for the tests,
// and the response that a review by hand reads for each PR number after the name:
//
//   bun run record:reviews <owner/name> [<number>...]
//
// A recording goes into Git, so the script records no private repository. The recording keeps each response as its shape parsed it,
// that is, with only the fields that telemetry reads.
import { z } from "zod";
import { openDatabase } from "../src/core/database.ts";
import { connectGitHub, ghToken, type GitHub } from "../src/telemetry/github.ts";
import { pollReviewQueue, readPullRequest } from "../src/telemetry/review/poll.ts";

const [repo, ...numbers] = Bun.argv.slice(2);
const [owner, name] = repo?.split("/") ?? [];
if (repo === undefined || owner === undefined || name === undefined || !numbers.every((number) => /^[1-9]\d*$/.test(number))) {
  console.error("Usage: bun run record:reviews <owner/name> [<number>...]");
  process.exit(2);
}

const github = connectGitHub(ghToken, fetch, Date.now);
const visibility = z.object({ repository: z.object({ isPrivate: z.boolean() }) });
const { repository } = await github.graphql("query ($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { isPrivate } }", { owner, name }, visibility);
if (repository.isPrivate) {
  console.error(`${repo} is private, so the script records nothing. Record only public data.`);
  process.exit(2);
}

const recording: Record<string, unknown> = {};
const recorder: GitHub = {
  ...github,
  async get(path, shape) {
    const body = await github.get(path, shape);
    recording[`GET ${path}`] = body;
    return body;
  },
  async graphql(query, variables, shape) {
    const data = await github.graphql(query, variables, shape);
    recording[`POST /graphql ${JSON.stringify(variables)}`] = { data };
    return data;
  },
};

await pollReviewQueue(openDatabase(":memory:"), recorder, { enabled: true }, [{ name, github: [repo] }], (message) => {
  console.error(message);
  process.exitCode = 1;
});
for (const number of numbers) {
  const read = await readPullRequest(recorder, { github_repo: repo, number: Number(number) });
  console.log(`${repo}#${number} is ${read.state}.`);
}

const file = `tests/telemetry/recordings/reviews-${owner}-${name}.json`;
await Bun.write(file, `${JSON.stringify(Object.fromEntries(Object.entries(recording).sort()), null, 2)}\n`);
console.log(`Recorded ${Object.keys(recording).length} responses in ${file}.`);
