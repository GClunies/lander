import type { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { recordQaReport } from "../../src/core/qa.ts";
import { readIssueDetail, readWork } from "../../src/core/work.ts";
import { pollRungs } from "../../src/telemetry/rungs.ts";
import { superviseAgents } from "../../src/telemetry/supervise.ts";
import { pollIssues } from "../../src/telemetry/tracker/issues.ts";
import { type Writers, writeTrackers } from "../../src/telemetry/tracker/write.ts";
import { fakeGitHub } from "./fake-github.ts";
import { scene, startAgent } from "./scene.ts";
import { noLinear } from "./tracker/fake-linear.ts";

/**
 * Three rungs: the merge puts a commit on dev, a workflow promotes it to staging, and a command promotes it to prod. Each rung has its own qa part, or
 * none. Dev and staging have a status for the Tracker, and prod has none.
 */
const threeRungs = `[[rungs]]
name = "dev"
live = [{ kind = "branch", branch = "develop" }]
promote = { kind = "none" }
status = "In QA (dev)"

[[rungs]]
name = "staging"
live = [{ kind = "branch", branch = "staging" }]
promote = { kind = "workflow", workflow = "promote.yml" }
qa = { kind = "command", command = "./scripts/qa.sh" }
status = "In QA (staging)"

[[rungs]]
name = "prod"
live = [{ kind = "branch", branch = "main" }]
promote = { kind = "command", command = "./scripts/promote.sh" }
qa = { kind = "instructions", file = "docs/qa.md" }
`;

const sha = (letter: string) => letter.repeat(40);
const issueUrl = "https://github.com/acme/data/issues/14";
const evidence = [{ command: "curl -fsS https://dev.example.com/health", output: "ok" }] as const;
/** The Repos of the config of the scene. */
const repos = [{ name: "data" }];

async function until(done: () => boolean): Promise<void> {
  for (const deadline = Date.now() + 5_000; !done(); await Bun.sleep(5)) {
    if (Date.now() > deadline) throw new Error("The condition did not hold in 5 seconds.");
  }
}

/** The signal that telemetry writes when it sees the merge of the PR of acme/data. */
function mergeSignal(db: Database, pullRequestId: number, number: number, commit: string): void {
  db.run("INSERT INTO signal (source_id, observed_at, pull_request_id, fact, url) VALUES (?, 1500, ?, ?, ?)", [
    `pull_request:acme/data#${number}:merged:${commit}`,
    pullRequestId,
    `PR ${number} merged as ${commit.slice(0, 7)}`,
    `https://github.com/acme/data/pull/${number}`,
  ]);
}

/** An Issue of acme/data as the GraphQL API of GitHub gives it, with the numbers of the PRs that close it. */
function issueNode(state: "OPEN" | "CLOSED", pulls: number[]) {
  return {
    id: "i14",
    number: 14,
    title: "One agent for one Issue",
    body: "## Acceptance criteria\n\n- [ ] A start writes one agent row.",
    url: issueUrl,
    state,
    updatedAt: "2026-12-10T12:00:00Z",
    repository: { nameWithOwner: "acme/data" },
    labels: { nodes: [] },
    projectItems: { nodes: [] },
    blockedBy: { nodes: [] },
    closedByPullRequestsReferences: { nodes: pulls.map((number) => ({ number, repository: { nameWithOwner: "acme/data" } })) },
  };
}

/**
 * The Repo data with the three rungs, the agent of #14, its PR 12, which merged as the commit `merge`, and a made-up GitHub for
 * acme/data. Each branch is its history. The Issue is open, or GitHub closed it, and it gives the numbers of the PRs that close it.
 */
async function climbing(toml = '[gates]\npromote_prod = "auto"\n\n[harness.flywheel]\nqa_skill = "qa"\n') {
  const scenery = await scene(toml, threeRungs);
  const { id, agent } = await startAgent(scenery.control, { kind: "issue", reference: "#14" }, "manual");
  const merge = sha("a");
  scenery.db.run(
    "INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state, merge_sha) VALUES (1, 'acme/data', 12, 'change', (SELECT id FROM work WHERE agent_id = ?), 1500, ?, 1500, 'merged', ?)",
    [id, sha("1"), merge],
  );
  mergeSignal(scenery.db, 1, 12, merge);
  const world = {
    branches: { develop: [sha("0")], staging: [sha("0")], main: [sha("0")] } as Record<string, string[]>,
    issue: { state: "OPEN" as "OPEN" | "CLOSED", pulls: [12] },
    pulls: new Map<number, { head: string; created_at: string }>(),
  };
  const github = fakeGitHub((request) => {
    const compare = /^GET \/repos\/acme\/data\/compare\/(\w+)\.\.\.(\w+)\?per_page=1$/.exec(request);
    if (compare !== null) {
      const [, commit = "", branch = ""] = compare;
      const history = world.branches[branch] ?? [];
      return { status: history.at(-1) === commit ? "identical" : history.includes(commit) ? "ahead" : "diverged" };
    }
    if (request === 'POST /graphql {"owner":"acme","name":"data","after":null}') {
      const nodes = world.issue.state === "OPEN" ? [issueNode("OPEN", world.issue.pulls)] : [];
      return { data: { repository: { issues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes } } } };
    }
    if (request === 'POST /graphql {"ids":["i14"]}') return { data: { nodes: [issueNode(world.issue.state, world.issue.pulls)] } };
    const pull = /^GET \/repos\/acme\/data\/pulls\/(\d+)$/.exec(request)?.[1];
    const open = pull === undefined ? undefined : world.pulls.get(Number(pull));
    if (open !== undefined) {
      return { html_url: `https://github.com/acme/data/pull/${pull}`, created_at: open.created_at, title: `PR ${pull}`, body: null, state: "open", merged: false, head: { sha: open.head, ref: `branch-${pull}`, repo: { full_name: "acme/data" } } };
    }
    if (/^GET \/repos\/acme\/data\/git\/commits\/\w+$/.test(request)) return { committer: { date: "2026-12-10T13:00:00Z" } };
    return undefined;
  });
  const warnings: string[] = [];
  const warn = (message: string) => warnings.push(message);
  const telemetry = superviseAgents(scenery.control, warn, undefined);
  const repos = [{ name: "data", github: ["acme/data"], linear: [] }];
  /** Each write of Lander to the Tracker of #14. */
  const writes: string[] = [];
  const noLinearIssue = () => Promise.reject(new Error("The Repo has no Linear team."));
  const writers: Writers = {
    github: {
      close: async (id) => void writes.push(`close ${id}`),
      setStatus: async (id, status) => {
        writes.push(`${status} on ${id}`);
        return true;
      },
    },
    linear: { close: noLinearIssue, setStatus: noLinearIssue },
  };
  /** One poll of telemetry: the Issues, then the rungs, then the writes to the Tracker, then a reconcile that writes the facts and delivers them. */
  const poll = async () => {
    await pollIssues(scenery.db, { github: github.github, linear: noLinear }, repos, warn, () => 2_000);
    await pollRungs(scenery.db, github.github, scenery.control.config, warn, () => 2_000);
    await writeTrackers(scenery.db, writers, scenery.control.config, warn, () => 3_000);
    telemetry.reconcile();
    await Bun.sleep(30);
  };
  const stageOf = () => readWork(scenery.db, scenery.control.config).issues[0]?.stage;
  /** The fact and the link of each line of each delivery, with no ID of the signal, because the order of the signals of a climb does not matter here. */
  const facts = () => scenery.fake.prompts(agent.session).slice(1).flatMap((message) => message.split("\n").map((line) => line.replace(/^\[signal \d+\] /, "")));
  return { ...scenery, world, github, merge, warnings, telemetry, poll, stageOf, facts, writes };
}

