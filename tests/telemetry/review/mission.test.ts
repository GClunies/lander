import type { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { join } from "node:path";
import type { RexBlockId } from "../../../src/harness/contract.ts";
import { giveYes, startReview } from "../../../src/telemetry/review/mission.ts";
import { readMissions } from "../../../src/core/mission.ts";
import { lastReviewMission } from "../../../src/core/review-queue.ts";
import type { Control } from "../../../src/telemetry/mission.ts";
import type { Notification } from "../../../src/telemetry/notify.ts";
import { superviseMissions } from "../../../src/telemetry/supervise.ts";
import { reviewLaunched, scene, settled } from "../scene.ts";
import writingSkill from "../../../skills/lander-writing/SKILL.md" with { type: "text" };

const pr = { repo: "data", github_repo: "acme/data", number: 12, title: "Fix the totals", author: "mona", url: "https://github.com/acme/data/pull/12" };
const parallelRule = "Split the work into as many parallel parts as possible, for speed and for a small context in each part.";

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

test("a review starts a new session in a new tab, in a worktree at the HEAD of the Repo, with the review skill, and the first prompt names the PR, the writing skill, and the yes", async () => {
  const { home, repo, db, fake, starts, control, close } = await reviews('[harness.flywheel]\nreview_skill = "pr-review"\nwriting_skill = "simple-english"\n');
  const { id, mission } = await settled(reviewLaunched(startReview(control, pr, { kind: "queue", close })));

  const folder = join(home, ".local", "share", "lander", "worktrees", "data", "review-acme-data-12");
  expect<unknown>(mission.folder).toBe(folder);
  expect((await Bun.$`git -C ${folder} branch --show-current`.text()).trim()).toBe("");
  expect((await Bun.$`git -C ${folder} rev-parse HEAD`.text()).trim()).toBe((await Bun.$`git -C ${repo} rev-parse HEAD`.text()).trim());
  const prompt = [
    "Your review is the PR acme/data#12 of mona: Fix the totals",
    "https://github.com/acme/data/pull/12",
    "",
    "Write a draft review of the PR.",
    "",
    "Post nothing to GitHub before the yes of the user. Show the draft in this chat, so that the user can read it and ask you to change it. When the user says yes, Lander tells you, and then you post the review on GitHub.",
    "",
    parallelRule,
    "",
    "For the draft review, the user prefers the skill `simple-english`.",
  ].join("\n");
  expect<unknown>(starts).toEqual([{ command: "flywheel", folder, prompt, skill: "pr-review" }]);
  expect(fake.prompts(mission.session)).toEqual([prompt]);
  expect(db.query("SELECT id, harness, start, session, block, folder, started_at FROM mission").all()).toEqual([
    { id, harness: "flywheel", start: "manual", session: mission.session, block: mission.block, folder, started_at: 1_000 },
  ]);
  expect(db.query("SELECT mission_id, github_repo, number FROM review_mission").all()).toEqual([{ mission_id: id, github_repo: "acme/data", number: 12 }]);
  expect(db.query("SELECT id FROM payload").all()).toEqual([]);
});

test("with no writing skill, the first prompt gives the writing skill of Lander, and with post_review = auto the mission posts when the draft is done", async () => {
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
        "Post the review on GitHub when the draft is done.",
        "",
        parallelRule,
        "",
        "For the draft review, the user prefers the writing skill of Lander, at the end of this prompt.",
        "",
        writingSkill.trimEnd(),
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
  expect(second.mission.session).not.toBe(first.mission.session);
  expect(second.mission.block).not.toBe(first.mission.block);
  expect(closed).toEqual([first.mission.block]);
  expect(fake.prompts(second.mission.session)).toHaveLength(1);
  expect(fake.prompts(second.mission.session)[0]).toStartWith("Your review is the PR acme/data#13 of mona: Add the export");
});

test("the yes of the user goes to the review mission as a fact, and with post_review = auto Lander gives nothing", async () => {
  const ask = await reviews();
  const { mission } = await settled(reviewLaunched(startReview(ask.control, pr, { kind: "queue", close: ask.close })));
  const row = lastReviewMission(ask.db);
  if (row === undefined) throw new Error("No review mission.");
  expect(await giveYes(ask.control, pr, row)).toBe(true);
  expect(ask.fake.prompts(mission.session).slice(1)).toEqual(["The user says yes to your draft review of acme/data#12. Post it on GitHub now."]);

  const auto = await reviews('[gates."acme/*"]\npost_review = "auto"\n');
  const started = await settled(reviewLaunched(startReview(auto.control, pr, { kind: "queue", close: auto.close })));
  const autoRow = lastReviewMission(auto.db);
  if (autoRow === undefined) throw new Error("No review mission.");
  expect(await giveYes(auto.control, pr, autoRow)).toBe(false);
  expect(auto.fake.prompts(started.mission.session)).toHaveLength(1);
});

test("a fault of lander doctor, or a PR of a Repo that is not in the config, stops the review before it opens a tab", async () => {
  const { db, starts, control, close } = await reviews();
  const faultsOf = async () => [{ fault: "Rex does not run.", repair: "rex server start" }];
  const failure = (run: Promise<unknown>) => run.then(() => "started", (error: Error) => error.message);
  expect(await failure(startReview({ ...control, faultsOf }, pr, { kind: "queue", close }))).toBe("The mission did not start. Rex does not run. Repair: rex server start");
  expect(await failure(startReview(control, { ...pr, repo: "web" }, { kind: "queue", close }))).toBe("config.toml has no Repo with the name web. The name of a Repo is the last part of its path.");
  expect(starts).toEqual([]);
  expect(db.query("SELECT id FROM mission").all()).toEqual([]);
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

/** Telemetry that supervises the missions of the scene, and the notifications that it sends. */
function supervised(control: Control) {
  const notifications: Notification[] = [];
  const telemetry = superviseMissions(control, () => undefined, async (notification) => {
    notifications.push(notification);
  });
  return { telemetry, notifications };
}

test("telemetry sends one notification for the review mission of the PR on the line, and resumes it one time", async () => {
  const { db, fake, control, close } = await reviews();
  queue(db);
  const { telemetry, notifications } = supervised(control);
  const { id, mission } = await settled(reviewLaunched(startReview(control, pr, { kind: "queue", close })));
  telemetry.reconcile();
  await Bun.sleep(20);
  fake.report(mission, { kind: "needs_user", reason: "question" });
  await until(() => notifications.length === 1);
  expect(notifications).toEqual([
    { title: `Lander: mission ${id} needs you`, message: `Review of acme/data#12. The harness reports: question. Press t on the board, or run: rex block focus ${mission.block}` },
  ]);

  fake.exit(mission);
  await until(() => readMissions(db, control.config).some((row) => row.id === id && row.block !== mission.block));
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
  expect(readMissions(db, control.config).map((row) => row.id)).toEqual([second.id]);

  fake.report(first.mission, { kind: "needs_user", reason: "question" });
  fake.exit(first.mission);
  await Bun.sleep(50);
  expect(notifications).toEqual([]);
  expect(db.query("SELECT id, block FROM mission ORDER BY id").all()).toEqual([
    { id: first.id, block: first.mission.block },
    { id: second.id, block: second.mission.block },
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
  expect(new Set([queued, first, second].map(({ mission }) => mission.block)).size).toBe(3);
  expect(starts.map(({ prompt }) => prompt.split("\n")[0])).toEqual([
    "Your review is the PR acme/data#12 of mona: Fix the totals",
    "Your review is the PR acme/data#13 of mona: Add the export",
    "Your review is the PR acme/data#14 of mona: Fix the dates",
  ]);
  expect(db.query("SELECT mission_id, number, by_hand FROM review_mission ORDER BY mission_id").all()).toEqual([
    { mission_id: queued.id, number: 12, by_hand: 0 },
    { mission_id: first.id, number: 13, by_hand: 1 },
    { mission_id: second.id, number: 14, by_hand: 1 },
  ]);
});

test("telemetry sends one notification for a review by hand, and resumes it one time", async () => {
  const { db, fake, control } = await reviews();
  queue(db);
  const { telemetry, notifications } = supervised(control);
  const { id, mission } = await settled(reviewLaunched(startReview(control, { ...pr, number: 13, title: "Add the export" }, { kind: "hand" })));
  telemetry.reconcile();
  await Bun.sleep(20);
  fake.report(mission, { kind: "needs_user", reason: "question" });
  await until(() => notifications.length === 1);
  expect(notifications).toEqual([
    { title: `Lander: mission ${id} needs you`, message: `Review of acme/data#13. The harness reports: question. Press t on the board, or run: rex block focus ${mission.block}` },
  ]);

  fake.exit(mission);
  await until(() => readMissions(db, control.config).some((row) => row.id === id && row.block !== mission.block));
  telemetry.stop();
});
