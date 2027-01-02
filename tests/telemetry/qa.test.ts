import type { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { endAsDone } from "../../src/core/agent.ts";
import { recordQaReport } from "../../src/core/rungs/qa.ts";
import { readWrites } from "../../src/core/sync/write.ts";
import { readWork } from "../../src/core/work.ts";
import { pollRungs } from "../../src/telemetry/rungs.ts";
import { superviseAgents } from "../../src/telemetry/supervise.ts";
import { pollIssues, sourceMarks } from "../../src/telemetry/tracker/issues.ts";
import { connectWriters, writeTrackers } from "../../src/telemetry/tracker/write.ts";
import { fakeGitHub, githubComments, issueRepository, planningStatuses } from "./fake-github.ts";
import { epochDays, metricsOf, noStop, row, scene, startAgent } from "./scene.ts";
import { noLinear } from "./tracker/fake-linear.ts";
import { withProjects } from "./tracker/fake-projects.ts";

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

async function until(done: () => boolean): Promise<void> {
  for (const deadline = Date.now() + 5_000; !done(); await Bun.sleep(5)) {
    if (Date.now() > deadline) throw new Error("The condition did not hold in 5 seconds.");
  }
}

/** The signal that telemetry writes when it sees the merge of the PR of acme/data. */
function mergeSignal(db: Database, pullRequestId: number, number: number, commit: string): void {
  db.run("INSERT INTO signal (source_id, step, observed_at, pull_request_id, origin, action, fact, url) VALUES (?, 'merged', 1500, ?, 'GitHub', NULL, ?, ?)", [
    `pull_request:acme/data#${number}:merged:${commit}`,
    pullRequestId,
    `PR ${number} merged as ${commit.slice(0, 7)}`,
    `https://github.com/acme/data/pull/${number}`,
  ]);
}

/** The options of the Status field of the Project Board of #14. */
const statusOptions = ["Todo", "In QA (dev)", "In QA (staging)", "Done"].map((name, index) => ({ id: `option-${index}`, name }));

/** The value of the Status field of the item of #14 in the Project Board, as GitHub gives it. */
function statusValue(status: string | null) {
  const option = statusOptions.find(({ name }) => name === status);
  return option === undefined ? null : { name: option.name, optionId: option.id };
}

/** An Issue of acme/data as the GraphQL API of GitHub gives it, with the numbers of the PRs that close it, in the Project Board with its status. */
function issueNode(state: "OPEN" | "CLOSED", pulls: number[], status: string | null) {
  return {
    id: "i14",
    number: 14,
    title: "One agent for one Issue",
    body: "## Acceptance criteria\n\n- [ ] A start writes one agent row.",
    url: issueUrl,
    state,
    status: null,
    updatedAt: "2026-12-10T12:00:00Z",
    repository: issueRepository("acme/data"),
    labels: { nodes: [] },
    assignees: { nodes: [] },
    milestone: null,
    projectItems: { nodes: [{ id: "PVTI_1", project: { id: "PVT_1", title: "Board", url: "https://github.com/orgs/acme/projects/1", updatedAt: "2026-12-10T12:00:00Z" }, fieldValueByName: statusValue(status) }] },
    blockedBy: { nodes: [] },
    parent: null,
    closedByPullRequestsReferences: { nodes: pulls.map((number) => ({ number, repository: { nameWithOwner: "acme/data" } })) },
  };
}

/**
 * The Repo data with the three rungs, the agent of #14, its PR 12, which merged as the commit `merge`, and a made-up GitHub for
 * acme/data. Each branch is its history. The Issue is open, or GitHub closed it, it gives the numbers of the PRs that close it, and it
 * has a status in the Project Board. `writes` holds each write of Lander to the Issue.
 */
async function climbing(toml = '[gates]\npromote_prod = "auto"\n\n[harness.flywheel]\nqa_skill = "qa"\n', rungs = threeRungs) {
  const scenery = await scene(toml, rungs);
  const { id, agent } = await startAgent(scenery.control, { kind: "issue", reference: "#14" });
  const merge = sha("a");
  scenery.db.run(
    "INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state, merge_sha, push_runs_read) VALUES (1, 'acme/data', 12, 'change', (SELECT id FROM work WHERE agent_id = ?), 1500, ?, 1500, 'merged', ?, 1)",
    [id, sha("1"), merge],
  );
  mergeSignal(scenery.db, 1, 12, merge);
  const world = {
    branches: { develop: [sha("0")], staging: [sha("0")], main: [sha("0")] } as Record<string, string[]>,
    issue: { state: "OPEN" as "OPEN" | "CLOSED", pulls: [12], status: "Todo" as string | null },
    pulls: new Map<number, { head: string; created_at: string }>(),
  };
  const writes: string[] = [];
  const github = fakeGitHub(withProjects((request, query) => {
    const comments = githubComments(request);
    if (comments !== undefined) return comments;
    if (query.includes("closeIssue(")) {
      world.issue.state = "CLOSED";
      writes.push("close i14");
      return { data: { closeIssue: { clientMutationId: null } } };
    }
    if (query.includes("updateProjectV2ItemFieldValue(")) {
      world.issue.status = statusOptions.find(({ id }) => request.includes(`"option":"${id}"`))?.name ?? null;
      writes.push(`${world.issue.status} on i14`);
      return { data: { updateProjectV2ItemFieldValue: { clientMutationId: null } } };
    }
    if (query.includes("fieldValueByName") && request === 'POST /graphql {"id":"i14"}') {
      const project = { id: "PVT_1", title: "Board", closed: false, field: { id: "PVTSSF_1", options: statusOptions } };
      return { data: { node: { repository: { planningStatuses: { nodes: planningStatuses } }, projectItems: { nodes: [{ id: "PVTI_1", project, fieldValueByName: statusValue(world.issue.status) }] } } } };
    }
    const compare = /^GET \/repos\/acme\/data\/compare\/(\w+)\.\.\.(\w+)\?per_page=1$/.exec(request);
    if (compare !== null) {
      const [, commit = "", branch = ""] = compare;
      const history = world.branches[branch] ?? [];
      return { status: history.at(-1) === commit ? "identical" : history.includes(commit) ? "ahead" : "diverged" };
    }
    if (request === 'POST /graphql {"owner":"acme","name":"data","after":null}') {
      const nodes = world.issue.state === "OPEN" ? [issueNode("OPEN", world.issue.pulls, world.issue.status)] : [];
      return { data: { repository: { issues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes } } } };
    }
    if (request === 'POST /graphql {"ids":["i14"]}') return { data: { nodes: [issueNode(world.issue.state, world.issue.pulls, world.issue.status)] } };
    const pull = /^GET \/repos\/acme\/data\/pulls\/(\d+)$/.exec(request)?.[1];
    const open = pull === undefined ? undefined : world.pulls.get(Number(pull));
    if (open !== undefined) {
      return { html_url: `https://github.com/acme/data/pull/${pull}`, created_at: open.created_at, title: `PR ${pull}`, body: null, state: "open", merged: false, base: { ref: "main" }, head: { sha: open.head, ref: `branch-${pull}`, repo: { full_name: "acme/data" } }, mergeable: true, mergeable_state: "clean" };
    }
    if (/^GET \/repos\/acme\/data\/git\/commits\/\w+$/.test(request)) return { committer: { date: "2026-12-10T13:00:00Z" } };
    return undefined;
  }));
  const warnings: string[] = [];
  const warn = (message: string) => warnings.push(message);
  const telemetry = superviseAgents(scenery.control, warn, undefined, true, () => undefined, async () => undefined);
  const repos = [{ name: "data", github: ["acme/data"], linear: [] }];
  const writers = connectWriters(github.github, noLinear);
  /** One poll of telemetry: the Issues, then the rungs, then the writes to the Tracker, then a reconcile that writes the facts and delivers them. */
  const poll = async () => {
    await pollIssues(scenery.db, { github: github.github, linear: noLinear }, repos, sourceMarks(), ({ error }) => warn(error.message), () => 2_000);
    await pollRungs(scenery.db, github.github, scenery.control.config, ({ error }) => warn(error.message), () => 2_000, noStop);
    await writeTrackers({ db: scenery.db, github: github.github, warn, now: () => 3_000 }, writers, scenery.control.config);
    telemetry.reconcile();
    await Bun.sleep(30);
  };
  const stageOf = () => readWork(scenery.db, scenery.control.config).issues[0]?.stage;
  const facts = () => scenery.fake.prompts(agent.session).slice(1);
  return { ...scenery, id, world, github, merge, warnings, telemetry, poll, stageOf, facts, writes };
}