test("the first prompt states what done means for QA, the QA that the team prefers on each rung, and the QA report that Lander needs", async () => {
  const { starts, telemetry } = await climbing();
  expect(starts[0]?.prompt).toContain(
    [
      "While the merge commit waits for a rung, Lander tells you every 30 minutes that it is not live there yet, so check why, and tell the user only when something looks wrong.",
      "When the merge commit is live on a rung, Lander tells you. Then check the live change there. QA passes when the change meets each acceptance criterion of its Issue on the rung, with no failure and no warning. You choose how to run the QA. For QA, the team prefers:",
      "- dev: the skill `qa`.",
      "- staging: the command `./scripts/qa.sh`.",
      "- prod: the instructions in the file `docs/qa.md` of the Repo.",
      'Lander needs one QA report for the live commit on each rung, with its evidence: each command that the QA ran, and its output. Run `lander qa report <the URL of the Issue> <rung> pass|fail`, and give the evidence on stdin, one JSON object on each line, for example: {"command": "curl -fsS https://dev.example.com/health", "output": "ok"}. Lander refuses a report with no evidence, and a report for a rung where the merge commit is not live or has a report already.',
      "Then post the evidence to the Issue in one comment, with the writing skill for Issue text.",
      "After a QA failure, open a fix PR for the same Issue. After the fix merges, its merge commit climbs again from the first rung.",
    ].join("\n"),
  );
  expect(starts[0]?.prompt).toContain("## Acceptance criteria\n\n- [ ] A start writes one agent row.");
  telemetry.stop();
});

