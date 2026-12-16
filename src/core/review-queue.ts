import type { Database } from "bun:sqlite";
import type { Config } from "./config/load.ts";
import type { MissionRow } from "./mission.ts";

type Settings = Pick<Config["review_queue"], "enabled" | "rules" | "only_matching">;
/** The Repos of the config, with the GitHub repositories that each one names. */
type Repos = readonly Pick<Config["repos"][number], "name" | "github">[];
type Rule = Settings["rules"][number];

/** A PR that the user names: its GitHub repository "owner/name" and its number. */
export type PullRequestName = { github_repo: string; number: number };

/** An open PR in a GitHub repository of the config. The review queue can hold it, and the user can review it by hand. */
export type Candidate = {
  id: number;
  /** The name of the Repo of the config that names the GitHub repository of the PR. */
  repo: string;
  github_repo: string;
  number: number;
  title: string;
  author: string;
  url: string;
  opened_at: number;
  /** The signed-in user opened the PR. */
  mine: boolean;
  /** The PR has a `pull_request` row, because a mission opened it. */
  of_mission: boolean;
  /** GitHub asks the signed-in user for a review of the PR. */
  requested: boolean;
  /** The time of the latest review of the signed-in user on GitHub, when it is submitted and not dismissed, or null. */
  reviewed_at: number | null;
  /** The GitHub teams that the PR asks for a review, each as "org/team". */
  teams: string[];
  /** The paths that the PR changes. */
  paths: string[];
  /** The time of the last skip of the PR or of the end of its review by hand, or null when the user did neither. */
  skipped_at: number | null;
};

/** A mission that reviews one PR, with the time of its start. */
type ReviewMission = MissionRow & { github_repo: string; number: number; started_at: number };

/** A review that the user started by hand and that runs, with its PR. */
export type HandReview = { pr: Candidate; mission: ReviewMission };

/** The PRs of the queue in order, the review mission of the first PR while it has one, and each review by hand that runs, oldest first. */
export type ReviewQueue = { pullRequests: Candidate[]; mission: MissionRow | undefined; byHand: HandReview[] };