test("removing a Repo that asks before closing does not let the global gate close its done Issue", async () => {
  const { control, db, poll, stageOf, telemetry, writes } = await climbing('[gates]\nclose_issue = "auto"', 'rungs = []\nclose_issue = "ask"');
  await poll();
  expect(stageOf()?.kind).toBe("no-qa-rungs");
  control.config.repos = [];
  await poll();
  telemetry.stop();
  expect(writes).toEqual([]);
  expect(readWrites(db, { issue: 1 })).toEqual([]);
});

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
  await startAgent(bare.control, { kind: "issue", reference: "#14" });
  expect(bare.starts[0]?.prompt).toContain("For QA, the team prefers:\n- dev: no method, so choose how to check the change.\n");
  expect(starts[0]?.prompt).not.toContain("no method");
  telemetry.stop();
});

test("a pass on each rung in order moves the Issue to the promotion of the next rung, the status of each rung that has one goes on the Issue one time, and a pass on the last rung lands it and closes its Issue one time", async () => {
  const { db, control, world, merge, poll, stageOf, facts, telemetry, writes, warnings } = await climbing('[gates]\npromote_prod = "auto"\nclose_issue = "auto"\n');
  const rung = (id: number, name: "dev" | "staging" | "prod") => ({ pull_request_id: 1, commit: merge, rung: { id, name } });
  await poll();
  expect(stageOf()).toEqual({ kind: "merged", next: rung(1, "dev"), reason: "waiting for dev" });

  world.branches.develop?.push(merge);
  await poll();
  expect(stageOf()).toEqual({ kind: "qa", rung: "dev", climb: rung(1, "dev"), reason: "live on dev, waiting for the QA report" });
  await until(() => facts().some((message) => message.includes("the merge commit aaaaaaa of PR 12 is live on dev.")));
  // The status of each rung goes out one time, so the next poll writes nothing.
  await poll();
  expect(writes).toEqual(["In QA (dev) on i14"]);

  expect(recordQaReport(db, { reference: issueUrl, rung: "dev", result: "pass", evidence }, control.config.repos, 3_000)).toEqual({ key: "#14", commit: merge });
  await poll();
  expect(stageOf()).toEqual({ kind: "qa-passed", rung: "dev", next: rung(2, "staging"), waits: { kind: "agent" }, reason: "QA passed on dev, waiting for staging" });
  await until(() => facts().some((message) => message.includes("the merge commit aaaaaaa of PR 12 can go to staging.\nDo: Promote it.")));

  world.branches.staging?.push(merge);
  await poll();
  expect(stageOf()).toEqual({ kind: "qa", rung: "staging", climb: rung(2, "staging"), reason: "live on staging, waiting for the QA report" });
  recordQaReport(db, { reference: "#14", rung: "staging", result: "pass", evidence: [{ command: "./scripts/qa.sh", output: "12 checks passed" }, ...evidence] }, control.config.repos, 3_000);
  await poll();
  expect(stageOf()).toEqual({ kind: "qa-passed", rung: "staging", next: rung(3, "prod"), waits: { kind: "agent" }, reason: "QA passed on staging, waiting for prod" });
  await until(() => facts().some((message) => message.includes("the merge commit aaaaaaa of PR 12 can go to prod.\nDo: Promote it.")));

  world.branches.main?.push(merge);
  await poll();
  expect(stageOf()).toMatchObject({ kind: "qa", rung: "prod" });
  // Prod has no status, so Lander writes nothing for it.
  expect(writes).toEqual(["In QA (dev) on i14", "In QA (staging) on i14"]);
  recordQaReport(db, { reference: "#14", rung: "prod", result: "pass", evidence }, control.config.repos, 3_000);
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
  expect(readWrites(db, { issue: 1 }).map(({ source_id, outcome, settled_at }) => ({ source_id, outcome, settled_at }))).toEqual([
    { source_id: `status:github:i14:1:${merge}`, outcome: "done", settled_at: 3_000 },
    { source_id: `status:github:i14:2:${merge}`, outcome: "done", settled_at: 3_000 },
    { source_id: "closed:github:i14", outcome: "done", settled_at: 3_000 },
    { source_id: "landed_status:github:i14", outcome: "done", settled_at: 3_000 },
  ]);
  expect(warnings).toEqual([]);
  telemetry.stop();
});

