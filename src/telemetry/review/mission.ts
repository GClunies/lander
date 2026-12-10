import type { Config } from "../../core/config/load.ts";
import { gatesOf } from "../../core/config/gates.ts";
import type { SkillName } from "../../core/config/user-file.ts";
import { type Candidate, lastReviewMission, recordReview } from "../../core/review-queue.ts";
import type { MissionRow } from "../../core/mission.ts";
import type { Mission, RexBlockId } from "../../harness/contract.ts";
import { type Control, missionOf, parallelRule, stopOnFaults, worktree } from "../mission.ts";

type Repo = Config["repos"][number];
type PullRequest = Pick<Candidate, "github_repo" | "number" | "title" | "author" | "url">;

/** The writing preference when the config names no writing skill. */
const plainWriting = "Write it in a human tone and in simple English, with a practical example only if the reader needs one, and with no filler.";

/** The Repo of the config that names the GitHub repository of the PR. GitHub matches the names of repositories in any case. */
function repoOf(config: Config, pr: PullRequest): Repo {
  const repo = config.repos.find(({ github }) => github.some((name) => name.toLowerCase() === pr.github_repo.toLowerCase()));
  if (repo === undefined) throw new Error(`config.toml has no Repo with the GitHub repository ${pr.github_repo}.`);
  return repo;
}

/** Whether a review of the PR waits for the yes of the user: the gate `post_review` of its Repo is "ask". */
function waitsForYes(config: Config, pr: PullRequest): boolean {
  return gatesOf(config.gates, pr.github_repo, repoOf(config, pr)).post_review === "ask";
}

/** The first prompt of a review: the PR, the writing skill, and when to post. It states no method. */
function firstPrompt(pr: PullRequest, writingSkill: SkillName | undefined, ask: boolean): string {
  const writing = writingSkill === undefined ? plainWriting : `Load the skill \`${writingSkill}\` before you write it.`;
  const post = ask
    ? "Post nothing to GitHub before the yes of the user. Show the draft in this chat, so that the user can read it and ask you to change it. When the user says yes, Lander tells you, and then you post the review on GitHub."
    : "Post the review on GitHub when the draft is done.";
  return [`Your review is the PR ${pr.github_repo}#${pr.number} of ${pr.author}: ${pr.title}`, pr.url, "", `Write a draft review of the PR. ${writing}`, "", post, "", parallelRule].join("\n");
}

/**
 * Starts the review mission of the PR: a worktree at the HEAD of the Repo, a new session in a new Rex tab with the review skill of the
 * harness, and its first prompt. Then it writes the `mission` row and the `review_mission` row, and closes the tab of the review before
 * it, so each review has a fresh context, as `docs/harness-spike.md` recommends. A fault of the checks of `lander doctor` stops the start.
 */
export async function startReview(control: Control, pr: PullRequest, close: (block: RexBlockId) => Promise<void>): Promise<{ id: number; mission: Mission }> {
  const started_at = control.now();
  const repo = repoOf(control.config, pr);
  await stopOnFaults(control, repo);
  const harness = control.config.mission.harness;
  const { command, review_skill, writing_skill } = control.config.harness[harness];
  const folder = await worktree(control.home, repo, `review-${pr.github_repo.replace("/", "-").toLowerCase()}-${pr.number}`, ["--detach"]);
  const before = lastReviewMission(control.db);
  const prompt = firstPrompt(pr, writing_skill, waitsForYes(control.config, pr));
  const mission = await control.adapterFor(harness).start({ command, folder, prompt, ...(review_skill === undefined ? {} : { skill: review_skill }) });
  const id = recordReview(control.db, { repo: repo.name, harness, ...mission, started_at, github_repo: pr.github_repo, number: pr.number });
  if (before !== undefined) await close(missionOf(before).block);
  return { id, mission };
}

/**
 * Gives the yes of the user to the review mission of the PR, so the mission posts its draft. It gives false and delivers nothing when the
 * gate `post_review` is "auto", because the mission posts by itself then.
 */
export async function giveYes(control: Control, pr: PullRequest, row: MissionRow): Promise<boolean> {
  if (!waitsForYes(control.config, pr)) return false;
  await control.adapterFor(row.harness).deliver(missionOf(row), `The user says yes to your draft review of ${pr.github_repo}#${pr.number}. Post it on GitHub now.`);
  return true;
}