test("with no qa part and no QA skill in the config, the first prompt gives a generic direction for the rung", async () => {
  const { starts, telemetry } = await climbing();
  const bare = await scene("", '[[rungs]]\nname = "dev"\nlive = [{ kind = "branch", branch = "develop" }]\npromote = { kind = "none" }\n');
  await startAgent(bare.control, { kind: "issue", reference: "#14" }, "manual");
  expect(bare.starts[0]?.prompt).toContain("For QA, the team prefers:\n- dev: no method, so choose how to check the change.\n");
  expect(starts[0]?.prompt).not.toContain("no method");
  telemetry.stop();
});

test("a pass on each rung in order moves the Issue to the promotion of the next rung, the status of each rung that has one goes on the Issue one time, and a pass on the last rung lands it and closes its Issue one time", async () => {
  const { db, world, merge, poll, stageOf, facts, telemetry, writes, warnings } = await climbing();
  const rung = (id: number, name: "dev" | "staging" | "prod") => ({ pull_request_id: 1, commit: merge, rung: { id, name } });
  await poll();
  expect(stageOf()).toEqual({ kind: "merged", next: rung(1, "dev"), reason: "waiting for dev" });

  world.branches.develop?.push(merge);
  await poll();
  expect(stageOf()).toEqual({ kind: "qa", rung: "dev", climb: rung(1, "dev"), reason: "live on dev, waiting for the QA report" });
  await until(() => facts().includes("the merge commit aaaaaaa of PR 12 is live on dev: https://github.com/acme/data/pull/12"));
  await until(() => facts().includes(`Lander set the status "In QA (dev)" on #14, because its merge commit is live on dev: ${issueUrl}`));
  // A person moves the card after the write, and the next poll writes nothing.
  await poll();
  expect(writes).toEqual(["In QA (dev) on i14"]);

  expect(recordQaReport(db, { reference: issueUrl, rung: "dev", result: "pass", evidence }, repos, 3_000)).toEqual({ key: "#14", commit: merge });
  await poll();
  expect(stageOf()).toEqual({ kind: "qa-passed", rung: "dev", next: rung(2, "staging"), reason: "QA passed on dev, waiting for staging" });
  await until(() => facts().includes("the merge commit aaaaaaa of PR 12 can go to staging: https://github.com/acme/data/pull/12"));

  world.branches.staging?.push(merge);
  await poll();
  expect(stageOf()).toEqual({ kind: "qa", rung: "staging", climb: rung(2, "staging"), reason: "live on staging, waiting for the QA report" });
  recordQaReport(db, { reference: "#14", rung: "staging", result: "pass", evidence: [{ command: "./scripts/qa.sh", output: "12 checks passed" }, ...evidence] }, repos, 3_000);
  await poll();
  expect(stageOf()).toEqual({ kind: "qa-passed", rung: "staging", next: rung(3, "prod"), reason: "QA passed on staging, waiting for prod" });
  await until(() => facts().includes("the merge commit aaaaaaa of PR 12 can go to prod: https://github.com/acme/data/pull/12"));

  world.branches.main?.push(merge);
  await poll();
  expect(stageOf()).toMatchObject({ kind: "qa", rung: "prod" });
  // Prod has no status, so Lander writes nothing for it.
  expect(writes).toEqual(["In QA (dev) on i14", "In QA (staging) on i14"]);
  recordQaReport(db, { reference: "#14", rung: "prod", result: "pass", evidence }, repos, 3_000);
  await poll();
  expect(stageOf()).toEqual({ kind: "landed", reason: "QA passed on prod" });
  expect(db.query("SELECT rung.name, qa_run.commit_sha, qa_run.result, count(evidence.id) AS evidence FROM qa_run JOIN rung ON rung.id = qa_run.rung_id JOIN evidence ON evidence.qa_run_id = qa_run.id GROUP BY qa_run.id ORDER BY qa_run.id").all()).toEqual([
    { name: "dev", commit_sha: merge, result: "pass", evidence: 1 },
    { name: "staging", commit_sha: merge, result: "pass", evidence: 2 },
    { name: "prod", commit_sha: merge, result: "pass", evidence: 1 },
  ]);

  // GitHub did not close #14, so Lander closes it one time, and it sets the status Done one time, because it set the status of a rung.
  await poll();
  await poll();
  expect(writes).toEqual(["In QA (dev) on i14", "In QA (staging) on i14", "close i14", "Done on i14"]);
  expect(readIssueDetail(db, 1).signals.slice(0, 2)).toEqual([
    { observed_at: 3_000, fact: 'Lander set the status "Done" on #14, because it landed', url: issueUrl },
    { observed_at: 3_000, fact: "Lander closed #14, because it landed", url: issueUrl },
  ]);
  expect(warnings).toEqual([]);
  telemetry.stop();
});