test("a QA failure on staging starts a fix PR for the same Issue, the merge of the fix starts the climb again at the first rung and sets each status again, and lander metrics counts one failure that needed a fix PR", async () => {
  const scenery = await climbing();
  const { db, control, id, world, merge, poll, stageOf, telemetry, writes, warnings } = scenery;
  // GitHub closed #14 at the merge of PR 12.
  world.issue.state = "CLOSED";
  world.branches.develop?.push(merge);
  await poll();
  recordQaReport(db, { reference: "#14", rung: "dev", result: "pass", evidence }, control.config.repos, 3_000);
  world.branches.staging?.push(merge);
  await poll();
  recordQaReport(db, { reference: "#14", rung: "staging", result: "fail", evidence: [{ command: "./scripts/qa.sh", output: "1 check failed: the export has no rows" }] }, control.config.repos, 3_000);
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
  db.run("UPDATE pull_request SET state = 'merged', merge_sha = ?, push_runs_read = 1 WHERE number = 13", [fix]);
  mergeSignal(db, 2, 13, fix);
  await poll();
  expect(stageOf()).toEqual({ kind: "merged", next: { pull_request_id: 2, commit: fix, rung: { id: 1, name: "dev" } }, reason: "waiting for dev" });
  world.branches.develop?.push(fix);
  await poll();
  expect(stageOf()).toEqual({ kind: "qa", rung: "dev", climb: { pull_request_id: 2, commit: fix, rung: { id: 1, name: "dev" } }, reason: "live on dev, waiting for the QA report" });
  for (const [rung, branch] of [["dev", undefined], ["staging", "staging"], ["prod", "main"]] as const) {
    if (branch !== undefined) world.branches[branch]?.push(fix);
    await poll();
    recordQaReport(db, { reference: "#14", rung, result: "pass", evidence }, control.config.repos, 3_000);
  }
  expect(stageOf()).toEqual({ kind: "landed", reason: "QA passed on prod" });

  // GitHub closed #14 already, so Lander does not close it. It set the status of dev and of staging on the closed Issue for each merge commit,
  // so it sets the status Done one time.
  await poll();
  await poll();
  expect(writes).toEqual(["In QA (dev) on i14", "In QA (staging) on i14", "In QA (dev) on i14", "In QA (staging) on i14", "Done on i14"]);
  expect(warnings).toEqual([]);
  telemetry.stop();

  endAsDone(db, id, "Done\n#14 landed.", 4_000);
  const { out } = metricsOf(scenery, epochDays, 5_000);
  expect(row(out, "QA", "flywheel", "data")).toEqual(["flywheel", "data", "1", "1", "0"]);
  expect(row(out, "Outcome", "flywheel", "data")).toEqual(["flywheel", "data", "1", "0", "0"]);
});

