import type { Database } from "bun:sqlite";
import type { Facts } from "../core/config/kind.ts";
import type { Config } from "../core/config/load.ts";
import type { AbsolutePath } from "../core/config/user-file.ts";
import { kindOf } from "../core/config/kind-of.ts";
import { recordMergeVerdict } from "../core/merge.ts";
import { type Climbing, type ClimbSettings, type MergedPullRequest, readClimbs, readMergedPullRequests, recordRungs, rungId, settingsOf } from "../core/rungs/rungs.ts";
import { yesAt } from "../core/promote.ts";
import { recordQaCheck } from "../core/rungs/qa.ts";
import { followedId, readWorkRows } from "../core/rows.ts";
import { type Climb, stage } from "../core/stage.ts";
import { pullSourceId, recordSignal } from "../core/signal.ts";
import { runCommand } from "../harness/command.ts";
import { type GitHub, GitHubError } from "./github.ts";
import type { FailedRead } from "./process/background.ts";
import { readPull, writeIfFollowed } from "./pull-request/pull-request.ts";
import * as shapes from "./shapes.ts";

/** One poll of the rungs. The abort of `stop` ends each command of a rung that runs, and the poll writes nothing that such a command decides. */
type Poll = { db: Database; github: GitHub; failed: (failure: FailedRead) => void; now: () => number; stop: AbortSignal };

/** The most time that a `command` strategy or a QA check runs. A command that runs longer does not hold, and a QA check that runs longer fails. */
const commandTime = 60_000;

/** The signal that ends a command of a rung: the end of `commandTime`, or the stop. */
const commandSignal = (stop: AbortSignal) => AbortSignal.any([stop, AbortSignal.timeout(commandTime)]);

/** The time between two facts that a merge commit is still not live on the rung that it waits for. */
export const waitInterval = 30 * 60_000;

const short = (sha: string) => sha.slice(0, 7);

/**
 * The facts of one GitHub repository and the folder of its Repo: from GitHub, one request at a time, and from the commands of the Repo,
 * which the abort of `stop` ends.
 */
function factsOf(github: GitHub, githubRepo: string, folder: AbsolutePath, stop: AbortSignal): Facts {
  const repo = `/repos/${githubRepo}`;
  const owner = githubRepo.slice(0, githubRepo.indexOf("/"));
  const query = (params: Record<string, string>) => new URLSearchParams(params).toString();
  return {
    async contains(ref, commit) {
      const { status } = await github.get(`${repo}/compare/${commit}...${ref}?per_page=1`, shapes.comparison);
      return status === "ahead" || status === "identical";
    },
    async passedRun(workflow, branch) {
      const path = `${repo}/actions/workflows/${encodeURIComponent(workflow)}/runs?${query({ branch, status: "success", per_page: "1" })}`;
      return (await github.get(path, shapes.workflowRuns)).workflow_runs[0]?.head_sha;
    },
    async deployed(environment) {
      // GitHub gives the newest deployment first, and each deployment gives its newest status first.
      for (const deployment of await github.get(`${repo}/deployments?${query({ environment, per_page: "10" })}`, shapes.deployments)) {
        const [status] = await github.get(`${repo}/deployments/${deployment.id}/statuses?per_page=1`, shapes.deploymentStatuses);
        if (status?.state === "success") return deployment.sha;
      }
      return undefined;
    },
    succeeds: async (command, commit) => (await runCommand({ command, folder }, [commit], commandSignal(stop))).exit_code === 0,
    async openPullRequests(from, to) {
      const pulls = await github.get(`${repo}/pulls?${query({ state: "open", head: `${owner}:${from}`, base: to, per_page: "100" })}`, shapes.pullNumbers);
      return pulls.map(({ number }) => number);
    },
  };
}

/** Runs one read of the rungs of the GitHub repository. A GitHubError goes to `failed`, and the poll goes on. */
async function attempt<T>(poll: Poll, githubRepo: string, read: () => Promise<T>): Promise<T | undefined> {
  try {
    return await read();
  } catch (error) {
    if (!(error instanceof GitHubError)) throw error;
    poll.failed({ tracker: "github", source: githubRepo, read: "rungs", error });
    return undefined;
  }
}

