import { expect, test } from "bun:test";
import { deliverSignals, undeliveredSignals } from "../../../src/core/agent.ts";
import { signalMessage } from "../../../src/telemetry/prompt.ts";
import { fakeGitHub, mergedPull, type Recording, seed } from "../fake-github.ts";

const { head, merge } = mergedPull;
const repo = "acme/data";
const url = "https://github.com/acme/data/pull/12";
const at = "2026-12-10T15:04:08Z";
const me = { author: { login: "alice", __typename: "User" }, viewerDidAuthor: true, createdAt: at, body: "A comment" };
const header = "[Lander] Automatic message, not from the user.";
const reviewDo = "Do: Read it, and answer with a change, a reply, or both, unless you wrote it.";

function setup() {
  const db = seed(repo, 12);
  db.run("UPDATE agent SET session = 's', block = 'b', folder = '/f', started_at = 1");
  const pr = { html_url: url, created_at: at, title: "Add the export", body: null, state: "open", base: { ref: "main" }, head: { sha: head, ref: "export", repo: { full_name: repo } }, mergeable: true, mergeable_state: "clean", merged: false };
  const pullRequest = { ...me, id: "pr", comments: { nodes: [] }, reviewThreads: { nodes: [] } };
  const responses: Recording = {
    "GET /repos/acme/data/pulls/12": pr,
    "GET /repos/acme/data/pulls/12/reviews?per_page=100": [],
    'POST /graphql {"owner":"acme","name":"data","number":12}': { data: { repository: { pullRequest } } },
  };
  for (const sha of [head, "c".repeat(40)]) {
    responses[`GET /repos/${repo}/git/commits/${sha}`] = { committer: { date: at } };
    responses[`GET /repos/${repo}/commits/${sha}/check-runs?per_page=100`] = { check_runs: [] };
    responses[`GET /repos/${repo}/actions/runs?head_sha=${sha}&per_page=100`] = { workflow_runs: [] };
    responses[`GET /repos/${repo}/deployments?sha=${sha}&per_page=100`] = [];
  }
  const github = fakeGitHub((request) => responses[request]);
  const poll = async () => {
    await github.poll(db);
    expect(github.warnings).toEqual([]);
    return undeliveredSignals(db, 1);
  };
  return { db, responses, pr, pullRequest, poll };
}

test("a new head drops its predecessor's failed check, workflow and deployment, but not failures on the merge commit", async () => {
  const { responses, pr, poll } = setup();
  for (const [id, sha, branch, state] of [[1, head, "export", "failure"], [2, merge, "main", "error"]] as const) {
    const run = { id, status: "completed", conclusion: "failure", html_url: `${url}/checks/${id}` };
    responses[`GET /repos/${repo}/commits/${sha}/check-runs?per_page=100`] = { check_runs: [{ ...run, name: "test" }] };
    responses[`GET /repos/${repo}/actions/runs?head_sha=${sha}&per_page=100`] = { workflow_runs: [{ ...run, path: "ci.yml", event: "push", head_branch: branch, head_sha: sha, run_attempt: 1 }] };
    responses[`GET /repos/${repo}/deployments?sha=${sha}&per_page=100`] = [{ id, sha, environment: "preview" }];
    responses[`GET /repos/${repo}/deployments/${id}/statuses?per_page=1`] = [{ node_id: `deployment${id}`, state }];
  }
  responses[`GET /repos/${repo}/actions/runs?head_sha=${merge}&event=push&per_page=100`] = responses[`GET /repos/${repo}/actions/runs?head_sha=${merge}&per_page=100`];
  expect(signalMessage(await poll())).toBe(`${header}

Signal 2 from GitHub, for your request: check \`test\` failed on PR 12 at aaaaaaa.
Do: Find out why it failed, and get it to pass.
Link: ${url}/checks/1

Signal 3 from GitHub, for your request: workflow \`ci.yml\` failed on \`export\` at aaaaaaa.
Do: Find out why it failed, and get it to pass.
Link: ${url}/checks/1

Signal 4 from GitHub, for your request: the deployment of aaaaaaa to \`preview\` failed.
Do: Find out why it failed, and get it to pass.
Link: ${url}`);
  pr.head.sha = "c".repeat(40);
  expect(await poll()).toEqual([]);
  Object.assign(pr, { state: "closed", merged: true, merge_commit_sha: merge, merged_at: at });
  expect(signalMessage(await poll())).toBe(`${header}

Signal 7 from GitHub, for your request: check \`test\` failed on the merge commit bbbbbbb of PR 12.
Do: Find out why it failed, and run it again, open a fix PR, or ask the user.
Link: ${url}/checks/2

Signal 8 from GitHub, for your request: workflow \`ci.yml\` failed on \`main\` at bbbbbbb.
Do: Find out why it failed, and run it again, open a fix PR, or ask the user.
Link: ${url}/checks/2

Signal 9 from GitHub, for your request: the deployment of bbbbbbb to \`preview\` failed with an error.
Do: Find out why it failed, and run it again, open a fix PR, or ask the user.
Link: ${url}`);
});

