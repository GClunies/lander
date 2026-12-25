import type { Database } from "bun:sqlite";
import type { Config } from "../core/config/load.ts";
import { type MergeAnswer, recordMergeAnswer } from "../core/merge.ts";
import { pullRequestNamed } from "../telemetry/github.ts";
import { usageOf } from "./usage.ts";

const answers: readonly MergeAnswer[] = ["pr", "repo", "no"];

/** What Lander kept for the answer, and what the agent does now. */
function keptLine(answer: MergeAnswer, number: number, repo: string): string {
  switch (answer) {
    case "pr":
      return `Lander keeps the yes for PR ${number}, so no agent asks about it again. Turn on auto-merge now with \`gh pr merge --auto\`.`;
    case "repo":
      return `Lander keeps the yes for PR ${number} and for every PR of the Repo ${repo}, so no agent of the Repo asks again. Turn on auto-merge now with \`gh pr merge --auto\`.`;
    case "no":
      return `Lander keeps the no for PR ${number}, so no agent asks about it again. Leave the merge to the user.`;
  }
}

/**
 * `lander merge answer <PR> pr|repo|no`: the answer of the user to the merge question of a PR that Lander follows, by its URL or
 * owner/name#12. It prints what Lander kept and what the agent does now, and gives the exit code: 1 with the reason for a PR that takes
 * no answer.
 */
export function mergeCommand(db: Database, config: Pick<Config, "repos" | "gates">, args: readonly string[], now: number): number {
  const [verb, reference, given, ...rest] = args;
  const answer = answers.find((each) => each === given);
  if (verb !== "answer" || reference === undefined || answer === undefined || rest.length > 0) {
    console.error(usageOf("merge"));
    return 1;
  }
  try {
    const { number, repo } = recordMergeAnswer(db, config, pullRequestNamed(reference), answer, now);
    console.log(keptLine(answer, number, repo));
    return 0;
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    console.error(error.message);
    return 1;
  }
}