/**
 * The rung of the Repo whose promotion PRs in the GitHub repository include the open PR, if one does. The kind of the promotion of each
 * rung tells which PRs promote to it, as when a poll finds them.
 */
export async function promotionRungOf(github: GitHub, repo: Config["repos"][number], githubRepo: string, number: number): Promise<string | undefined> {
  // The start of an agent has no stop, so only the time limit ends a command of its facts.
  const facts = factsOf(github, githubRepo, repo.path, new AbortController().signal);
  for (const rung of repo.rungs) {
    const { pullRequests } = kindOf("promote", rung.promote.kind);
    if (pullRequests !== undefined && (await pullRequests(rung.promote, facts)).includes(number)) return rung.name;
  }
  return undefined;
}

/** The ID of the row of the promotion PR to the rung. A PR with no row gets one, with its state from GitHub and a signal. */
async function promotionRow(poll: Poll, githubRepo: string, number: number, rungId: number): Promise<number> {
  const known = followedId(poll.db, githubRepo, number);
  if (known !== undefined) return known;
  const pull = await readPull(poll.github, githubRepo, number);
  const values = { ...pull.row, github_repo: githubRepo, number, opened_at: pull.opened_at, rung_id: rungId };
  return poll.db.transaction(() => {
    const { lastInsertRowid } = poll.db
      .query<never, typeof values>(
        "INSERT INTO pull_request (github_repo, number, role, rung_id, opened_at, head_sha, head_committed_at, state, merge_sha, merged_at) VALUES ($github_repo, $number, 'promotion', $rung_id, $opened_at, $head_sha, $head_committed_at, $state, $merge_sha, $merged_at)",
      )
      .run(values);
    const id = Number(lastInsertRowid);
    recordMergeVerdict(poll.db, id, pull, poll.now);
    recordSignal(poll.db, { ...pull.change, observed_at: poll.now(), pull_request_id: id, issue_id: null });
    return id;
  }).immediate();
}

/** The commits of the PR. GitHub gives at most 250, in pages of 100. */
async function commitsOf(github: GitHub, githubRepo: string, number: number): Promise<Set<string>> {
  const commits = new Set<string>();
  for (let page = 1; page <= 3; page++) {
    const list = await github.get(`/repos/${githubRepo}/pulls/${number}/commits?per_page=100&page=${page}`, shapes.pullCommits);
    for (const { sha } of list) commits.add(sha);
    if (list.length < 100) break;
  }
  return commits;
}

/** An open promotion PR to a rung. */
type Promotion = { id: number; number: number; url: string; rung: string };

/** Links the promotion PR to the Issue or request of the merged PR, and writes the fact for its agent. A second link changes nothing. */
function link(poll: Poll, promotion: Promotion, merged: MergedPullRequest): void {
  writeIfFollowed(poll.db, merged.id, () => {
    const { changes } = poll.db.query<never, [number, number]>("INSERT INTO promotion_work (pull_request_id, work_id) VALUES (?, ?) ON CONFLICT DO NOTHING").run(promotion.id, merged.work_id);
    if (changes === 0) return;
    recordSignal(poll.db, {
      source_id: `promotion_work:${promotion.id}:${merged.work_id}`,
      observed_at: poll.now(),
      pull_request_id: promotion.id,
      issue_id: null,
      origin: "Lander",
      fact: `promotion PR ${promotion.number} to ${promotion.rung} carries PR ${merged.number}`,
      action: "Get the promotion PR ready to merge, and open no second one",
      url: promotion.url,
      step: "qa",
    });
  });
}

/**
 * Finds the open promotion PRs of each rung whose kind promotes with a PR, in each GitHub repository of the merged PRs of the Issues and
 * requests that climb. Each such PR gets a row with the role `promotion`, and a link to each Issue or request whose merge commit is in its commits.
 */