test.each([1, 2])("the promotion at position %i and a merged change get separate failures for the same commit", async (promotion) => {
  const { db, responses, pr, pullRequest, poll } = setup();
  db.exec(`
    UPDATE pull_request SET id = ${3 - promotion};
    INSERT INTO rung (id, repo_id, name) VALUES (1, 1, 'prod');
    INSERT INTO agent (id, repo_id, harness, block, folder, started_at) VALUES (2, 1, 'fake', 'b2', '/f2', 1);
    INSERT INTO work (id, agent_id, request) VALUES (2, 2, 'Other change');
    INSERT INTO pull_request (id, github_repo, number, role, rung_id, opened_at, head_sha, head_committed_at, state)
      VALUES (${promotion}, 'acme/data', 13, 'promotion', 1, 1, '${merge}', 1, 'open');
    INSERT INTO promotion_work (pull_request_id, work_id) VALUES (${promotion}, 1), (${promotion}, 2);
  `);
  responses[`GET /repos/${repo}/pulls/13`] = { ...pr, html_url: `https://github.com/${repo}/pull/13`, head: { ...pr.head, sha: merge }, mergeable: false, mergeable_state: "dirty" };
  responses[`GET /repos/${repo}/pulls/13/reviews?per_page=100`] = [];
  responses['POST /graphql {"owner":"acme","name":"data","number":13}'] = { data: { repository: { pullRequest: { ...pullRequest, id: "pr13" } } } };
  Object.assign(pr, { state: "closed", merged: true, merge_commit_sha: merge, merged_at: at });
  responses[`GET /repos/${repo}/git/commits/${merge}`] = { committer: { date: at } };
  responses[`GET /repos/${repo}/commits/${merge}/check-runs?per_page=100`] = { check_runs: [] };
  const runs = { workflow_runs: [{ id: 3, status: "completed", conclusion: "failure", html_url: url, path: "ci.yml", event: "push", head_branch: "main", head_sha: merge, run_attempt: 1 }] };
  responses[`GET /repos/${repo}/actions/runs?head_sha=${merge}&per_page=100`] = runs;
  responses[`GET /repos/${repo}/actions/runs?head_sha=${merge}&event=push&per_page=100`] = runs;
  responses[`GET /repos/${repo}/deployments?sha=${merge}&per_page=100`] = [{ id: 4, sha: merge, environment: "prod" }];
  responses[`GET /repos/${repo}/deployments/4/statuses?per_page=1`] = [{ node_id: "d4", state: "failure" }];
  await poll();
  const all = await poll();
  const other = undeliveredSignals(db, 2);
  expect(other.map(({ fact }) => fact)).toContain("PR 13 at bbbbbbb has merge conflicts with main");
  expect(all.filter(({ action }) => action.includes("open a fix PR"))).toHaveLength(2);
  expect(other.filter(({ action }) => action.endsWith("get it to pass"))).toHaveLength(2);
});