/** GitHub matches logins and the names of teams in any case. */
function same(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/** Whether the two name one PR. GitHub matches the names of repositories in any case. */
function samePullRequest(a: PullRequestName, b: PullRequestName): boolean {
  return same(a.github_repo, b.github_repo) && a.number === b.number;
}

function matches(rule: Rule, pr: Candidate): boolean {
  switch (rule.match) {
    case "title":
      return rule.title.test(pr.title);
    case "team":
      return pr.teams.some((team) => same(team, rule.team));
    case "author":
      return same(pr.author, rule.author);
    case "paths":
      return rule.paths.map((glob) => new Bun.Glob(glob)).some((glob) => pr.paths.some((path) => glob.match(path)));
  }
}

/**
 * The PRs of the queue in order. With `enabled`, a PR of another person and of no mission is in the queue when GitHub asks the user for
 * its review, or when a rule matches it and the user has no review of it. With `only_matching`, a PR that matches no rule stays out.
 * The PRs that the user did not skip come first, in the order of the first rule that matches each one, oldest first, and then each PR
 * that matches no rule. The skipped PRs come last, in the order of their skips.
 */
function reviewQueue(candidates: readonly Candidate[], { enabled, rules, only_matching }: Settings): Candidate[] {
  if (!enabled) return [];
  return candidates
    .filter((pr) => !pr.mine && !pr.of_mission)
    .map((pr) => {
      const found = rules.findIndex((rule) => matches(rule, pr));
      return { pr, rank: found === -1 ? rules.length : found };
    })
    .filter(({ pr, rank }) => {
      const matched = rank < rules.length;
      return (matched || !only_matching) && (pr.requested || (matched && pr.reviewed_at === null));
    })
    .toSorted(
      (a, b) =>
        Number(a.pr.skipped_at !== null) - Number(b.pr.skipped_at !== null) ||
        (a.pr.skipped_at ?? 0) - (b.pr.skipped_at ?? 0) ||
        a.rank - b.rank ||
        a.pr.opened_at - b.pr.opened_at ||
        a.pr.id - b.pr.id,
    )
    .map(({ pr }) => pr);
}

/** The items of the JSON array `column` of each candidate, by the ID of the candidate. */
function items(db: Database, column: "teams" | "paths"): Map<number, string[]> {
  const rows = db.query<{ id: number; value: string }, []>(`SELECT review_candidate.id, json_each.value FROM review_candidate, json_each(review_candidate.${column})`).all();
  return new Map([...Map.groupBy(rows, (row) => row.id)].map(([id, group]) => [id, group.map((row) => row.value)]));
}

/**
 * The open PRs of the GitHub repositories of the config, each with its Repo, its skip, and whether a mission opened it. A PR of a
 * repository that no Repo names is not one of them. GitHub matches the names of repositories in any case.
 */
function readCandidates(db: Database, repos: Repos): Candidate[] {
  const repoOf = new Map(repos.flatMap(({ name, github }) => github.map((source) => [source.toLowerCase(), name])));
  const teams = items(db, "teams");
  const paths = items(db, "paths");
  return db
    .query<Omit<Candidate, "repo" | "mine" | "of_mission" | "requested" | "teams" | "paths"> & { mine: number; of_mission: number; requested: number }, []>(
      `SELECT review_candidate.id, review_candidate.github_repo, review_candidate.number, title, author, url, opened_at, mine, requested, reviewed_at, review_skip.skipped_at,
        EXISTS (SELECT 1 FROM pull_request WHERE lower(pull_request.github_repo) = lower(review_candidate.github_repo) AND pull_request.number = review_candidate.number) AS of_mission
      FROM review_candidate LEFT JOIN review_skip ON review_skip.github_repo = review_candidate.github_repo AND review_skip.number = review_candidate.number`,
    )
    .all()
    .flatMap((row) => {
      const repo = repoOf.get(row.github_repo.toLowerCase());
      if (repo === undefined) return [];
      const facts = { mine: row.mine === 1, of_mission: row.of_mission === 1, requested: row.requested === 1, teams: teams.get(row.id) ?? [], paths: paths.get(row.id) ?? [] };
      return [{ ...row, repo, ...facts }];
    });
}

/** The review missions whose `by_hand` is the value, oldest first. */
function reviewMissions(db: Database, byHand: 0 | 1): ReviewMission[] {
  return db
    .query<ReviewMission, [number]>(
      `SELECT mission.id, repo.name AS repo, mission.harness, mission.start, mission.session, mission.block, mission.folder, mission.started_at, review_mission.github_repo, review_mission.number,
        'Review of ' || review_mission.github_repo || '#' || review_mission.number AS label
      FROM review_mission JOIN mission ON mission.id = review_mission.mission_id JOIN repo ON repo.id = mission.repo_id WHERE review_mission.by_hand = ? ORDER BY mission.id`,
    )
    .all(byHand);
}

/** The newest review of the queue, or undefined before the first one. A review by hand is not one of them. */
export function lastReviewMission(db: Database): ReviewMission | undefined {
  return reviewMissions(db, 0).at(-1);
}

/**
 * The reviews by hand that run, oldest first. A review by hand runs while GitHub gives its PR as open, and while GitHub has no review of
 * the user and the user has no skip of the PR from after the start of the mission.
 */
function handReviews(db: Database, candidates: readonly Candidate[]): HandReview[] {
  return reviewMissions(db, 1).flatMap((mission) => {
    const pr = candidates.find((candidate) => samePullRequest(candidate, mission));
    const runs = pr !== undefined && (pr.reviewed_at === null || pr.reviewed_at < mission.started_at) && (pr.skipped_at === null || pr.skipped_at < mission.started_at);
    return runs ? [{ pr, mission }] : [];
  });
}

/** The reviews by hand that run, oldest first. */
export function readHandReviews(db: Database, repos: Repos): HandReview[] {
  return handReviews(db, readCandidates(db, repos));
}

/**
 * The review queue and the reviews by hand that run. A PR with a review by hand is not in the queue. The PR of the newest review of the
 * queue stays first while it is in the queue and the user did not skip it after the start of that mission, so the next PR loads only
 * after the user finishes or skips that PR.
 */
export function readReviewQueue(db: Database, settings: Settings, repos: Repos): ReviewQueue {
  const candidates = readCandidates(db, repos);
  const byHand = handReviews(db, candidates);
  const queue = reviewQueue(
    candidates.filter((pr) => !byHand.some((review) => review.pr === pr)),
    settings,
  );
  const last = lastReviewMission(db);
  const current = last && queue.find((pr) => samePullRequest(pr, last) && (pr.skipped_at === null || pr.skipped_at < last.started_at));
  return current === undefined ? { pullRequests: queue, mission: undefined, byHand } : { pullRequests: [current, ...queue.filter((pr) => pr !== current)], mission: last, byHand };
}

/** The review mission that runs for the PR: the review of the PR on the line of the queue, or a review by hand. */
export function reviewMissionOf({ pullRequests: [first], mission, byHand }: ReviewQueue, pr: PullRequestName): MissionRow | undefined {
  if (mission !== undefined && first !== undefined && samePullRequest(first, pr)) return mission;
  return byHand.find((review) => samePullRequest(review.pr, pr))?.mission;
}

/** What a claim of the start of a review gives: the claim, the review mission that runs for the PR, or a start of the PR that runs. */
export type Claim = { kind: "claimed" } | { kind: "running"; mission: MissionRow } | { kind: "starting" };

/**
 * Claims the start of a review mission of the PR for the process `pid`, before its tab opens. The claim is one transaction that holds the
 * write lock of the database, so two starts never both claim the PR, also in two processes. A PR whose review mission runs gets no claim,
 * and the claim of a process that runs, as `alive` tells, holds the PR. The claim of a process that stopped during its start is stale, so
 * the new claim replaces it. GitHub matches the names of repositories in any case, so a claim holds the name in lowercase.
 */
export function claimReview(db: Database, settings: Settings, repos: Repos, pr: PullRequestName, pid: number, alive: (pid: number) => boolean): Claim {
  return db
    .transaction((): Claim => {
      const mission = reviewMissionOf(readReviewQueue(db, settings, repos), pr);
      if (mission !== undefined) return { kind: "running", mission };
      const held = db.query<{ pid: number }, [string, number]>("SELECT pid FROM review_claim WHERE github_repo = lower(?) AND number = ?").get(pr.github_repo, pr.number);
      if (held !== null && alive(held.pid)) return { kind: "starting" };
      db.query<never, [string, number, number]>(
        "INSERT INTO review_claim (github_repo, number, pid) VALUES (lower(?), ?, ?) ON CONFLICT (github_repo, number) DO UPDATE SET pid = excluded.pid",
      ).run(pr.github_repo, pr.number, pid);
      return { kind: "claimed" };
    })
    .immediate();
}

/** Removes the claim of the process `pid` on the PR, when its start wrote the `mission` row or failed. */
export function releaseReview(db: Database, pr: PullRequestName, pid: number): void {
  db.query<never, [string, number, number]>("DELETE FROM review_claim WHERE github_repo = lower(?) AND number = ? AND pid = ?").run(pr.github_repo, pr.number, pid);
}

/** Skips the PR: it goes to the end of the queue, after each PR that the user did not skip, and its review by hand ends. */
export function skipPullRequest(db: Database, pr: PullRequestName, now: number): void {
  db.query<never, { github_repo: string; number: number; skipped_at: number }>(
    "INSERT INTO review_skip (github_repo, number, skipped_at) VALUES ($github_repo, $number, $skipped_at) ON CONFLICT (github_repo, number) DO UPDATE SET skipped_at = excluded.skipped_at",
  ).run({ github_repo: pr.github_repo, number: pr.number, skipped_at: now });
}
