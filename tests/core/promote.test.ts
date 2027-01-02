import { expect, test } from "bun:test";
import { sayPromoteYes } from "../../src/core/promote.ts";
import { recordRungs } from "../../src/core/rungs/rungs.ts";
import { readIssueDetail, readWork } from "../../src/core/work.ts";
import { superviseAgents } from "../../src/telemetry/supervise.ts";
import { billing, scene, startAgent } from "../telemetry/scene.ts";

/** Three rungs: the merge puts a commit on dev, the agent starts a workflow for staging, and it runs a command for prod. */
const threeRungs = `[[rungs]]
name = "dev"
live = [{ kind = "branch", branch = "develop" }]
promote = { kind = "none" }

[[rungs]]
name = "staging"
live = [{ kind = "branch", branch = "staging" }]
promote = { kind = "workflow", workflow = "promote.yml" }

[[rungs]]
name = "prod"
live = [{ kind = "branch", branch = "main" }]
promote = { kind = "command", command = "./scripts/promote.sh" }
`;

const merge = "a".repeat(40);
const promotion = (rung: string) => `[Lander] Automatic message, not from the user.\n\nSignal 1 from Lander, for #14: the merge commit aaaaaaa of PR 12 can go to ${rung}.\nDo: Promote it.\nLink: https://github.com/acme/data/pull/12`;

async function until(done: () => boolean): Promise<void> {
  for (const deadline = Date.now() + 5_000; !done(); await Bun.sleep(5)) {
    if (Date.now() > deadline) throw new Error("The condition did not hold in 5 seconds.");
  }
}

/** The agent of #14 with its PR 12, which merged and passed QA on the rungs before `rung`, and telemetry that supervises it. */
async function passedBefore(rung: "staging" | "prod", toml = "") {
  const world = await scene(toml, threeRungs);
  const { id, agent } = await startAgent(world.control, { kind: "issue", reference: "#14" });
  world.db.run(
    "INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state, merge_sha, push_runs_read) VALUES (1, 'acme/data', 12, 'change', (SELECT id FROM work WHERE agent_id = ?), 1500, 'h1', 1500, 'merged', ?, 1)",
    [id, merge],
  );
  recordRungs(world.db, world.control.config.repos);
  for (const name of rung === "staging" ? ["dev"] : ["dev", "staging"]) {
    world.db.run("INSERT INTO deployment (rung_id, commit_sha) SELECT id, ? FROM rung WHERE name = ?", [merge, name]);
    world.db.run("INSERT INTO qa_run (work_id, rung_id, commit_sha, result, reported_at) SELECT 1, id, ?, 'pass', 0 FROM rung WHERE name = ?", [merge, name]);
  }
  const telemetry = superviseAgents(world.control, () => undefined, undefined, true, () => undefined, async () => undefined);
  const facts = () => world.fake.prompts(agent.session).slice(1);
  const stageOf = () => readWork(world.db, world.control.config).issues[0]?.stage;
  const reconcile = async () => {
    telemetry.reconcile();
    await Bun.sleep(30);
  };
  return { ...world, telemetry, facts, stageOf, reconcile };
}

test("the first prompt names the promotion that the team prefers for each rung that has one", async () => {
  const { starts, telemetry } = await passedBefore("staging");
  expect(starts[0]?.prompt).toContain(
    [
      "After the merge, the merge commit climbs the rungs dev, staging, prod. Lander tells you when it can go to a rung, and when it is live there. To promote it, the team prefers:",
      "- staging: a run of the workflow `promote.yml`.",
      "- prod: a run of the command `./scripts/promote.sh`.",
    ].join("\n"),
  );
  telemetry.stop();
});

test("a merge commit that passed QA on dev can go to staging at once, because the gate promote_prod is only for prod", async () => {
  const { stageOf, facts, reconcile, telemetry } = await passedBefore("staging");
  await reconcile();
  expect(stageOf()).toMatchObject({ kind: "qa-passed", rung: "dev", reason: "QA passed on dev, waiting for staging" });
  await until(() => facts().length === 1);
  expect(facts()).toEqual([promotion("staging")]);
  await reconcile();
  expect(facts()).toHaveLength(1);
  telemetry.stop();
});

