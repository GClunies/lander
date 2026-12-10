import type { Database } from "bun:sqlite";
import { z } from "zod";
import type { Config } from "../../core/config/load.ts";
import { type GitHub, GitHubError } from "../github.ts";
import { allPages } from "../tracker/tracker.ts";

// The review queue reads the open PRs of each GitHub repository of the config, with the GraphQL API. A response gives the signed-in
// user, so telemetry can leave out each PR that the user opened.

const pullRequestsQuery = `query ($owner: String!, $name: String!, $after: String) {
  viewer { login }
  repository(owner: $owner, name: $name) {
    nameWithOwner
    pullRequests(states: OPEN, first: 50, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number title url createdAt
        author { login }
        reviewRequests(first: 50) { nodes { requestedReviewer { __typename ... on User { login } ... on Team { combinedSlug } } } }
        viewerLatestReview { state }
        files(first: 100) { pageInfo { hasNextPage endCursor } nodes { path } }
      }
    }
  }
}`;

const filesQuery = `query ($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) { files(first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes { path } } }
  }
}`;

const pageInfo = z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() });
const files = z.object({ pageInfo, nodes: z.array(z.object({ path: z.string() })) });
/** A user or a team that the PR asks for a review. GitHub gives no reviewer for a team that the signed-in user cannot see. */
const reviewer = z
  .union([z.object({ __typename: z.literal("User"), login: z.string() }), z.object({ __typename: z.literal("Team"), combinedSlug: z.string() }), z.object({ __typename: z.string() })])
  .nullable();
const pullRequest = z.object({
  number: z.number(),
  title: z.string(),
  url: z.string(),
  createdAt: z.iso.datetime(),
  /** GitHub gives no author for a deleted account. */
  author: z.object({ login: z.string() }).nullable(),
  reviewRequests: z.object({ nodes: z.array(z.object({ requestedReviewer: reviewer })) }),
  viewerLatestReview: z.object({ state: z.enum(["PENDING", "COMMENTED", "APPROVED", "CHANGES_REQUESTED", "DISMISSED"]) }).nullable(),
  files,
});
const openPullRequests = z.object({
  viewer: z.object({ login: z.string() }),
  repository: z.object({ nameWithOwner: z.string(), pullRequests: z.object({ pageInfo, nodes: z.array(pullRequest) }) }),
});
const moreFiles = z.object({ repository: z.object({ pullRequest: z.object({ files }) }) });

/** The row of an open PR of another person. */
type Row = { github_repo: string; number: number; title: string; author: string; url: string; opened_at: number; requested: number; reviewed: number; teams: string; paths: string };

/** Each path that the PR changes. A PR that changes more than 100 paths needs a read of each page of its paths. */
async function pathsOf(github: GitHub, owner: string, name: string, pr: z.output<typeof pullRequest>): Promise<string[]> {
  if (!pr.files.pageInfo.hasNextPage) return pr.files.nodes.map((file) => file.path);
  const all = await allPages(async (after) => (await github.graphql(filesQuery, { owner, name, number: pr.number, after }, moreFiles)).repository.pullRequest.files);
  return all.map((file) => file.path);
}

/** The open PRs of the GitHub repository that the signed-in user did not open, each with the name that GitHub gives the repository. */
async function readRepository(github: GitHub, source: string): Promise<Row[]> {
  const [owner = "", name = ""] = source.split("/");
  const pullRequests = await allPages(async (after) => {
    const { viewer, repository } = await github.graphql(pullRequestsQuery, { owner, name, after }, openPullRequests);
    const { pageInfo, nodes } = repository.pullRequests;
    return { pageInfo, nodes: nodes.map((pr) => ({ ...pr, viewer: viewer.login, github_repo: repository.nameWithOwner })) };
  });
  const rows: Row[] = [];
  for (const pr of pullRequests) {
    const author = pr.author?.login ?? "ghost";
    if (author.toLowerCase() === pr.viewer.toLowerCase()) continue;
    const reviewers = pr.reviewRequests.nodes.flatMap(({ requestedReviewer }) => (requestedReviewer === null ? [] : [requestedReviewer]));
    const review = pr.viewerLatestReview?.state;
    rows.push({
      github_repo: pr.github_repo,
      number: pr.number,
      title: pr.title,
      author,
      url: pr.url,
      opened_at: Date.parse(pr.createdAt),
      requested: Number(reviewers.some((r) => "login" in r && r.login.toLowerCase() === pr.viewer.toLowerCase())),
      reviewed: Number(review !== undefined && review !== "PENDING" && review !== "DISMISSED"),
      teams: JSON.stringify(reviewers.flatMap((r) => ("combinedSlug" in r ? [r.combinedSlug] : []))),
      paths: JSON.stringify(await pathsOf(github, owner, name, pr)),
    });
  }
  return rows;
}

/** Writes the open PRs of other people of one GitHub repository, and removes each row of a PR of that repository that is not one of them. GitHub matches the names of repositories in any case. */
function writeRepository(db: Database, source: string, rows: Row[]): void {
  const upsert = db.query<never, Row>(
    `INSERT INTO review_candidate (github_repo, number, title, author, url, opened_at, requested, reviewed, teams, paths)
    VALUES ($github_repo, $number, $title, $author, $url, $opened_at, $requested, $reviewed, $teams, $paths)
    ON CONFLICT (github_repo, number) DO UPDATE SET title = excluded.title, author = excluded.author, url = excluded.url, opened_at = excluded.opened_at,
      requested = excluded.requested, reviewed = excluded.reviewed, teams = excluded.teams, paths = excluded.paths
    WHERE (title, author, url, opened_at, requested, reviewed, teams, paths) IS NOT (excluded.title, excluded.author, excluded.url, excluded.opened_at, excluded.requested, excluded.reviewed, excluded.teams, excluded.paths)`,
  );
  db.transaction(() => {
    for (const row of rows) upsert.run(row);
    db.query<never, [string, string]>("DELETE FROM review_candidate WHERE lower(github_repo) = lower(?) AND number NOT IN (SELECT value FROM json_each(?))").run(
      source,
      JSON.stringify(rows.map((row) => row.number)),
    );
  })();
}

/**
 * Reads the open PRs of other people in each GitHub repository of the config, and writes each one as a `review_candidate` row. A PR
 * that closed, or that is in no repository of the config, loses its row, and a poll that sees no change writes nothing. With
 * `enabled = false`, it reads nothing. A GitHubError gives a warning, and the poll goes on with the next repository.
 */
export async function pollReviewQueue(db: Database, github: GitHub, settings: Pick<Config["review_queue"], "enabled">, sources: readonly string[], warn: (message: string) => void): Promise<void> {
  if (!settings.enabled) return;
  db.query<never, [string]>("DELETE FROM review_candidate WHERE lower(github_repo) NOT IN (SELECT lower(value) FROM json_each(?))").run(JSON.stringify(sources));
  for (const source of sources) {
    try {
      writeRepository(db, source, await readRepository(github, source));
    } catch (error) {
      if (!(error instanceof GitHubError)) throw error;
      warn(error.message);
    }
  }
}