test("Lander refuses a report for a commit that is not live on the rung, for another rung, a second report, and a report for an Issue with no agent", async () => {
  const { db, world, merge, poll, stageOf, telemetry, control } = await climbing();
  const report = (rung: "dev" | "staging") => () => recordQaReport(db, { reference: "#14", rung, result: "pass", evidence }, control.config.repos, 3_000);
  await poll();
  expect(report("dev")).toThrow("Lander takes a QA report for dev only while the merge commit of #14 is live there and has no report. #14 is now: waiting for dev.");
  world.branches.develop?.push(merge);
  await poll();
  expect(report("staging")).toThrow("Lander takes a QA report for staging only while the merge commit of #14 is live there and has no report. #14 is now: live on dev, waiting for the QA report.");
  report("dev")();
  expect(report("dev")).toThrow("#14 is now: QA passed on dev, waiting for staging.");
  expect(stageOf()).toMatchObject({ kind: "qa-passed", rung: "dev" });
  expect(db.query("SELECT count(*) AS n FROM qa_run").get()).toEqual({ n: 1 });

  control.db.run("INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES (2, 1, 'github', 'acme/data', 'i15', '#15', 'No agent', '', 'https://github.com/acme/data/issues/15', 'open')");
  expect(() => recordQaReport(db, { reference: "#15", rung: "dev", result: "pass", evidence }, control.config.repos, 3_000)).toThrow("No agent has the Issue #15, so no merge commit of it is live on dev.");
  expect(() => recordQaReport(db, { reference: "#99", rung: "dev", result: "pass", evidence }, control.config.repos, 3_000)).toThrow("No Issue has the key or the URL #99.");
  telemetry.stop();
});

