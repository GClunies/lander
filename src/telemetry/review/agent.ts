import type { Config } from "../../core/config/load.ts";
import { gatesOf } from "../../core/config/gates.ts";
import type { SkillName } from "../../core/config/user-file.ts";
import { type Candidate, claimReview, lastReviewAgent, releaseReview } from "../../core/review-queue.ts";
import type { AgentRow } from "../../core/agent.ts";
import type { RexBlockId } from "../../harness/contract.ts";
import { type Launched, launch } from "../launch.ts";
import { type Control, agentOf, repoNamed } from "../agent.ts";
import { parallelRule, writingPreference } from "../prompt.ts";

type PullRequest = Pick<Candidate, "repo" | "github_repo" | "number" | "title" | "author" | "url">;

/** Whether a review of the PR waits for the yes of the user: the gate `post_review` of its Repo is "ask". */
function waitsForYes(config: Config, pr: PullRequest): boolean {
  return gatesOf(config.gates, pr.github_repo, repoNamed(config, pr.repo)).post_review === "ask";
}

/** The first prompt of a review: the PR, when to post, and the writing skill that the user prefers. It states no method. */
function firstPrompt(pr: PullRequest, writingSkill: SkillName | undefined, ask: boolean): string {
  const post = ask
    ? "Post nothing to GitHub before the yes of the user. Show the draft in this chat, so that the user can read it and ask you to change it. When the user says yes, Lander tells you, and then you post the review on GitHub."
    : "Post the review on GitHub when the draft is done.";
  return [
    `Your review is the PR ${pr.github_repo}#${pr.number} of ${pr.author}: ${pr.title}`,
    pr.url,
    "",
    "Write a draft review of the PR.",
    "",
    post,
    "",
    parallelRule,
    "",
    ...writingPreference("the draft review", writingSkill),
  ].join("\n");
}

/** How a review starts: from the line of the queue, which closes the tab of the review of the queue before it, or by hand, which closes no tab. */
export type Origin = { readonly kind: "queue"; readonly close: (block: RexBlockId) => Promise<void> } | { readonly kind: "hand" };

/** What a start of a review did: it started a review agent, or the PR has a review agent that runs already. */
export type ReviewStart = { readonly kind: "started"; readonly launched: Launched } | { readonly kind: "running"; readonly row: AgentRow };

/** Whether a process with the ID runs. The signal 0 tests the process and sends nothing. */
export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    // No process has the ID, or the process belongs to another user, so it holds no claim of Lander.
    return false;
  }
}

/**
 * Starts the review agent of the PR: a worktree at the HEAD of the Repo, a new session in a new Rex tab with the review skill of the
 * harness, and its first prompt. Then it writes the `agent` row and the `review_agent` row. A review of the queue closes the tab of
 * the review of the queue before it, so each review has a fresh context, as `docs/harness-spike.md` recommends. A review by hand has its
 * own new session too, and it closes no tab, so it runs next to the review of the queue and the other reviews by hand. A fault of the
 * checks of `lander doctor` stops the start.
 *
 * The start claims the PR before the tab opens, and it removes the claim when it wrote the `agent` row or failed. So a PR whose review
 * agent runs gets no second one, and a second start of the PR during the first one fails with the reason.
 */
export async function startReview(control: Control, pr: PullRequest, origin: Origin): Promise<ReviewStart> {
  const { db, config } = control;
  const repo = repoNamed(config, pr.repo);
  const claim = claimReview(db, config.review_queue, config.repos, pr, process.pid, isAlive);
  if (claim.kind === "running") return { kind: "running", row: claim.agent };
  if (claim.kind === "starting") throw new Error(`A review of ${pr.github_repo}#${pr.number} starts already. Its tab opens when that start ends.`);
  try {
    const ask = waitsForYes(config, pr);
    const before = origin.kind === "queue" ? lastReviewAgent(db) : undefined;
    const place = { kind: "detached", name: `review-${pr.github_repo.replace("/", "-").toLowerCase()}-${pr.number}` } as const;
    const launched = await launch(control, repo, place, "manual", (settings) => ({
      skill: settings.review_skill,
      prompt: firstPrompt(pr, settings.writing_skill, ask),
      subject: { kind: "review", github_repo: pr.github_repo, number: pr.number, by_hand: origin.kind === "hand" },
      tabName: undefined,
    }));
    if (origin.kind === "queue" && before !== undefined) await origin.close(agentOf(before).block);
    return { kind: "started", launched };
  } finally {
    releaseReview(db, pr, process.pid);
  }
}

/**
 * Gives the yes of the user to the review agent of the PR, so the agent posts its draft. It gives false and delivers nothing when the
 * gate `post_review` is "auto", because the agent posts by itself then.
 */
export async function giveYes(control: Control, pr: PullRequest, row: AgentRow): Promise<boolean> {
  if (!waitsForYes(control.config, pr)) return false;
  const agent = agentOf(row);
  if (!("session" in agent)) throw new Error(`Agent ${row.id} has no session yet, so it cannot get the yes. Try again when its harness has taken the first prompt.`);
  await control.adapterFor(row.harness).deliver(agent, `The user says yes to your draft review of ${pr.github_repo}#${pr.number}. Post it on GitHub now.`);
  return true;
}
