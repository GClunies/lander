import type { Database } from "bun:sqlite";
import type { Config } from "./config/load.ts";
import type { AbsolutePath, HarnessName } from "./config/user-file.ts";
import type { MissionRow } from "./mission.ts";

type Settings = Pick<Config["review_queue"], "rules" | "only_matching">;
/** The Repos of the config, with the GitHub repositories that each one names. */
type Repos = readonly Pick<Config["repos"][number], "name" | "github">[];
type Rule = Settings["rules"][number];

/** An open PR of another person in a GitHub repository of the config. The review queue can hold it. */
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
  /** GitHub asks the signed-in user for a review of the PR. */
  requested: boolean;
  /** The signed-in user has a review of the PR on GitHub that is submitted and not dismissed. */
  reviewed: boolean;
  /** The GitHub teams that the PR asks for a review, each as "org/team". */
  teams: string[];
  /** The paths that the PR changes. */
  paths: string[];
  /** The time of the last skip of the PR, or null when the user did not skip it. */
  skipped_at: number | null;
};

/** The PRs of the review queue in order, and the review mission of the first PR while it has one. */
export type ReviewQueue = { pullRequests: Candidate[]; mission: MissionRow | undefined };

/** A mission that reviews one PR, with the time of its start. */
type ReviewMission = MissionRow & { github_repo: string; number: number; started_at: number };

/** A new review mission. The session, the block, and the folder are the `Mission` of the harness contract. */
type NewReview = { repo: string; harness: HarnessName; session: string; block: string; folder: AbsolutePath; started_at: number; github_repo: string; number: number };

/** GitHub matches logins and the names of teams in any case. */
function same(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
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
 * The PRs of the queue in order. A PR is in the queue when GitHub asks the user for its review, or when a rule matches it and the user
 * has no review of it. With `only_matching`, a PR that matches no rule stays out. The PRs that the user did not skip come first, in the
 * order of the first rule that matches each one, oldest first, and then each PR that matches no rule. The skipped PRs come last, in the
 * order of their skips.
 */
function reviewQueue(candidates: readonly Candidate[], { rules, only_matching }: Settings): Candidate[] {
  return candidates
    .map((pr) => {
      const found = rules.findIndex((rule) => matches(rule, pr));
      return { pr, rank: found === -1 ? rules.length : found };
    })
    .filter(({ pr, rank }) => {
      const matched = rank < rules.length;
      return (matched || !only_matching) && (pr.requested || (matched && !pr.reviewed));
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
 * The PRs that the queue can hold, each with its Repo and its skip. A PR of a mission, or of a GitHub repository that no Repo names, is
 * not one of them. GitHub matches the names of repositories in any case.
 */
function readCandidates(db: Database, repos: Repos): Candidate[] {
  const repoOf = new Map(repos.flatMap(({ name, github }) => github.map((source) => [source.toLowerCase(), name])));
  const teams = items(db, "teams");
  const paths = items(db, "paths");
  return db
    .query<Omit<Candidate, "repo" | "requested" | "reviewed" | "teams" | "paths"> & { requested: number; reviewed: number }, []>(
      `SELECT review_candidate.id, review_candidate.github_repo, review_candidate.number, title, author, url, opened_at, requested, reviewed, review_skip.skipped_at
      FROM review_candidate LEFT JOIN review_skip ON review_skip.github_repo = review_candidate.github_repo AND review_skip.number = review_candidate.number
      WHERE NOT EXISTS (SELECT 1 FROM pull_request WHERE lower(pull_request.github_repo) = lower(review_candidate.github_repo) AND pull_request.number = review_candidate.number)`,
    )
    .all()
    .flatMap((row) => {
      const repo = repoOf.get(row.github_repo.toLowerCase());
      if (repo === undefined) return [];
      return [{ ...row, repo, requested: row.requested === 1, reviewed: row.reviewed === 1, teams: teams.get(row.id) ?? [], paths: paths.get(row.id) ?? [] }];
    });
}

/** The newest review mission, or undefined before the first review. */
export function lastReviewMission(db: Database): ReviewMission | undefined {
  return (
    db
      .query<ReviewMission, []>(
        `SELECT mission.id, mission.harness, mission.start, mission.session, mission.block, mission.folder, mission.started_at, review_mission.github_repo, review_mission.number,
          'the review of ' || review_mission.github_repo || '#' || review_mission.number AS label
        FROM review_mission JOIN mission ON mission.id = review_mission.mission_id ORDER BY mission.id DESC LIMIT 1`,
      )
      .get() ?? undefined
  );
}

/**
 * The review queue. The PR of the newest review mission stays first while it is in the queue and the user did not skip it after the
 * start of that mission, so the next PR loads only after the user finishes or skips that PR.
 */
export function readReviewQueue(db: Database, settings: Settings, repos: Repos): ReviewQueue {
  const queue = reviewQueue(readCandidates(db, repos), settings);
  const last = lastReviewMission(db);
  const current =
    last && queue.find((pr) => pr.github_repo === last.github_repo && pr.number === last.number && (pr.skipped_at === null || pr.skipped_at < last.started_at));
  return current === undefined ? { pullRequests: queue, mission: undefined } : { pullRequests: [current, ...queue.filter((pr) => pr !== current)], mission: last };
}

/** Skips the PR: it goes to the end of the queue, after each PR that the user did not skip. */
export function skipPullRequest(db: Database, pr: Pick<Candidate, "github_repo" | "number">, now: number): void {
  db.query<never, { github_repo: string; number: number; skipped_at: number }>(
    "INSERT INTO review_skip (github_repo, number, skipped_at) VALUES ($github_repo, $number, $skipped_at) ON CONFLICT (github_repo, number) DO UPDATE SET skipped_at = excluded.skipped_at",
  ).run({ github_repo: pr.github_repo, number: pr.number, skipped_at: now });
}

/** Writes a review mission and its PR in one transaction, and gives the ID of the mission. The user starts each review, so it is manual. A Repo with no row gets one. */
export function recordReview(db: Database, { repo, github_repo, number, ...mission }: NewReview): number {
  return db.transaction(() => {
    db.query<never, [string]>("INSERT INTO repo (name) VALUES (?) ON CONFLICT (name) DO NOTHING").run(repo);
    const { lastInsertRowid } = db
      .query<never, Omit<NewReview, "github_repo" | "number">>(
        "INSERT INTO mission (repo_id, harness, start, session, block, folder, started_at) VALUES ((SELECT id FROM repo WHERE name = $repo), $harness, 'manual', $session, $block, $folder, $started_at)",
      )
      .run({ repo, ...mission });
    const id = Number(lastInsertRowid);
    db.query<never, [number, string, number]>("INSERT INTO review_mission (mission_id, github_repo, number) VALUES (?, ?, ?)").run(id, github_repo, number);
    return id;
  })();
}