/**
 * The scene of `climbing` with a QA check on dev that writes its arguments to checks.txt and exits with the code, and the merge commit live
 * on dev. `checks` gives the arguments of each run of the QA check, and `report` gives a QA pass on dev.
 */
async function checked(code: number) {
  const scenery = await climbing(undefined, threeRungs.replace('status = "In QA (dev)"\n', 'status = "In QA (dev)"\nqa_check = "./check.sh"\n'));
  const { repo: folder, world, merge, db, control } = scenery;
  await Bun.write(`${folder}/check.sh`, `#!/bin/sh\necho "$@" >> checks.txt\nexit ${code}\n`);
  await Bun.$`chmod +x ${folder}/check.sh`;
  world.branches.develop?.push(merge);
  const checks = async () => {
    const file = Bun.file(`${folder}/checks.txt`);
    return (await file.exists()) ? (await file.text()).trim().split("\n") : [];
  };
  const report = () => recordQaReport(db, { reference: "#14", rung: "dev", result: "pass", evidence }, control.config.repos, 3_000);
  return { ...scenery, checks, report };
}

test("telemetry runs the QA check of the rung only after a passing QA report for the live merge commit, with the commit as its last argument, records its exit code apart from the evidence, and never runs it again", async () => {
  const { db, world, merge, poll, stageOf, facts, checks, report, telemetry, warnings } = await checked(0);
  const dev = { pull_request_id: 1, commit: merge, rung: { id: 1, name: "dev" as const } };
  world.branches.staging?.push(merge);
  await poll();
  expect(stageOf()).toEqual({ kind: "qa", rung: "dev", climb: dev, reason: "live on dev, waiting for the QA report" });
  expect(await checks()).toEqual([]);

  report();
  expect(stageOf()).toEqual({ kind: "qa-check", rung: "dev", climb: dev, check: { qa_run_id: 1, command: "./check.sh" }, reason: "QA passed on dev, waiting for the QA check" });
  await poll();
  expect(await checks()).toEqual([merge]);
  expect(db.query("SELECT qa_run_id, exit_code, failure, ran_at FROM qa_check_run").all()).toEqual([{ qa_run_id: 1, exit_code: 0, failure: null, ran_at: 2_000 }]);
  expect(db.query("SELECT step FROM signal WHERE source_id = 'qa_check:1'").get()).toEqual({ step: "qa" });
  expect(db.query("SELECT command, output FROM evidence").all()).toEqual([{ command: evidence[0].command, output: evidence[0].output }]);
  await until(() => facts().some((message) => message.includes("the QA check passed")));
  const signalId = (source: string) => db.query<{ id: number }, [string]>("SELECT id FROM signal WHERE source_id = ?").get(source)?.id;
  expect(facts()).toContain([
    "[Lander] Automatic message, not from the user.",
    "",
    `Signal ${signalId("qa_check:1")} from Lander, for #14: the QA check passed on dev for the merge commit aaaaaaa of PR 12.`,
    "Do: Nothing now: the next rung or the end of the work follows.",
    "Link: https://github.com/acme/data/pull/12",
    "",
    `Signal ${signalId(`deployment:2:${merge}`)} from Lander, for #14: the merge commit aaaaaaa of PR 12 is live on staging.`,
    "Do: Run the QA, and report it with `lander qa report`.",
    "Link: https://github.com/acme/data/pull/12",
  ].join("\n"));
  // The pass of the QA check lets the merge commit go on in the same poll, and staging holds it already.
  expect(stageOf()).toEqual({ kind: "qa", rung: "staging", climb: { ...dev, rung: { id: 2, name: "staging" as const } }, reason: "live on staging, waiting for the QA report" });

  await poll();
  expect(await checks()).toEqual([merge]);
  expect(warnings).toEqual([]);
  telemetry.stop();
}, 30_000);