test("a fresh review body restores the original pending action without repeating completed deliveries", async () => {
  const { db, responses, poll } = setup();
  const reviews = ["APPROVED", "COMMENTED", "APPROVED"].map((state, id) => ({
    state, body: "One nit", user: { login: "bob", type: "User" }, node_id: `r${id}`, submitted_at: at, html_url: `${url}#review${id}`,
  }));
  for (const review of reviews) {
    const state = review.state.toLowerCase();
    db.run("INSERT INTO review (source_id, pull_request_id, author, author_kind, state, submitted_at) VALUES (?, 1, 'bob', 'person', ?, 1)", [review.node_id, state]);
    db.run("INSERT INTO signal (source_id, observed_at, pull_request_id, origin, fact, url, step) VALUES (?, 2, 1, 'GitHub', 'Review', ?, 'review')", [`review:${review.node_id}:${state}`, review.html_url]);
  }
  db.run("INSERT INTO delivery (signal_id, agent_id, finished) VALUES (3, 1, 1)");
  responses[`GET /repos/${repo}/pulls/12/reviews?per_page=100`] = reviews;
  await poll();
  expect((await poll()).map(({ id }) => id)).toEqual([1, 2]);
});

test("a request for changes and reviews with text need an answer, but not a dismissal or a blank review", async () => {
  const { responses, poll } = setup();
  const review = (state: string, body: string | null, id: number) => ({ state, body, user: { login: "bob", type: "User" }, node_id: `review${id}`, submitted_at: at, html_url: `${url}#review${id}` });
  responses["GET /repos/acme/data/pulls/12/reviews?per_page=100"] = [
    review("CHANGES_REQUESTED", null, 1), review("COMMENTED", "Why?", 2), review("APPROVED", "One nit", 3),
    review("COMMENTED", " \n ", 4), review("APPROVED", "", 5), review("DISMISSED", "Old request", 6),
  ];
  expect(signalMessage(await poll())).toBe(`${header}

Signal 2 from GitHub, for your request: bob requested changes on PR 12.
${reviewDo}
Link: ${url}#review1

Signal 3 from GitHub, for your request: bob commented on PR 12 in a review.
${reviewDo}
Link: ${url}#review2

Signal 4 from GitHub, for your request: bob approved PR 12.
${reviewDo}
Link: ${url}#review3`);
});

test("the signed-in account's comments and each reopening of a thread need an answer, but not its initial open or resolution", async () => {
  const { db, poll, pullRequest } = setup();
  const comment = { ...me, updatedAt: at, id: "c1", url: `${url}#comment` };
  const thread = { id: "t1", isResolved: false, comments: { nodes: [{ ...comment, id: "c2", url: `${url}#thread` }] } };
  Object.assign(pullRequest, { comments: { nodes: [comment] }, reviewThreads: { nodes: [thread] } });
  const first = await poll();
  const sent: string[] = [];
  await deliverSignals(db, 1, first, async () => { sent.push(signalMessage(first)); });
  expect(sent).toEqual([`${header}

Signal 2 from GitHub, for your request: alice commented on PR 12.
${reviewDo}
Link: ${url}#comment

Signal 4 from GitHub, for your request: alice commented in a review thread on PR 12.
${reviewDo}
Link: ${url}#thread`]);
  for (const id of [6, 7]) {
    thread.isResolved = true;
    expect(await poll()).toEqual([]);
    thread.isResolved = false;
    const reopened = await poll();
    expect(signalMessage(reopened)).toBe(`${header}

Signal ${id} from GitHub, for your request: a review thread on PR 12 opened again.
${reviewDo}
Link: ${url}#thread`);
    await deliverSignals(db, 1, reopened, async () => {});
    expect(await poll()).toEqual([]);
  }
});
