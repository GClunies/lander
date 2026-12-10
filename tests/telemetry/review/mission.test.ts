import { expect, test } from "bun:test";
import { join } from "node:path";
import type { RexBlockId } from "../../../src/harness/contract.ts";
import { giveYes, startReview } from "../../../src/telemetry/review/mission.ts";
import { lastReviewMission } from "../../../src/core/review-queue.ts";
import { scene } from "../scene.ts";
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
  const { id, mission } = await startReview(control, pr, close);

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
  await startReview(control, pr, close);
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
  const first = await startReview(control, pr, close);
  expect(closed).toEqual([]);
  const second = await startReview(control, { ...pr, number: 13, title: "Add the export" }, close);
  expect(second.mission.session).not.toBe(first.mission.session);
  expect(second.mission.block).not.toBe(first.mission.block);
  expect(closed).toEqual([first.mission.block]);
  expect(fake.prompts(second.mission.session)).toHaveLength(1);
  expect(fake.prompts(second.mission.session)[0]).toStartWith("Your review is the PR acme/data#13 of mona: Add the export");
});

test("the yes of the user goes to the review mission as a fact, and with post_review = auto Lander gives nothing", async () => {
  const ask = await reviews();
  const { mission } = await startReview(ask.control, pr, ask.close);
  const row = lastReviewMission(ask.db);
  if (row === undefined) throw new Error("No review mission.");
  expect(await giveYes(ask.control, pr, row)).toBe(true);
  expect(ask.fake.prompts(mission.session).slice(1)).toEqual(["The user says yes to your draft review of acme/data#12. Post it on GitHub now."]);

  const auto = await reviews('[gates."acme/*"]\npost_review = "auto"\n');
  const started = await startReview(auto.control, pr, auto.close);
  const autoRow = lastReviewMission(auto.db);
  if (autoRow === undefined) throw new Error("No review mission.");
  expect(await giveYes(auto.control, pr, autoRow)).toBe(false);
  expect(auto.fake.prompts(started.mission.session)).toHaveLength(1);
});

test("a fault of lander doctor, or a PR of a Repo that is not in the config, stops the review before it opens a tab", async () => {
  const { db, starts, control, close } = await reviews();
  const faultsOf = async () => [{ fault: "Rex does not run.", repair: "rex server start" }];
  const failure = (run: Promise<unknown>) => run.then(() => "started", (error: Error) => error.message);
  expect(await failure(startReview({ ...control, faultsOf }, pr, close))).toBe("The mission did not start. Rex does not run. Repair: rex server start");
  expect(await failure(startReview(control, { ...pr, repo: "web" }, close))).toBe("config.toml has no Repo with the name web. The name of a Repo is the last part of its path.");
  expect(starts).toEqual([]);
  expect(db.query("SELECT id FROM mission").all()).toEqual([]);
});