async function pollPromotions(poll: Poll, config: Config): Promise<void> {
  for (const repo of config.repos) {
    const merged = readMergedPullRequests(poll.db, repo.name);
    for (const rung of repo.rungs) {
      const { pullRequests } = kindOf("promote", rung.promote.kind);
      const id = rungId(poll.db, repo.name, rung.name);
      if (pullRequests === undefined || id === undefined) continue;
      for (const githubRepo of new Set(merged.map((pullRequest) => pullRequest.github_repo))) {
        const numbers = (await attempt(poll, githubRepo, () => pullRequests(rung.promote, factsOf(poll.github, githubRepo, repo.path, poll.stop)))) ?? [];
        for (const number of numbers) {
          const row = await attempt(poll, githubRepo, () => promotionRow(poll, githubRepo, number, id));
          const commits = await attempt(poll, githubRepo, () => commitsOf(poll.github, githubRepo, number));
          if (row === undefined || commits === undefined) continue;
          const promotion = { id: row, number, url: `https://github.com/${githubRepo}/pull/${number}`, rung: rung.name };
          for (const pullRequest of merged) if (pullRequest.github_repo === githubRepo && commits.has(pullRequest.merge_sha)) link(poll, promotion, pullRequest);
        }
      }
    }
  }
}

/** Whether each live strategy of the rung holds for the merge commit, checked one at a time. */
async function isLive({ next, rung, repo, pullRequest }: Climbing, { github, stop }: Poll): Promise<boolean> {
  const facts = factsOf(github, pullRequest.github_repo, repo.path, stop);
  for (const strategy of rung.live) if (!(await kindOf("live", strategy.kind).holds(strategy, next.commit, facts))) return false;
  return true;
}

/** Writes the deployment of the merge commit to its rung, and the fact for its agent. A second write changes nothing. */
function recordDeployment(poll: Poll, { next, pullRequest }: Climbing): void {
  writeIfFollowed(poll.db, next.pull_request_id, () => {
    const { changes } = poll.db.query<never, [number, string]>("INSERT INTO deployment (rung_id, commit_sha) VALUES (?, ?) ON CONFLICT DO NOTHING").run(next.rung.id, next.commit);
    if (changes === 0) return;
    recordSignal(poll.db, {
      source_id: `deployment:${next.rung.id}:${next.commit}`,
      observed_at: poll.now(),
      pull_request_id: next.pull_request_id,
      issue_id: null,
      origin: "Lander",
      fact: `the merge commit ${short(next.commit)} of PR ${pullRequest.number} is live on ${next.rung.name}`,
      action: "Run the QA, and report it with `lander qa report`",
      url: pullRequest.url,
      step: "qa",
    });
  });
}

/** A passing QA report whose QA check waits for its run, with the settings of its rung. */
type Checking = ClimbSettings & { climb: Climb; check: { qa_run_id: number; command: string } };

/** Each Issue or request whose passing QA report waits for its QA check on a rung of a Repo of the config, oldest first. */
function readChecks(db: Database, config: Config): Checking[] {
  return db
    .query<{ id: number }, []>("SELECT id FROM work ORDER BY id")
    .all()
    .flatMap(({ id }) => {
      const result = stage(readWorkRows(db, id));
      if (result.kind !== "qa-check") return [];
      const settings = settingsOf(db, config, result.climb);
      return settings === undefined ? [] : [{ ...settings, climb: result.climb, check: result.check }];
    });
}

/**
 * Runs the QA check of the report in the folder of the Repo, with the merge commit as its last argument, and writes how it ended. The
 * command is the one that the report stored, never one from the evidence of the agent. A check that the stop ended has no end to write,
 * so the report waits for its check, and the next telemetry runs it.
 */
async function runCheck(poll: Poll, { climb, check, repo, pullRequest }: Checking): Promise<void> {
  const end = await runCommand({ command: check.command, folder: repo.path }, [climb.commit], commandSignal(poll.stop));
  if (poll.stop.aborted) return;
  const now = poll.now();
  writeIfFollowed(poll.db, climb.pull_request_id, () => recordQaCheck(poll.db, { qa_run_id: check.qa_run_id, climb, pullRequest }, end, now));
}

