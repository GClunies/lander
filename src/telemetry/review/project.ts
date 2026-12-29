import { isAlive } from "../../core/agent.ts";
import type { SkillName } from "../../core/config/user-file.ts";
import { claimProjectReview, type ProjectReview, pullRequestIdsOf, releaseProjectReview } from "../../core/project.ts";
import { launch } from "../launch/launch.ts";
import { type Control, repoNamed } from "../agent.ts";
import { parallelRule, writingPreference } from "../prompt.ts";
import type { ReviewStart } from "./agent.ts";

/** The lines of each Issue of the review with its merged PRs, or, for a closed Issue with no merged PR of an agent, what to look for. */
function issueLines({ issues }: ProjectReview): string[] {
  return issues.flatMap(({ key, title, url, pullRequests }) => [
    "",
    `${key} ${title}`,
    url,
    ...(pullRequests.length === 0
      ? ["Closed with no merged PR of an agent. Find the PR that closed it, if one did, and review its changes too."]
      : pullRequests.map(({ github_repo, number, url: link, merge_sha }) => `- ${github_repo}#${number} ${link}, merge commit ${merge_sha}`)),
  ]);
}

/**
 * The first prompt of a Project review: the Project, the Repo, each Issue with its merged PRs, what the review looks for, the rule that
 * each finding names a file and lines, that it posts nothing, and the writing skill that the user prefers. It states no method.
 */
function firstPrompt(review: ProjectReview, writingSkill: SkillName): string {
  return [
    `Your review is the Project ${review.project.title} in the Repo ${review.repo}: ${review.project.url}`,
    "",
    "Each Issue of the Project in the Repo is done. Review how the merged changes of all these Issues fit together as one result, for example duplicated code, two ways to do one thing, and complexity that makes later changes harder.",
    ...issueLines(review),
    "",
    "Each finding names a file and a line or a range of lines in the merged changes, for example `src/tax.ts:40-52`.",
    "",
    "Your worktree is at origin/HEAD, the default branch on GitHub at the start of this review.",
    "",
    "Post nothing to GitHub. Show the findings in this chat.",
    "",
    parallelRule,
    "",
    ...writingPreference("the findings", writingSkill),
  ].join("\n");
}

/**
 * Starts the review agent of the Project review: a worktree at the HEAD of its Repo, a new session in a new Rex tab with no skill, and its
 * first prompt. Then it writes the `agent` row and the `project_review` row, which covers each merged PR of the review, so the offer ends.
 * It closes no tab. The start claims the Project in the Repo before the tab opens and removes the claim when it wrote the `agent` row or
 * failed, so two starts give one agent, and a second start during the first one fails with the reason.
 */
export async function startProjectReview(control: Control, review: ProjectReview): Promise<ReviewStart> {
  const { db, config } = control;
  const name = `the Project ${review.project.title} in ${review.repo}`;
  const claim = claimProjectReview(db, config.repos, review, process.pid, isAlive);
  if (claim.kind === "running") return { kind: "running", row: claim.agent };
  if (claim.kind === "starting") throw new Error(`A review of ${name} starts already. Its tab opens when that start ends.`);
  try {
    // Each set of merges gets its own worktree, so a later set gets a review at a newer HEAD, and a retry of the set after a start that
    // failed uses the worktree of that start.
    const ids = pullRequestIdsOf(review);
    const set = Bun.hash(ids.toSorted((a, b) => a - b).join(",")).toString(36);
    const place = { kind: "detached", name: `review-project-${review.project.id}-${set}` } as const;
    const launched = await launch(control, repoNamed(config, review.repo), place, (settings) => ({
      skill: undefined,
      prompt: firstPrompt(review, settings.writing_skill),
      subject: { kind: "project_review", project_id: review.project.id, pull_request_ids: ids },
      tabName: undefined,
    }));
    return { kind: "started", launched };
  } finally {
    releaseProjectReview(db, review, process.pid);
  }
}
