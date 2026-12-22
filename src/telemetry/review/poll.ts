import type { Database } from "bun:sqlite";
import { z } from "zod";
import type { Config } from "../../core/config/load.ts";
import { type PullRequestName, readHandReviews } from "../../core/review-queue.ts";
import { type GitHub, GitHubError, NotFound, ownerAndName } from "../github.ts";
import type { FailedRead } from "../process/background.ts";
import { allPages, pageInfo } from "../tracker/tracker.ts";

// The review queue reads the open PRs of each GitHub repository of the config with the GraphQL API, and a review by hand reads one PR. A response
// gives the signed-in user, so telemetry knows each PR that the user opened and each PR that asks the user for a review.

/** The fields of a PR that the queue reads. */
const fields = `number title url createdAt
        author { login }
        reviewRequests(first: 50) { nodes { requestedReviewer { __typename ... on User { login } ... on Team { combinedSlug } } } }
        viewerLatestReview { state submittedAt }
        files(first: 100) { pageInfo { hasNextPage endCursor } nodes { path } }`;

const pullRequestsQuery = `query ($owner: String!, $name: String!, $after: String) {
  viewer { login }
  repository(owner: $owner, name: $name) {
    nameWithOwner
    pullRequests(states: OPEN, first: 50, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes { ${fields} }
    }
  }
}`;

const pullRequestQuery = `query ($owner: String!, $name: String!, $number: Int!) {
  viewer { login }
  repository(owner: $owner, name: $name) {
    nameWithOwner
    pullRequest(number: $number) { state ${fields} }
  }
}`;

const filesQuery = `query ($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) { files(first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes { path } } }
  }
}`;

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
  /** GitHub gives no time for a review that is not submitted. */
  viewerLatestReview: z.object({ state: z.enum(["PENDING", "COMMENTED", "APPROVED", "CHANGES_REQUESTED", "DISMISSED"]), submittedAt: z.iso.datetime().nullable() }).nullable(),
  files,
});
const viewer = z.object({ login: z.string() });
const openPullRequests = z.object({ viewer, repository: z.object({ nameWithOwner: z.string(), pullRequests: z.object({ pageInfo, nodes: z.array(pullRequest) }) }) });
const onePullRequest = z.object({
  viewer,
  repository: z.object({ nameWithOwner: z.string(), pullRequest: pullRequest.extend({ state: z.enum(["OPEN", "CLOSED", "MERGED"]) }) }),
});
const moreFiles = z.object({ repository: z.object({ pullRequest: z.object({ files }) }) });

/** The Repos of the config, with the GitHub repositories that each one names. */
type Repos = readonly Pick<Config["repos"][number], "name" | "github">[];

/** The row of an open PR. */
type Row = {
  github_repo: string;
  number: number;
  title: string;
  author: string;
  url: string;
  opened_at: number;
  mine: number;
  requested: number;
  reviewed_at: number | null;
  teams: string;
  paths: string;
};

/** One PR as a review by hand reads it: open with its row, closed, merged, or missing when GitHub has no PR with the number. */
export type ReadPullRequest = { state: "open"; row: Row } | { state: "closed" | "merged" | "missing" };