test('with promote_prod = "ask", a promotion with no PR waits on the board for y, and the agent gets the fact after the yes', async () => {
  const { db, control, stageOf, facts, reconcile, telemetry } = await passedBefore("prod");
  await reconcile();
  const waiting = stageOf();
  expect(waiting).toMatchObject({ kind: "qa-passed", rung: "staging", waits: { kind: "yes" }, reason: "press y to allow the promotion to prod" });
  expect<unknown>(readIssueDetail(db, control.config, 1).stage).toEqual(waiting);
  expect(facts()).toEqual([]);

  expect(waiting === undefined ? undefined : sayPromoteYes(db, control.config, waiting, 3_000)).toBe("prod");
  expect(db.query("SELECT rung.name, commit_sha, said_at FROM promote_yes JOIN rung ON rung.id = promote_yes.rung_id").all()).toEqual([
    { name: "prod", commit_sha: merge, said_at: 3_000 },
  ]);
  await reconcile();
  await until(() => facts().length === 1);
  expect(facts()).toEqual([promotion("prod")]);
  const after = stageOf();
  expect(after).toMatchObject({ kind: "qa-passed", rung: "staging", waits: { kind: "agent" }, reason: "QA passed on staging, waiting for prod" });
  expect(after === undefined ? undefined : sayPromoteYes(db, control.config, after, 4_000)).toBeUndefined();
  telemetry.stop();
});

test('with promote_prod = "auto", a promotion to prod waits for no yes', async () => {
  const { db, control, stageOf, facts, reconcile, telemetry } = await passedBefore("prod", '[gates]\npromote_prod = "auto"\n');
  await reconcile();
  const result = stageOf();
  expect(result).toMatchObject({ kind: "qa-passed", rung: "staging", reason: "QA passed on staging, waiting for prod" });
  expect(result === undefined ? undefined : sayPromoteYes(db, control.config, result, 3_000)).toBeUndefined();
  await until(() => facts().length === 1);
  expect(facts()).toEqual([promotion("prod")]);
  telemetry.stop();
});

test("an unanswered thread on a promotion PR reaches each agent once per head after CI passes, naming only its carried Issues", async () => {
  const { db, control, fake } = await billing("", false);
  const project = await startAgent(control, { kind: "project", reference: "Billing", repo: undefined });
  const other = await startAgent(control, { kind: "issue", reference: "#14" });
  db.exec(`
    INSERT INTO rung (id, repo_id, name) VALUES (1, 1, 'prod');
    INSERT INTO pull_request (id, github_repo, number, role, rung_id, opened_at, head_sha, head_committed_at, state)
      VALUES (1, 'acme/data', 33, 'promotion', 1, 1500, 'abcdef0123', 1500, 'open');
    INSERT INTO promotion_work (pull_request_id, work_id) SELECT 1, id FROM work WHERE issue_id IN (1, 21, 22);
    INSERT INTO thread (id, source_id, pull_request_id, resolved) VALUES (1, 't1', 1, 0);
    INSERT INTO comment (source_id, thread_id, author, author_kind, body, posted_at) VALUES ('c1', 1, 'alice', 'person', 'Check the total.', 2000);
    INSERT INTO check_run (pull_request_id, commit_sha, name, state) VALUES (1, 'abcdef0123', 'test', 'running');
  `);
  const telemetry = superviseAgents(control, () => undefined, undefined, true, () => undefined, async () => undefined);
  const facts = () => fake.prompts(project.agent.session).slice(1);
  const otherFacts = () => fake.prompts(other.agent.session).slice(1);
  const unanswered = (id: number, target: string, head: string) =>
    `[Lander] Automatic message, not from the user.\n\nSignal ${id} from GitHub, for ${target}: CI passed on PR 33 at ${head}, and a review thread has no answer.\nDo: Answer the thread with a change, a reply, or both.\nLink: https://github.com/acme/data/pull/33`;
  telemetry.reconcile();
  expect(db.query("SELECT id FROM signal").all()).toEqual([]);
  db.run("UPDATE check_run SET state = 'passed'");
  telemetry.reconcile();
  telemetry.reconcile();
  expect(db.query("SELECT step, head_sha FROM signal").all()).toEqual([{ step: "qa", head_sha: "abcdef0123" }]);
  await until(() => facts().length === 1 && otherFacts().length === 1);
  expect(otherFacts()).toEqual([unanswered(1, "#14", "abcdef0")]);
  db.run("UPDATE pull_request SET head_sha = 'abcdef0456', head_committed_at = 2400");
  db.run("INSERT INTO check_run (pull_request_id, commit_sha, name, state) VALUES (1, 'abcdef0456', 'test', 'passed')");
  db.run("INSERT INTO comment (source_id, thread_id, author, author_kind, body, posted_at) VALUES ('c2', 1, 'alice', 'person', 'Check the tax too.', 2500)");
  telemetry.reconcile();
  await until(() => facts().length === 2);
  expect(facts()).toEqual([unanswered(1, "#21, #22", "abcdef0"), unanswered(2, "#21, #22", "abcdef0")]);
  telemetry.stop();
});
