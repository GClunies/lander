import { expect, test } from "bun:test";
import { readAgents } from "../../../src/core/agent.ts";
import { readWork } from "../../../src/core/work.ts";
import type { Target } from "../../../src/telemetry/agent.ts";
import { linkPullRequest, pollPullRequests } from "../../../src/telemetry/pull-request/pull-request.ts";
import { superviseAgents } from "../../../src/telemetry/supervise.ts";
import { fakeGitHub } from "../fake-github.ts";
import { billing, startAgent, withSubagents } from "../scene.ts";

const project: Target = { kind: "project", reference: "Billing", repo: undefined };

async function until(done: () => boolean): Promise<void> {
  for (const deadline = Date.now() + 5_000; !done(); await Bun.sleep(5)) {
    if (Date.now() > deadline) throw new Error("The condition did not hold in 5 seconds.");
  }
}

const head = "a".repeat(40);
const merge = "b".repeat(40);

/** The time of a poll that reads each workflow run that a merge of `mergedGitHub` started. */
const afterTheMerges = Date.parse("2026-12-10T12:00:00Z");

/** GitHub with the PRs of acme/data, each merged as `merge`, which started no workflow run. Each other request gets 404, and the poll goes on with a warning. */
function mergedGitHub(numbers = [31]) {
  const pulls = numbers.map((number) => [
    `GET /repos/acme/data/pulls/${number}`,
    { html_url: `https://github.com/acme/data/pull/${number}`, created_at: "2026-12-10T10:00:00Z", title: `PR ${number}`, body: null, state: "closed", base: { ref: "main" }, head: { sha: head, ref: `branch-${number}`, repo: { full_name: "acme/data" } }, mergeable: null, mergeable_state: "unknown", merged: true, merge_commit_sha: merge, merged_at: "2026-12-10T11:00:00Z" },
  ]);
  const responses = Object.fromEntries([...pulls, [`GET /repos/acme/data/git/commits/${head}`, { committer: { date: "2026-12-10T10:00:00Z" } }], [`GET /repos/acme/data/actions/runs?head_sha=${merge}&event=push&per_page=100`, { workflow_runs: [] }]]);
  return fakeGitHub((request) => responses[request]).github;
}

test("a Project of three Issues with one dependency: two Issues start at once, the third starts after the merge signal of its blocker, and the agent gets one done fact for the merged Issue after its merge fact", async () => {
  const { db, fake, control } = await billing();
  const supervised = withSubagents(control);
  const { id, agent } = await startAgent(supervised, project);
  // Telemetry reads the merge in a poll before the reconcile that writes the done fact.
  const telemetry = superviseAgents({ ...supervised, now: () => afterTheMerges }, () => undefined, undefined, true, () => undefined, async () => undefined);
  telemetry.reconcile();
  const stages = () => Object.fromEntries(readWork(db, control.config).issues.filter((issue) => issue.agent_id === id).map((issue) => [issue.key, issue.stage]));
  const facts = () => fake.prompts(agent.session).slice(1);

  expect(fake.prompts(agent.session)[0]).toContain("Ready now: #21, #22.");
  expect(stages()).toEqual({
    "#21": { kind: "started", reason: "the agent has opened no PR" },
    "#22": { kind: "started", reason: "the agent has opened no PR" },
    "#23": { kind: "blocked", blockers: ["#21"], reason: "blocked by #21" },
  });

  // The agent opens PR 31 for #21, telemetry follows it, and GitHub merges it.
  db.run(
    "INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state) VALUES (1, 'acme/data', 31, 'change', (SELECT id FROM work WHERE issue_id = 21), 1500, ?, 1500, 'open')",
    [head],
  );
  await pollPullRequests(db, mergedGitHub(), () => undefined, () => afterTheMerges);
  telemetry.reconcile();
  await until(() => facts().length === 1);
  expect(facts()).toEqual([
    [
      "[signal 1] PR 31 merged as bbbbbbb: https://github.com/acme/data/pull/31",
      "[signal 2] #23 is ready, because no Issue blocks it now: https://github.com/acme/data/issues/23",
      "[signal 3] #21 is done: PR 31 merged, and the Repo has no QA rungs: https://github.com/acme/data/pull/31",
    ].join("\n"),
  ]);
  expect(stages()).toEqual({
    "#21": { kind: "no-qa-rungs", reason: "merged, and the Repo has no QA rungs" },
    "#22": { kind: "started", reason: "the agent has opened no PR" },
    "#23": { kind: "started", reason: "the agent has opened no PR" },
  });

  await pollPullRequests(db, mergedGitHub(), () => undefined, () => afterTheMerges + 30_000);
  telemetry.reconcile();
  await Bun.sleep(50);
  expect(facts()).toHaveLength(1);
  telemetry.stop();
});

