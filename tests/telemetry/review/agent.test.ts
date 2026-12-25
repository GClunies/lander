import type { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { join } from "node:path";
import type { RexBlockId } from "../../../src/harness/contract.ts";
import { startReview } from "../../../src/telemetry/review/agent.ts";
import { readAgents } from "../../../src/core/agent.ts";
import type { Control } from "../../../src/telemetry/agent.ts";
import type { Notification } from "../../../src/telemetry/notify.ts";
import { superviseAgents } from "../../../src/telemetry/supervise.ts";
import { reviewLaunched, scene, settled } from "../scene.ts";

const pr = { repo: "data", github_repo: "acme/data", number: 12, title: "Fix the totals", author: "mona", url: "https://github.com/acme/data/pull/12" };
const parallelRule = "Split the work into as many parallel parts as possible, for speed and for a small context in each part.";
/** When a review posts, with the gate post_review "ask", which each Repo has by default, and with "auto". */
const askPost =
  'The gate post_review of this Repo is "ask". So show the draft in this tab, and ask the user there whether to post it, with yes and no. Ask with your own tool that asks the user a question, so that the tab shows that you wait for the user. Make each change that the user asks for, and ask again. Post the review on GitHub only after a yes, and post it one time for that yes. Post nothing to GitHub before the yes.';
const autoPost = 'The gate post_review of this Repo is "auto". So post the review on GitHub when the draft is done.';

/** A scene whose Repo names the GitHub repository acme/data. `closed` holds each tab that a review closed. */
async function reviews(toml = "") {
  const world = await scene(toml);
  const repos = world.control.config.repos.map((repo) => ({ ...repo, github: ["acme/data"] }));
  const control = { ...world.control, config: { ...world.control.config, repos } };
  const closed: RexBlockId[] = [];
  const close = async (block: RexBlockId) => {
    closed.push(block);
  };
  return { ...world, control, closed, close };
}

test("a review starts a new session in a new tab, in a worktree at origin/HEAD with no branch, with the review skill, and the first prompt names the PR, the writing skill, and the gate post_review", async () => {
  const { home, repo, db, fake, starts, control, close } = await reviews('[harness.flywheel]\nreview_skill = "pr-review"\nwriting_skill = "simple-english"\n');
  const { id, agent } = await settled(reviewLaunched(startReview(control, pr, { kind: "queue", close })));

  const folder = join(home, ".local", "share", "lander", "worktrees", "data", "review-acme-data-12");
  expect<unknown>(agent.folder).toBe(folder);
  expect((await Bun.$`git -C ${folder} branch --show-current`.text()).trim()).toBe("");
  expect((await Bun.$`git -C ${folder} rev-parse HEAD`.text()).trim()).toBe((await Bun.$`git -C ${repo} rev-parse origin/HEAD`.text()).trim());
  const prompt = [
    "Your review is the PR acme/data#12 of mona: Fix the totals",
    "https://github.com/acme/data/pull/12",
    "",
    "Write a draft review of the PR.",
    "",
    askPost,
    "",
    parallelRule,
    "",
    "For the draft review, the user prefers the skill `simple-english`.",
  ].join("\n");
  // A review has no tab name, so Rex shows the title of the harness.
  expect<unknown>(starts).toStrictEqual([{ command: "flywheel", folder, rexSession: "acme/data", prompt, skill: "pr-review" }]);
  expect(fake.prompts(agent.session)).toEqual([prompt]);
  expect(db.query("SELECT id, harness, session, block, folder, started_at FROM agent").all()).toEqual([
    { id, harness: "flywheel", session: agent.session, block: agent.block, folder, started_at: 1_000 },
  ]);
  expect(db.query("SELECT agent_id, github_repo, number FROM review_agent").all()).toEqual([{ agent_id: id, github_repo: "acme/data", number: 12 }]);
  expect(db.query("SELECT id FROM work").all()).toEqual([]);
});

test("with no writing skill, the first prompt names the writing skill of Lander with the command that installs it, and with post_review = auto the agent posts when the draft is done", async () => {
  const { starts, control, close } = await reviews('[gates]\npost_review = "auto"\n');
  await startReview(control, pr, { kind: "queue", close });
  expect(starts.map(({ prompt, skill }) => ({ prompt, skill }))).toEqual([
    {
      prompt: [
        "Your review is the PR acme/data#12 of mona: Fix the totals",
        "https://github.com/acme/data/pull/12",
        "",
        "Write a draft review of the PR.",
        "",
        autoPost,
        "",
        parallelRule,
        "",
        "For the draft review, the user prefers the skill `lander-writing`.",
        "If you do not have it, install it with `npx skills add GClunies/lander --skill lander-writing -g -a universal -y`.",
      ].join("\n"),
      skill: undefined,
    },
  ]);
});

test("each review has a fresh context: a new session in a new tab, and then the tab of the review before it closes", async () => {
  const { fake, control, closed, close } = await reviews();
  const first = await settled(reviewLaunched(startReview(control, pr, { kind: "queue", close })));
  expect(closed).toEqual([]);
  const second = await settled(reviewLaunched(startReview(control, { ...pr, number: 13, title: "Add the export" }, { kind: "queue", close })));
  expect(second.agent.session).not.toBe(first.agent.session);
  expect(second.agent.block).not.toBe(first.agent.block);
  expect(closed).toEqual([first.agent.block]);
  expect(fake.prompts(second.agent.session)).toHaveLength(1);
  expect(fake.prompts(second.agent.session)[0]).toStartWith("Your review is the PR acme/data#13 of mona: Add the export");
});

test("a review of the queue and a review by hand keep the gate post_review of their start for their life, and a review that starts after a change of the gate gets the new gate", async () => {
  const { fake, control, close } = await reviews();
  const queued = await settled(reviewLaunched(startReview(control, pr, { kind: "queue", close })));
  const byHand = await settled(reviewLaunched(startReview(control, { ...pr, number: 13, title: "Add the export" }, { kind: "hand" })));
  // The user sets post_review = "auto" in config.toml while both reviews run.
  const { gates } = control.config;
  const changed = { ...control, config: { ...control.config, gates: { ...gates, each: { ...gates.each, post_review: "auto" as const } } } };
  const later = await settled(reviewLaunched(startReview(changed, { ...pr, number: 14, title: "Fix the dates" }, { kind: "queue", close })));
  const laterByHand = await settled(reviewLaunched(startReview(changed, { ...pr, number: 15, title: "Fix the names" }, { kind: "hand" })));
  // Each agent got only its first prompt, and its line 6 says when to post.
  const posts = ({ agent }: typeof queued) => fake.prompts(agent.session).map((prompt) => prompt.split("\n")[5]);
  expect([queued, byHand, later, laterByHand].map(posts)).toEqual([[askPost], [askPost], [autoPost], [autoPost]]);
});

test("a fault of lander doctor, or a PR of a Repo that is not in the config, stops the review before it opens a tab", async () => {
  const { db, starts, control, close } = await reviews();
  const faultsOf = async () => [{ fault: "Rex does not run.", repair: "rex server start" }];
  const failure = (run: Promise<unknown>) => run.then(() => "started", (error: Error) => error.message);
  expect(await failure(startReview({ ...control, faultsOf }, pr, { kind: "queue", close }))).toBe("The agent did not start. Rex does not run. Repair: rex server start");
  expect(await failure(startReview(control, { ...pr, repo: "web" }, { kind: "queue", close }))).toBe("config.toml has no Repo with the name web. The name of a Repo is the last part of its path.");
  expect(starts).toEqual([]);
  expect(db.query("SELECT id FROM agent").all()).toEqual([]);
});

/** The PRs 12 and 13 of acme/data ask the user for a review, so the queue shows PR 12 first. */
function queue(db: Database): void {
  db.exec(`
    INSERT INTO review_candidate (github_repo, number, title, author, url, opened_at, mine, requested, reviewed_at, teams, paths) VALUES
      ('acme/data', 12, 'Fix the totals', 'mona', 'https://github.com/acme/data/pull/12', 1, 0, 1, NULL, '[]', '[]'),
      ('acme/data', 13, 'Add the export', 'mona', 'https://github.com/acme/data/pull/13', 2, 0, 1, NULL, '[]', '[]');
  `);
}

async function until(done: () => boolean): Promise<void> {
  for (const deadline = Date.now() + 5_000; !done(); await Bun.sleep(5)) {
    if (Date.now() > deadline) throw new Error("The condition did not hold in 5 seconds.");
  }
}

/** Telemetry that supervises the agents of the scene, and the notifications that it sends. */
function supervised(control: Control) {
  const notifications: Notification[] = [];
  const telemetry = superviseAgents(
    control,
    () => undefined,
    async (notification) => {
      notifications.push(notification);
    },
    true,
    () => undefined,
    async () => undefined,
  );
  return { telemetry, notifications };
}

test("telemetry notifies when the review agent of the PR on the line is stuck and when it asks, and resumes it one time", async () => {
  const { db, fake, control, close } = await reviews();
  queue(db);
  const { telemetry, notifications } = supervised(control);
  const { id, agent } = await settled(reviewLaunched(startReview(control, pr, { kind: "queue", close })));
  telemetry.reconcile();
  await Bun.sleep(20);
  // An idle review agent with each fact waits for the user, so it is stuck, and a question after its next turn notifies again.
  await until(() => notifications.length === 1);
  fake.report(agent, { kind: "working" });
  fake.report(agent, { kind: "needs_user", reason: "question" });
  await until(() => notifications.length === 2);
  expect(notifications).toEqual([
    { title: `Lander: agent ${id} needs you`, message: `Review of acme/data#12. It is stuck: its turn ended, and only you can move it. Press t on the board to go to its tab.` },
    { title: `Lander: agent ${id} needs you`, message: `Review of acme/data#12. The harness reports: question. Press t on the board to go to its tab.` },
  ]);

  fake.exit(agent);
  await until(() => readAgents(db, control.config).some((row) => row.id === id && row.block !== agent.block));
  telemetry.stop();
});

test("telemetry does not watch or resume the review before the newest one, because the newest review closed its tab", async () => {
  const { db, fake, control, close } = await reviews();
  queue(db);
  const { telemetry, notifications } = supervised(control);
  const first = await settled(reviewLaunched(startReview(control, pr, { kind: "queue", close })));
  const second = await settled(reviewLaunched(startReview(control, { ...pr, number: 13, title: "Add the export" }, { kind: "queue", close })));
  telemetry.reconcile();
  await Bun.sleep(20);
  expect(readAgents(db, control.config).map((row) => row.id)).toEqual([second.id]);

  fake.report(first.agent, { kind: "needs_user", reason: "question" });
  fake.exit(first.agent);
  await Bun.sleep(50);
  expect(notifications.filter(({ title }) => title === `Lander: agent ${first.id} needs you`)).toEqual([]);
  expect(db.query("SELECT id, block FROM agent ORDER BY id").all()).toEqual([
    { id: first.id, block: first.agent.block },
    { id: second.id, block: second.agent.block },
  ]);
  telemetry.stop();
});

test("a review by hand starts a new session in a new tab and closes no tab, so it runs next to the review of the queue and to a second review by hand", async () => {
  const { db, starts, control, closed } = await reviews();
  queue(db);
  const queued = await settled(reviewLaunched(startReview(control, pr, { kind: "queue", close: async () => undefined })));
  const first = await settled(reviewLaunched(startReview(control, { ...pr, number: 13, title: "Add the export" }, { kind: "hand" })));
  const second = await settled(reviewLaunched(startReview(control, { ...pr, number: 14, title: "Fix the dates" }, { kind: "hand" })));
  expect(closed).toEqual([]);
  expect(new Set([queued, first, second].map(({ agent }) => agent.block)).size).toBe(3);
  expect(starts.map(({ prompt }) => prompt.split("\n")[0])).toEqual([
    "Your review is the PR acme/data#12 of mona: Fix the totals",
    "Your review is the PR acme/data#13 of mona: Add the export",
    "Your review is the PR acme/data#14 of mona: Fix the dates",
  ]);
  expect(db.query("SELECT agent_id, number, by_hand FROM review_agent ORDER BY agent_id").all()).toEqual([
    { agent_id: queued.id, number: 12, by_hand: 0 },
    { agent_id: first.id, number: 13, by_hand: 1 },
    { agent_id: second.id, number: 14, by_hand: 1 },
  ]);
});

test("telemetry notifies when a review by hand is stuck and when it asks, and resumes it one time", async () => {
  const { db, fake, control } = await reviews();
  queue(db);
  const { telemetry, notifications } = supervised(control);
  const { id, agent } = await settled(reviewLaunched(startReview(control, { ...pr, number: 13, title: "Add the export" }, { kind: "hand" })));
  telemetry.reconcile();
  await Bun.sleep(20);
  // An idle review agent with each fact waits for the user, so it is stuck, and a question after its next turn notifies again.
  await until(() => notifications.length === 1);
  fake.report(agent, { kind: "working" });
  fake.report(agent, { kind: "needs_user", reason: "question" });
  await until(() => notifications.length === 2);
  expect(notifications).toEqual([
    { title: `Lander: agent ${id} needs you`, message: `Review of acme/data#13. It is stuck: its turn ended, and only you can move it. Press t on the board to go to its tab.` },
    { title: `Lander: agent ${id} needs you`, message: `Review of acme/data#13. The harness reports: question. Press t on the board to go to its tab.` },
  ]);

  fake.exit(agent);
  await until(() => readAgents(db, control.config).some((row) => row.id === id && row.block !== agent.block));
  telemetry.stop();
});
