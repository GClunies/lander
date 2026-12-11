import type { MissionRow } from "../../core/mission.ts";
import { type PullRequestName, readReviewQueue, reviewMissionOf } from "../../core/review-queue.ts";
import type { Launched } from "../launch.ts";
import type { Control } from "../mission.ts";
import { startReview } from "./mission.ts";
import { readPullRequest, writeCandidate } from "./poll.ts";

/** What a review by hand did: it started a review mission, or the PR has a review mission that runs already. */
export type HandStart = { readonly kind: "started"; readonly name: string; readonly launched: Launched } | { readonly kind: "running"; readonly name: string; readonly row: MissionRow };

/**
 * The PR that the text names: a URL of a PR, "owner/name#12", or a number of a PR in the one GitHub repository of the selected line of
 * the board, `here`. The shell has no selected line, so `here` is undefined there. A text that names no PR throws an Error with the reason.
 */
function pullRequestNamed(text: string, here: readonly string[] | undefined): PullRequestName {
  const named = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/([1-9]\d*)(?:[/?#].*)?$/.exec(text) ?? /^([\w.-]+\/[\w.-]+)#([1-9]\d*)$/.exec(text);
  if (named?.[1] !== undefined) return { github_repo: named[1], number: Number(named[2]) };
  const number = /^#?([1-9]\d*)$/.exec(text)?.[1];
  if (number === undefined) throw new Error(`${text} is not a PR. Give a URL of a PR, owner/name#12, or a number.`);
  if (here === undefined) throw new Error(`A number names a PR of the selected line of the board. Give a URL of a PR, or owner/name#${number}.`);
  const [github_repo, ...others] = here;
  if (github_repo === undefined) throw new Error(`The Repo of the selected line names no GitHub repository. Give a URL of a PR, or owner/name#${number}.`);
  if (others.length > 0) throw new Error(`The Repo of the selected line names ${here.length} GitHub repositories. Give owner/name#${number}.`);
  return { github_repo, number: Number(number) };
}

/**
 * Starts the review of the PR that the text names by hand, in a new session in a new Rex tab, and closes no tab. The PR must be open in a
 * GitHub repository of a Repo of the config, because the review mission runs in the folder of that Repo, and each other case throws an
 * Error with the reason. No filter of the review queue applies. A PR whose review mission runs already gets no second one. The start
 * writes the row of the PR first, so the board shows the line of the review before the next poll of telemetry.
 */
export async function reviewByHand(control: Control, text: string, here: readonly string[] | undefined): Promise<HandStart> {
  const { db, config, github } = control;
  const named = pullRequestNamed(text, here);
  const name = `${named.github_repo}#${named.number}`;
  const repo = config.repos.find((entry) => entry.github.some((source) => source.toLowerCase() === named.github_repo.toLowerCase()));
  if (repo === undefined) throw new Error(`No Repo of config.toml has the GitHub repository ${named.github_repo}. The review mission of a PR runs in the folder of its Repo.`);
  const running = reviewMissionOf(readReviewQueue(db, config.review_queue, config.repos), named);
  if (running !== undefined) return { kind: "running", name, row: running };
  const read = await readPullRequest(github, named);
  if (read.state === "missing") throw new Error(`GitHub has no PR ${name}.`);
  if (read.state !== "open") throw new Error(`${name} is ${read.state}. Lander reviews only an open PR.`);
  writeCandidate(db, read.row);
  const launched = await startReview(control, { ...read.row, repo: repo.name }, { kind: "hand" });
  return { kind: "started", name: `${read.row.github_repo}#${read.row.number}`, launched };
}