test("a Project of five Issues runs in one agent tab, from the start to the merge of its last Issue, so Lander needs two tabs with the board, and the agent gets one done fact for each Issue and still runs", async () => {
  const { db, fake, control } = await billing();
  db.exec(`
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES
      (24, 1, 'github', 'acme/data', 'i24', '#24', 'Invoice archive', 'Archive the invoices.', 'https://github.com/acme/data/issues/24', 'open'),
      (25, 1, 'github', 'acme/data', 'i25', '#25', 'Invoice report', 'Report the invoices.', 'https://github.com/acme/data/issues/25', 'open');
    INSERT INTO issue_project (issue_id, project_id, position) VALUES (24, 1, 0), (25, 1, 0); INSERT INTO blocked_by (issue_id, blocker_id) VALUES (24, 22), (25, 23), (25, 24);
  `);
  // Lander opens a tab only with a start or a resume of the harness contract.
  const tabs: string[] = [];
  const counted = withSubagents({
    ...control,
    adapterFor: (harness) => {
      const adapter = control.adapterFor(harness);
      return {
        ...adapter,
        start: (request) => {
          tabs.push("start");
          return adapter.start(request);
        },
        resume: (session, launch) => {
          tabs.push("resume");
          return adapter.resume(session, launch);
        },
      };
    },
  });
  const { id, agent } = await startAgent(counted, project);
  const telemetry = superviseAgents(counted, () => undefined, undefined, true, () => undefined, async () => undefined);
  telemetry.reconcile();
  const facts = () => fake.prompts(agent.session).slice(1).join("\n");

  // In each wave, the agent opens one PR for each ready Issue, and GitHub merges each PR.
  let number = 30;
  for (const [wave, ready] of [[[21, 22], "#24 is ready"], [[23, 24], "#25 is ready"], [[25], undefined]] as const) {
    const numbers = wave.map((issue) => {
      number += 1;
      db.run(
        "INSERT INTO pull_request (github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state) VALUES ('acme/data', ?, 'change', (SELECT id FROM work WHERE issue_id = ?), 1500, ?, 1500, 'open')",
        [number, issue, head],
      );
      return number;
    });
    await pollPullRequests(db, mergedGitHub(numbers), () => undefined, () => afterTheMerges + number);
    telemetry.reconcile();
    if (ready !== undefined) await until(() => facts().includes(ready));
  }

  expect(facts()).toContain("#23 is ready, because no Issue blocks it now");
  expect(readWork(db, control.config).issues.filter((issue) => issue.agent_id === id).map((issue) => [issue.key, issue.stage.kind])).toEqual([
    ["#21", "no-qa-rungs"],
    ["#22", "no-qa-rungs"],
    ["#23", "no-qa-rungs"],
    ["#24", "no-qa-rungs"],
    ["#25", "no-qa-rungs"],
  ]);
  for (const key of ["#21", "#22", "#23", "#24", "#25"]) expect(facts().split("\n").filter((line) => line.includes(`] ${key} is done:`))).toHaveLength(1);
  expect(readAgents(db, control.config).map((row) => row.id)).toEqual([id]);
  expect(tabs).toEqual(["start"]);
  telemetry.stop();
});

test("a PR that telemetry links after its merge makes the Issues that it unblocks ready too", async () => {
  const { db, control } = await billing();
  await startAgent(control, project);
  await linkPullRequest(db, mergedGitHub(), () => 2_000, () => 1, { github_repo: "acme/data", number: 31 });
  expect(db.query("SELECT issue_id, step, fact FROM signal WHERE issue_id IS NOT NULL").all()).toEqual([{ issue_id: 23, step: "ready", fact: "#23 is ready, because no Issue blocks it now" }]);
});