test("a QA check that exits with another code than 0 is a QA failure with its exit code in the reason and in the fact of the agent, and the merge commit waits for a fix PR", async () => {
  const { db, merge, poll, stageOf, facts, checks, report, telemetry, warnings } = await checked(3);
  await poll();
  report();
  await poll();
  await poll();
  expect(await checks()).toEqual([merge]);
  expect(db.query("SELECT exit_code, failure FROM qa_check_run").all()).toEqual([{ exit_code: 3, failure: null }]);
  expect(stageOf()).toEqual({ kind: "qa-failed", rung: "dev", reason: "the QA check failed on dev with exit code 3, waiting for a fix PR" });
  await until(() => facts().some((message) => message.includes("the QA check failed")));
  const signal = db.query<{ id: number }, []>("SELECT id FROM signal WHERE source_id = 'qa_check:1'").get();
  expect(facts()).toContain([
    "[Lander] Automatic message, not from the user.",
    "",
    `Signal ${signal?.id} from Lander, for #14: the QA check failed on dev with exit code 3 for the merge commit aaaaaaa of PR 12.`,
    "Do: Find the cause, and open a fix PR.",
    "Link: https://github.com/acme/data/pull/12",
  ].join("\n"));
  expect(warnings).toEqual([]);
  telemetry.stop();
}, 30_000);

test("the wait of the merge commit for the next rung starts when the QA check passed, not at the QA report", async () => {
  const { db, github, control, merge, report, telemetry, warnings } = await checked(0);
  const minutes = (n: number) => n * 60_000;
  const pollAt = (now: number) => pollRungs(db, github.github, control.config, ({ error }) => warnings.push(error.message), () => now, noStop);
  const waits = () => db.query("SELECT source_id FROM signal WHERE source_id LIKE 'wait:2:%'").all();
  await pollAt(2_000);
  report();
  const ran = minutes(60);
  await pollAt(ran);
  expect(db.query("SELECT ran_at FROM qa_check_run").all()).toEqual([{ ran_at: ran }]);
  await pollAt(ran + minutes(30) - 1);
  expect(waits()).toEqual([]);
  await pollAt(ran + minutes(30));
  expect(waits()).toEqual([{ source_id: `wait:2:${merge}:1` }]);
  expect(warnings).toEqual([]);
  telemetry.stop();
}, 30_000);

test("a stop of telemetry kills the QA check that runs and writes no end for it, so the report waits for its check, and the next telemetry runs it again", async () => {
  const { db, github, control, repo: folder, merge, report, checks, stageOf, telemetry, warnings } = await checked(0);
  // The check sleeps for a length that has the process ID of the test in it, so that the test finds only its own process.
  const sleep = `sleep 61.${process.pid}`;
  await Bun.write(`${folder}/check.sh`, `#!/bin/sh\necho "$@" >> checks.txt\n${sleep}\n`);
  const pollAt = (stop: AbortSignal) => pollRungs(db, github.github, control.config, ({ error }) => warnings.push(error.message), () => 2_000, stop);
  await pollAt(noStop);
  report();
  const stop = new AbortController();
  const poll = pollAt(stop.signal);
  for (const deadline = Date.now() + 20_000; (await checks()).length === 0; await Bun.sleep(20)) {
    if (Date.now() > deadline) throw new Error("The QA check did not start in 20 seconds.");
  }
  stop.abort();
  await poll;
  expect(Bun.spawnSync(["pgrep", "-f", `^${sleep}$`]).stdout.toString()).toBe("");
  expect(db.query("SELECT * FROM qa_check_run").all()).toEqual([]);
  expect(stageOf()).toMatchObject({ kind: "qa-check", rung: "dev", reason: "QA passed on dev, waiting for the QA check" });

  await Bun.write(`${folder}/check.sh`, `#!/bin/sh\necho "$@" >> checks.txt\nexit 0\n`);
  await pollAt(noStop);
  expect(await checks()).toEqual([merge, merge]);
  expect(db.query("SELECT exit_code, failure FROM qa_check_run").all()).toEqual([{ exit_code: 0, failure: null }]);
  expect(warnings).toEqual([]);
  telemetry.stop();
}, 60_000);
