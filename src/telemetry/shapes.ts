import { z } from "zod";

// The shapes of the GitHub responses that telemetry reads. A shape keeps only the fields that telemetry uses, and
// it checks each one, so the code after the parse trusts the data. A shape does not transform the data, so a
// recording of the parsed responses is also a response that GitHub can give.

const sha = z.string().regex(/^[0-9a-f]{40}$/);
const time = z.iso.datetime();
/** An account as the REST API gives it. The type tells a person from a bot. */
const user = z.object({ login: z.string(), type: z.enum(["User", "Bot"]) });
const ciStatus = z.enum(["queued", "in_progress", "completed", "waiting", "requested", "pending"]);
const ciConclusion = z.enum(["success", "failure", "neutral", "cancelled", "skipped", "timed_out", "action_required", "stale", "startup_failure"]).nullable();
/** The progress of a check run or a workflow run. */
export type CiProgress = { status: z.output<typeof ciStatus>; conclusion: z.output<typeof ciConclusion> };

/**
 * A PR with its base branch. GitHub gives no head repository after the fork of the head branch was deleted, and no body for a PR with
 * an empty body. `mergeable` and `mergeable_state` are the verdict of GitHub on the merge with the base branch: `mergeable` is null while
 * GitHub computes it, for example after a push. GitHub adds values to `mergeable_state` over time, so the shape takes each string.
 * A merged PR has its merge commit and the time of its merge.
 */
const pullFields = {
  html_url: z.string(),
  created_at: time,
  title: z.string(),
  body: z.string().nullable(),
  state: z.enum(["open", "closed"]),
  base: z.object({ ref: z.string() }),
  head: z.object({ sha, ref: z.string(), repo: z.object({ full_name: z.string() }).nullable() }),
  mergeable: z.boolean().nullable(),
  mergeable_state: z.string(),
};
export const pull = z.discriminatedUnion("merged", [
  z.object({ ...pullFields, merged: z.literal(true), merge_commit_sha: sha, merged_at: time }),
  z.object({ ...pullFields, merged: z.literal(false) }),
]);

export const gitCommit = z.object({ committer: z.object({ date: time }) });

export const checkRuns = z.object({
  check_runs: z.array(z.object({ id: z.number(), name: z.string(), status: ciStatus, conclusion: ciConclusion, html_url: z.string() })),
});

/** Only its author sees a pending review, and it has no submit time. */
export const reviews = z.array(
  z.union([
    z.object({
      node_id: z.string(),
      user,
      state: z.enum(["APPROVED", "CHANGES_REQUESTED", "COMMENTED", "DISMISSED"]),
      body: z.string().nullish(),
      submitted_at: time,
      html_url: z.string(),
    }),
    z.object({ state: z.literal("PENDING") }),
  ]),
);

/**
 * The texts of a PR: its body, its comments, and its review threads with their comments. `viewerDidAuthor` tells whether the account of
 * the gh CLI wrote a text.
 */
export const conversationQuery = `query ($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      id body createdAt viewerDidAuthor author { login __typename }
      comments(first: 100) {
        nodes { id url body createdAt updatedAt viewerDidAuthor author { login __typename } }
      }
      reviewThreads(first: 100) {
        nodes {
          id
          isResolved
          comments(first: 100) {
            nodes { id url body createdAt updatedAt viewerDidAuthor author { login __typename } }
          }
        }
      }
    }
  }
}`;

/** The author of a text of a PR or of an Issue. A deleted account is no author. */
export const author = z.object({ login: z.string(), __typename: z.string() }).nullable();

/**
 * The name and the kind of the author of a text. The GraphQL API gives the login of a bot with no "[bot]" at its end, so the name of a bot
 * gets it, as the REST API gives it. GitHub shows a deleted account as "ghost". Each other kind of actor, for example a mannequin of an
 * import or an organization, is a person.
 */
export function authorOf(actor: z.output<typeof author>): { name: string; kind: "person" | "bot" } {
  if (actor === null) return { name: "ghost", kind: "person" };
  return actor.__typename === "Bot" ? { name: `${actor.login}[bot]`, kind: "bot" } : { name: actor.login, kind: "person" };
}
const text = { id: z.string(), body: z.string(), createdAt: time, viewerDidAuthor: z.boolean(), author };
const comment = z.object({ ...text, url: z.string(), updatedAt: time });
export const conversation = z.object({
  repository: z.object({
    pullRequest: z.object({
      ...text,
      comments: z.object({ nodes: z.array(comment) }),
      reviewThreads: z.object({ nodes: z.array(z.object({ id: z.string(), isResolved: z.boolean(), comments: z.object({ nodes: z.tuple([comment], comment) }) })) }),
    }),
  }),
});

/**
 * The active rules of a branch, from the rulesets of the repository and of its organization. A rule of the type
 * `required_status_checks` names the checks that it requires, and telemetry reads no other rule.
 */
export const branchRules = z.array(
  z.union([
    z.object({ type: z.literal("required_status_checks"), parameters: z.object({ required_status_checks: z.array(z.object({ context: z.string() })) }) }),
    z.object({ type: z.string().refine((type) => type !== "required_status_checks") }),
  ]),
);

/**
 * The checks that the classic branch protection of a branch requires. GitHub gives `refUpdateRule` also to a login that is not an admin
 * of the repository, no ref for a branch that does not exist, and no rule for a branch with no classic protection.
 */
export const protectionQuery = `query ($owner: String!, $name: String!, $ref: String!) {
  repository(owner: $owner, name: $name) {
    ref(qualifiedName: $ref) { refUpdateRule { requiredStatusCheckContexts } }
  }
}`;
export const protection = z.object({
  repository: z.object({ ref: z.object({ refUpdateRule: z.object({ requiredStatusCheckContexts: z.array(z.string()).nullable() }).nullable() }).nullable() }),
});

export const workflowRun = z.object({
  id: z.number(),
  path: z.string(),
  event: z.string(),
  head_branch: z.string(),
  head_sha: sha,
  status: ciStatus,
  conclusion: ciConclusion,
  run_attempt: z.int().positive(),
  html_url: z.string(),
});
export const workflowRuns = z.object({ workflow_runs: z.array(workflowRun) });

export const deployments = z.array(z.object({ id: z.number(), sha, environment: z.string() }));

/** How the head of a comparison relates to its base. The head contains the base when it is ahead or identical. */
export const comparison = z.object({ status: z.enum(["diverged", "ahead", "behind", "identical"]) });

/** The PRs of a list, with only their numbers. */
export const pullNumbers = z.array(z.object({ number: z.number() }));

/** The commits of a PR. GitHub gives at most 250. */
export const pullCommits = z.array(z.object({ sha }));

/** The statuses of a deployment, the newest first. */
export const deploymentStatuses = z.array(
  z.object({ node_id: z.string(), state: z.enum(["queued", "pending", "in_progress", "success", "failure", "error", "inactive"]) }),
);