/** GitHub matches logins in any case. */
function same(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/** Each path that the PR changes. A PR that changes more than 100 paths needs a read of each page of its paths. */
async function pathsOf(github: GitHub, owner: string, name: string, pr: z.output<typeof pullRequest>): Promise<string[]> {
  if (!pr.files.pageInfo.hasNextPage) return pr.files.nodes.map((file) => file.path);
  const all = await allPages(async (after) => (await github.graphql(filesQuery, { owner, name, number: pr.number, after }, moreFiles)).repository.pullRequest.files);
  return all.map((file) => file.path);
}

/** The row of an open PR of the GitHub repository `source`, as GitHub gives it to the signed-in user `login`, with the name that GitHub gives the repository. */
async function rowOf(github: GitHub, source: string, login: string, github_repo: string, pr: z.output<typeof pullRequest>): Promise<Row> {
  const { owner, name } = ownerAndName(source);
  const author = pr.author?.login ?? "ghost";
  const reviewers = pr.reviewRequests.nodes.flatMap(({ requestedReviewer }) => (requestedReviewer === null ? [] : [requestedReviewer]));
  const review = pr.viewerLatestReview;
  const submitted = review !== null && review.state !== "PENDING" && review.state !== "DISMISSED" ? review.submittedAt : null;
  return {
    github_repo,
    number: pr.number,
    title: pr.title,
    author,
    url: pr.url,
    opened_at: Date.parse(pr.createdAt),
    mine: Number(same(author, login)),
    requested: Number(reviewers.some((r) => "login" in r && same(r.login, login))),
    reviewed_at: submitted === null ? null : Date.parse(submitted),
    teams: JSON.stringify(reviewers.flatMap((r) => ("combinedSlug" in r ? [r.combinedSlug] : []))),
    paths: JSON.stringify(await pathsOf(github, owner, name, pr)),
  };
}

/** The open PRs of the GitHub repository. */
async function readRepository(github: GitHub, source: string): Promise<Row[]> {
  const { owner, name } = ownerAndName(source);
  const pullRequests = await allPages(async (after) => {
    const { viewer, repository } = await github.graphql(pullRequestsQuery, { owner, name, after }, openPullRequests);
    const { pageInfo, nodes } = repository.pullRequests;
    return { pageInfo, nodes: nodes.map((pr) => ({ pr, login: viewer.login, github_repo: repository.nameWithOwner })) };
  });
  const rows: Row[] = [];
  for (const { pr, login, github_repo } of pullRequests) rows.push(await rowOf(github, source, login, github_repo, pr));
  return rows;
}

/** Reads the PR for a review by hand. */
export async function readPullRequest(github: GitHub, { github_repo, number }: PullRequestName): Promise<ReadPullRequest> {
  const { owner, name } = ownerAndName(github_repo);
  const read = await github.graphql(pullRequestQuery, { owner, name, number }, onePullRequest).catch((error: unknown) => {
    if (error instanceof NotFound) return undefined;
    throw error;
  });
  if (read === undefined) return { state: "missing" };
  const { viewer, repository } = read;
  if (repository.pullRequest.state !== "OPEN") return { state: repository.pullRequest.state === "MERGED" ? "merged" : "closed" };
  return { state: "open", row: await rowOf(github, github_repo, viewer.login, repository.nameWithOwner, repository.pullRequest) };
}

/** Writes the row of an open PR. A write with no change changes nothing. */
export function writeCandidate(db: Database, row: Row): void {
  db.query<never, Row>(
    `INSERT INTO review_candidate (github_repo, number, title, author, url, opened_at, mine, requested, reviewed_at, teams, paths)
    VALUES ($github_repo, $number, $title, $author, $url, $opened_at, $mine, $requested, $reviewed_at, $teams, $paths)
    ON CONFLICT (github_repo, number) DO UPDATE SET title = excluded.title, author = excluded.author, url = excluded.url, opened_at = excluded.opened_at,
      mine = excluded.mine, requested = excluded.requested, reviewed_at = excluded.reviewed_at, teams = excluded.teams, paths = excluded.paths
    WHERE (title, author, url, opened_at, mine, requested, reviewed_at, teams, paths)
      IS NOT (excluded.title, excluded.author, excluded.url, excluded.opened_at, excluded.mine, excluded.requested, excluded.reviewed_at, excluded.teams, excluded.paths)`,
  ).run(row);
}

/** Writes the open PRs of one GitHub repository, and removes each row of a PR of that repository that is not one of them. GitHub matches the names of repositories in any case. */
function writeRepository(db: Database, source: string, rows: Row[]): void {
  db.transaction(() => {
    for (const row of rows) writeCandidate(db, row);
    db.query<never, [string, string]>("DELETE FROM review_candidate WHERE lower(github_repo) = lower(?) AND number NOT IN (SELECT value FROM json_each(?))").run(
      source,
      JSON.stringify(rows.map((row) => row.number)),
    );
  }).immediate();
}

/**
 * The GitHub repositories that the poll reads: each one of the config, or with `enabled = false` only each one with a review by hand that
 * runs. It removes each row of a repository that the poll does not read, in the same transaction, so a review by hand that another process
 * starts keeps its row.
 */
function sourcesToRead(db: Database, enabled: boolean, repos: Repos): readonly string[] {
  return db.transaction(() => {
    const sources = repos.flatMap((repo) => repo.github);
    const byHand = readHandReviews(db, repos).map(({ pr }) => pr.github_repo.toLowerCase());
    const read = enabled ? sources : sources.filter((source) => byHand.includes(source.toLowerCase()));
    db.query<never, [string]>("DELETE FROM review_candidate WHERE lower(github_repo) NOT IN (SELECT lower(value) FROM json_each(?))").run(JSON.stringify(read));
    return read;
  }).immediate();
}

/**
 * Reads the open PRs in each GitHub repository of the config, and writes each one as a `review_candidate` row. A PR that closed, or that
 * is in no repository that the poll reads, loses its row, and a poll that sees no change writes nothing. With `enabled = false`, it reads
 * only each repository with a review by hand that runs. A GitHubError goes to `failed`, and the poll goes on with the next repository.
 */
export async function pollReviewQueue(db: Database, github: GitHub, settings: Pick<Config["review_queue"], "enabled">, repos: Repos, failed: (failure: FailedRead) => void): Promise<void> {
  for (const source of sourcesToRead(db, settings.enabled, repos)) {
    try {
      writeRepository(db, source, await readRepository(github, source));
    } catch (error) {
      if (!(error instanceof GitHubError)) throw error;
      failed({ tracker: "github", source, read: "review queue", error });
    }
  }
}