/**
 * The time when the merge commit started to wait for its next rung: the pass on the rung before it, or the merge for the first rung,
 * which is the time when telemetry saw the merge. The pass is the run of the QA check of a passing report, or the report when it names no
 * QA check. The rungs pass in order, so the newest pass of the commit is on the rung before.
 * A promotion that waits for the yes of the user waits from the later of that time and the yes, and gives undefined before the yes.
 * The merged PR must have its row, so telemetry wrote the signal of its merge, which goes only with the row.
 */
function waitStart(db: Database, config: Config, climb: Climbing): number | undefined {
  const yes = yesAt(db, config, climb);
  if (yes === null) return undefined;
  const { work_id, next, pullRequest } = climb;
  const row = db
    .query<{ since: number }, { work_id: number; commit: string; merged: string }>(
      `SELECT coalesce((SELECT max(coalesce(qa_check_run.ran_at, qa_run.reported_at)) FROM qa_run LEFT JOIN qa_check_run ON qa_check_run.qa_run_id = qa_run.id
          WHERE qa_run.work_id = $work_id AND qa_run.commit_sha = $commit AND qa_run.result = 'pass'), observed_at) AS since
      FROM signal WHERE source_id = $merged`,
    )
    .get({ work_id, commit: next.commit, merged: pullSourceId(pullRequest.github_repo, pullRequest.number, "merged", next.commit) });
  if (row === null) throw new Error(`The merged PR ${pullRequest.number} has no signal of its merge.`);
  return yes === undefined ? row.since : Math.max(row.since, yes);
}

/**
 * Writes the fact that the merge commit is still not live on its next rung, one time for each full interval of the wait. It reads the
 * start of the wait in the transaction of the write, because the cleanup of a failed start can remove the PR while telemetry reads GitHub.
 */
function recordWait(poll: Poll, config: Config, climb: Climbing): void {
  const { next, pullRequest } = climb;
  const now = poll.now();
  writeIfFollowed(poll.db, next.pull_request_id, () => {
    const start = waitStart(poll.db, config, climb);
    if (start === undefined) return;
    const intervals = Math.floor((now - start) / waitInterval);
    if (intervals < 1) return;
    recordSignal(poll.db, {
      source_id: `wait:${next.rung.id}:${next.commit}:${intervals}`,
      observed_at: now,
      pull_request_id: next.pull_request_id,
      issue_id: null,
      origin: "Lander",
      fact: `the merge commit ${short(next.commit)} of PR ${pullRequest.number} is still not live on ${next.rung.name} after ${(intervals * waitInterval) / 60_000} minutes`,
      action: "Check why, and tell the user only when something looks wrong",
      url: pullRequest.url,
      step: "qa",
    }, next.rung.id);
  });
}

/**
 * Follows each merged Issue or request up the rungs of its Repo. It writes the rungs of each Repo of the config, finds the open promotion PRs
 * and the Issues and requests that they carry, and runs each QA check that waits, so a check that passes lets the merge commit go on in
 * the same poll. Then it writes a `deployment` row when each live strategy of the next rung holds for the merge commit.
 * Else, after each `waitInterval` of the wait, the agent gets the fact that the commit is still not live there. A GitHubError goes to
 * `failed`, and the poll goes on. RateLimited stops the poll. The abort of `stop` kills each command that runs, and the poll then ends with
 * no write that a command decides.
 */
export async function pollRungs(db: Database, github: GitHub, config: Config, failed: (failure: FailedRead) => void, now: () => number, stop: AbortSignal): Promise<void> {
  const poll: Poll = { db, github, failed, now, stop };
  recordRungs(db, config.repos);
  await pollPromotions(poll, config);
  for (const check of readChecks(db, config)) await runCheck(poll, check);
  for (const climb of readClimbs(db, config)) {
    const live = await attempt(poll, climb.pullRequest.github_repo, () => isLive(climb, poll));
    // The stop can end a command of a live strategy, so its answer is not a fact of the rung.
    if (stop.aborted) return;
    if (live) recordDeployment(poll, climb);
    else recordWait(poll, config, climb);
  }
}