test("a QA failure on staging starts a fix PR for the same Issue, and the merge of the fix starts the climb again at the first rung and sets each status again", async () => {
  const { db, world, merge, poll, stageOf, telemetry, writes, warnings } = await climbing();
  // GitHub closed #14 at the merge of PR 12.
  world.issue.state = "CLOSED";
  world.branches.develop?.push(merge);
  await poll();
  recordQaReport(db, { reference: "#14", rung: "dev", result: "pass", evidence }, repos, 3_000);
  world.branches.staging?.push(merge);
  await poll();
  recordQaReport(db, { reference: "#14", rung: "staging", result: "fail", evidence: [{ command: "./scripts/qa.sh", output: "1 check failed: the export has no rows" }] }, repos, 3_000);
  await poll();
  expect(stageOf()).toEqual({ kind: "qa-failed", rung: "staging", reason: "QA failed on staging, waiting for a fix PR" });
  expect(db.query("SELECT state FROM issue").get()).toEqual({ state: "closed" });

  // The agent opens the fix PR 13 for #14. The Issue is closed, and it still climbs, so telemetry reads it and finds the PR.
  world.pulls.set(13, { head: sha("2"), created_at: "2026-12-10T14:00:00Z" });
  world.issue.pulls = [12, 13];
  await poll();
  expect(db.query("SELECT number, role, state FROM pull_request ORDER BY number").all()).toEqual([
    { number: 12, role: "change", state: "merged" },
    { number: 13, role: "fix", state: "open" },
  ]);
  expect(stageOf()).toMatchObject({ kind: "mergeable" });

  // PR 13 merges as a new commit, and the new commit is live on dev: the climb starts again at the first rung.
  const fix = sha("b");
  db.run("UPDATE pull_request SET state = 'merged', merge_sha = ? WHERE number = 13", [fix]);
  mergeSignal(db, 2, 13, fix);
  await poll();
  expect(stageOf()).toEqual({ kind: "merged", next: { pull_request_id: 2, commit: fix, rung: { id: 1, name: "dev" } }, reason: "waiting for dev" });
  world.branches.develop?.push(fix);
  await poll();
  expect(stageOf()).toEqual({ kind: "qa", rung: "dev", climb: { pull_request_id: 2, commit: fix, rung: { id: 1, name: "dev" } }, reason: "live on dev, waiting for the QA report" });
  for (const [rung, branch] of [["dev", undefined], ["staging", "staging"], ["prod", "main"]] as const) {
    if (branch !== undefined) world.branches[branch]?.push(fix);
    await poll();
    recordQaReport(db, { reference: "#14", rung, result: "pass", evidence }, repos, 3_000);
  }
  expect(stageOf()).toEqual({ kind: "landed", reason: "QA passed on prod" });

  // GitHub closed #14 already, so Lander does not close it. It set the status of dev and of staging on the closed Issue for each merge commit,
  // so it sets the status Done one time.
  await poll();
  await poll();
  expect(writes).toEqual(["In QA (dev) on i14", "In QA (staging) on i14", "In QA (dev) on i14", "In QA (staging) on i14", "Done on i14"]);
  expect(warnings).toEqual([]);
  telemetry.stop();
});

test("Lander refuses a report for a commit that is not live on the rung, for another rung, a second report, and a report for an Issue with no agent", async () => {
  const { db, world, merge, poll, stageOf, telemetry, control } = await climbing();
  const report = (rung: "dev" | "staging") => () => recordQaReport(db, { reference: "#14", rung, result: "pass", evidence }, repos, 3_000);
  await poll();
  expect(report("dev")).toThrow("Lander takes a QA report for dev only while the merge commit of #14 is live there and has no report. #14 is now: waiting for dev.");
  world.branches.develop?.push(merge);
  await poll();
  expect(report("staging")).toThrow("Lander takes a QA report for staging only while the merge commit of #14 is live there and has no report. #14 is now: live on dev, waiting for the QA report.");
  report("dev")();
  expect(report("dev")).toThrow("#14 is now: QA passed on dev, waiting for staging.");
  expect(stageOf()).toMatchObject({ kind: "qa-passed", rung: "dev" });
  expect(db.query("SELECT count(*) AS n FROM qa_run").get()).toEqual({ n: 1 });

  control.db.run("INSERT INTO issue (id, repo_id, tracker, source_id, key, title, body, url, state) VALUES (2, 1, 'github', 'i15', '#15', 'No agent', '', 'https://github.com/acme/data/issues/15', 'open')");
  expect(() => recordQaReport(db, { reference: "#15", rung: "dev", result: "pass", evidence }, repos, 3_000)).toThrow("No agent has the Issue #15, so no merge commit of it is live on dev.");
  expect(() => recordQaReport(db, { reference: "#99", rung: "dev", result: "pass", evidence }, repos, 3_000)).toThrow("No Issue has the key or the URL #99.");
  telemetry.stop();
});
