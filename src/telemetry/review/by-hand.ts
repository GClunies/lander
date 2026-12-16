import { readReviewQueue, reviewMissionOf } from "../../core/review-queue.ts";
import { pullRequestNamed } from "../github.ts";
import { type Control, repoWithGitHub } from "../mission.ts";
import { type ReviewStart, startReview } from "./mission.ts";
import { readPullRequest, writeCandidate } from "./poll.ts";

/** What a review by hand did, with the name of its PR: it started a review mission, or the PR has a review mission that runs already. */
export type HandStart = ReviewStart & { readonly name: string };

/**
 * Starts the review of the PR that the text names by hand, in a new session in a new Rex tab, and closes no tab. The PR must be open in a
 * GitHub repository of a Repo of the config, because the review mission runs in the folder of that Repo, and each other case throws an
 * Error with the reason. No filter of the review queue applies. A PR whose review mission runs already gets no second one, also when two
 * commands come at the same time, because `startReview` claims the PR. The start writes the row of the PR first, so the board shows the
 * line of the review before the next poll of telemetry.
 */
export async function reviewByHand(control: Control, text: string): Promise<HandStart> {
  const { db, config, github } = control;
  const named = pullRequestNamed(text);
  const name = `${named.github_repo}#${named.number}`;
  const repo = repoWithGitHub(config, named.github_repo)?.repo;
  if (repo === undefined) throw new Error(`No Repo of config.toml has the GitHub repository ${named.github_repo}. The review mission of a PR runs in the folder of its Repo.`);
  const running = reviewMissionOf(readReviewQueue(db, config.review_queue, config.repos), named);
  if (running !== undefined) return { kind: "running", name, row: running };
  const read = await readPullRequest(github, named);
  if (read.state === "missing") throw new Error(`GitHub has no PR ${name}.`);
  if (read.state !== "open") throw new Error(`${name} is ${read.state}. Lander reviews only an open PR.`);
  writeCandidate(db, read.row);
  const start = await startReview(control, { ...read.row, repo: repo.name }, { kind: "hand" });
  return { ...start, name: `${read.row.github_repo}#${read.row.number}` };
}
