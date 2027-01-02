import type { Database } from "bun:sqlite";
import { type GateSetting, type GateSource, gateSettingOf } from "./config/gates.ts";
import type { Config } from "./config/load.ts";
import type { PullRequestName } from "./review-queue.ts";
import { followedId, type MergeVerdict, readPromotionRows, readWorkRows } from "./rows.ts";
import { baseSignal, mergeableSignal, recordSignal, unansweredSignal } from "./signal.ts";
import { beforeTheMerge, newestPullRequest, type Stage, stage } from "./stage.ts";

/** The parts of the config that decide the merge action of a PR: the Repos with their `.lander.toml`, and the gates of `config.toml`. */
type MergeConfig = Pick<Config, "repos" | "gates">;

/**
 * What the agent of a PR does when Lander tells it that the PR is mergeable: ask the user whether to turn on auto-merge, with the answer
 * "every PR of this Repo" when `everyPr` is true; turn on auto-merge with `gh pr merge --auto`, and ask nothing; or leave the merge to the
 * user, and ask nothing.
 */
export type MergeAction = { readonly kind: "ask"; readonly everyPr: boolean } | { readonly kind: "auto" } | { readonly kind: "leave" };

/** An answer of the user to the merge question of a PR, as `lander merge answer` takes it: yes for this PR only, yes for every PR of its Repo, or no. */
export type MergeAnswer = "pr" | "repo" | "no";

/** The PR of a merge answer: a promotion PR, or a change PR or a fix PR with the Repo of the agent of its work. */
type PullRequestRepo = { role: "promotion"; repo_id: null; repo: null } | { role: "change" | "fix"; repo_id: number; repo: string };

/** The SQL that joins the Repo of the agent of the work of the row `pull_request`, which a promotion PR does not have. */
const repoOfPullRequest = "LEFT JOIN work ON work.id = pull_request.work_id LEFT JOIN agent ON agent.id = work.agent_id LEFT JOIN repo ON repo.id = agent.repo_id";

/** The merge gate of the Repo with the name, and the file that sets it. A Repo that left the config gets the gate `merge` of `[gates]`. */
function mergeGateOf(config: MergeConfig, repo: string): GateSetting {
  return gateSettingOf(config.gates, config.repos.find(({ name }) => name === repo) ?? { github: [] }, "merge");
}

/**
 * The merge action of the PR with the ID, from the stored answers and the config now. A promotion PR turns on auto-merge, because the gate
 * `promote_prod` decides when it is mergeable. Else the answer for the PR wins, then a merge gate "auto", then a merge gate "ask" that a
 * file sets, which asks with no answer for every PR of the Repo and ignores a stored yes for the Repo, then that yes over the default "ask".
 * The PR must exist.
 */
export function mergeActionOf(db: Database, config: MergeConfig, pullRequestId: number): MergeAction {
  const row = db
    .query<PullRequestRepo & { answer: "yes" | "no" | null; repo_yes: 0 | 1 }, [number]>(
      `SELECT pull_request.role, repo.id AS repo_id, repo.name AS repo, merge_answer.answer, merge_repo_yes.repo_id IS NOT NULL AS repo_yes FROM pull_request ${repoOfPullRequest}
        LEFT JOIN merge_answer ON merge_answer.pull_request_id = pull_request.id LEFT JOIN merge_repo_yes ON merge_repo_yes.repo_id = repo.id
      WHERE pull_request.id = ?`,
    )
    .get(pullRequestId);
  if (row === null) throw new Error(`No PR has the ID ${pullRequestId}.`);
  if (row.role === "promotion" || row.answer === "yes") return { kind: "auto" };
  if (row.answer === "no") return { kind: "leave" };
  const gate = mergeGateOf(config, row.repo);
  if (gate.mode === "auto") return { kind: "auto" };
  if (gate.source !== "default") return { kind: "ask", everyPr: false };
  return row.repo_yes === 1 ? { kind: "auto" } : { kind: "ask", everyPr: true };
}

/** The kind of the merge action of the PR of a mergeable stage, or null for each other stage. */
export function mergeKindOf(db: Database, config: MergeConfig, result: Stage): MergeAction["kind"] | null {
  return result.kind === "mergeable" ? mergeActionOf(db, config, result.pull_request_id).kind : null;
}

/**
 * What the mergeable fact tells the agent to do, for each merge action. The question names the command that records the answer, so an
 * agent whose first prompt is older than the command records it too.
 */
function todo(action: MergeAction, url: string): string {
  switch (action.kind) {
    case "ask": {
      const [answers, keys] = action.everyPr ? ["this PR only, every PR of this Repo, and no", "pr|repo|no"] : ["this PR only and no", "pr|no"];
      return `Ask the user whether to turn on auto-merge, with the answers ${answers}, then record the answer with \`lander merge answer ${url} ${keys}\``;
    }
    case "auto":
      return "Turn on auto-merge with `gh pr merge --auto`, and ask nothing";
    case "leave":
      return "Leave the merge to the user, and ask nothing";
  }
}

/** The PR and head commit of a merge signal. */
type MergeRow = { id: number; github_repo: string; number: number; head_sha: string };

function headSignal(row: MergeRow, now: () => number) {
  return {
    observed_at: now(),
    pull_request_id: row.id,
    issue_id: null,
    origin: "GitHub",
    head_sha: row.head_sha,
    url: `https://github.com/${row.github_repo}/pull/${row.number}`,
  } as const;
}

/**
 * Writes the fact that the PR is mergeable, with what its agent does now: the merge action of the PR. The head commit is part of the
 * source ID, so a push gives a new fact, with the merge action at that time.
 */
export function recordMergeableFact(db: Database, config: MergeConfig, row: MergeRow, now: () => number): void {
  const signal = headSignal(row, now);
  recordSignal(db, {
    ...signal,
    source_id: `${mergeableSignal}${row.github_repo}#${row.number}:${row.head_sha}`,
    fact: `PR ${row.number} at ${row.head_sha.slice(0, 7)} is mergeable: CI passed, and each review thread has an answer`,
    action: todo(mergeActionOf(db, config, row.id), signal.url),
    step: "merged",
  });
}

/** Records one signal per head commit when CI passed but a review thread still needs an answer. */
export function recordUnansweredFact(db: Database, row: MergeRow, now: () => number): void {
  recordSignal(db, {
    ...headSignal(row, now),
    source_id: `${unansweredSignal}${row.github_repo}#${row.number}:${row.head_sha}`,
    fact: `CI passed on PR ${row.number} at ${row.head_sha.slice(0, 7)}, and a review thread has no answer`,
    action: "Answer the thread with a change, a reply, or both",
    step: "review",
  });
}

/** The base branch of a PR as GitHub gives it, with the verdict of GitHub on the merge of the PR with it, or null while GitHub computes it. */
export type BaseVerdict = { readonly base: string; readonly verdict: MergeVerdict | null };

/** The current stage before merge, only for an open promotion or the newest open PR of its work. */
export function currentMergeStage(db: Database, id: number, workId: number | null): Stage | undefined {
  if (workId === null) {
    const rows = readPromotionRows(db, id);
    return rows.pullRequest.state === "open" ? beforeTheMerge(rows, rows.pullRequest) : undefined;
  }
  const rows = readWorkRows(db, workId);
  const newest = newestPullRequest(rows.pullRequests);
  return newest?.id === id && newest.state === "open" ? beforeTheMerge(rows, newest) : undefined;
}

/**
 * Writes the fact that a promotion or the newest PR of an Issue or request cannot merge with its base branch. A push that GitHub has
 * not judged yet keeps the verdict of the head before it, so it gets no fact. The head
 * commit and the verdict are part of the source ID, so a new head that still conflicts gives a new fact, and a repeat of a poll gives none.
 */
function recordBaseFact(db: Database, pullRequestId: number, now: () => number): void {
  const row = db
    .query<MergeRow & { work_id: number | null; merge_verdict_sha: string | null }, [number]>(
      "SELECT id, github_repo, number, head_sha, work_id, merge_verdict_sha FROM pull_request WHERE id = ?",
    )
    .get(pullRequestId);
  if (row === null || row.merge_verdict_sha !== row.head_sha) return;
  const result = currentMergeStage(db, row.id, row.work_id);
  if (result?.kind !== "conflict" && result?.kind !== "behind") return;
  const pr = `PR ${row.number} at ${row.head_sha.slice(0, 7)}`;
  recordSignal(db, {
    ...headSignal(row, now),
    source_id: `${baseSignal}${row.github_repo}#${row.number}:${result.kind}:${row.head_sha}`,
    fact: result.kind === "conflict" ? `${pr} has merge conflicts with ${result.base}` : `${pr} is behind ${result.base}, and the Repo requires an up-to-date branch`,
    action: `Update the branch from origin/${result.base}, resolve the conflicts, run the checks, and push`,
    step: "pr",
  });
}

/**
 * Writes the base branch of the PR with the ID, and the verdict of GitHub with the head commit of the row, which it is for. While GitHub
 * computes the verdict, the row keeps its last verdict, so the stage does not change for one poll. A change of the verdict is no signal of its
 * own, and the fact of a conflict or of a base branch that the PR is behind comes in the same write, so an agent never waits on a verdict that
 * it was not told. Call it in the transaction of the write of the PR, after the write of its head commit. A PR with no row gets nothing.
 */
export function recordMergeVerdict(db: Database, pullRequestId: number, { base, verdict }: BaseVerdict, now: () => number): void {
  db.query<never, { id: number; base: string; verdict: MergeVerdict | null }>(
    `UPDATE pull_request SET base_branch = $base, merge_verdict = coalesce($verdict, merge_verdict),
      merge_verdict_sha = CASE WHEN $verdict IS NULL THEN merge_verdict_sha ELSE head_sha END
    WHERE id = $id AND (base_branch IS NOT $base OR ($verdict IS NOT NULL AND (merge_verdict, merge_verdict_sha) IS NOT ($verdict, head_sha)))`,
  ).run({ id: pullRequestId, base, verdict });
  recordBaseFact(db, pullRequestId, now);
}

/** Records the next step after CI passes on the newest PR of each Issue or request: answer a thread or take the merge action. */
export function recordMergeableFacts(db: Database, config: MergeConfig, now: () => number): void {
  const eligible = new Map<number, "mergeable" | "in-review">();
  for (const { id } of db.query<{ id: number }, []>("SELECT id FROM work ORDER BY id").all()) {
    const work = readWorkRows(db, id);
    const result = stage(work);
    if (result.kind === "mergeable") eligible.set(result.pull_request_id, result.kind);
    if (result.kind === "in-review") {
      const pr = newestPullRequest(work.pullRequests);
      if (pr !== undefined) eligible.set(pr.id, result.kind);
    }
  }
  const rows = db
    .query<MergeRow, [string]>("SELECT id, github_repo, number, head_sha FROM pull_request WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id")
    .all(JSON.stringify([...eligible.keys()]));
  for (const row of rows) {
    if (eligible.get(row.id) === "in-review") recordUnansweredFact(db, row, now);
    else recordMergeableFact(db, config, row, now);
  }
}

/**
 * Writes the answer of the user to the merge question of the PR, and gives the number of the PR and the name of its Repo. `pr` and `no`
 * write the answer for the PR, and a later answer for the PR replaces it. `repo` writes a yes for the PR and a yes for every PR of its
 * Repo. `said` is the time of the answer. It throws the reason, and writes nothing, for a PR that Lander does not follow, a promotion PR, a
 * PR that is not open, and `repo` for a Repo whose merge gate a file sets to "ask", because that setting wins over a yes for the Repo.
 */
export function recordMergeAnswer(db: Database, config: MergeConfig, pr: PullRequestName, answer: MergeAnswer, said: number): { number: number; repo: string } {
  const name = `${pr.github_repo}#${pr.number}`;
  const id = followedId(db, pr.github_repo, pr.number);
  const row =
    id === undefined
      ? null
      : db
          .query<PullRequestRepo & { id: number; number: number; state: "open" | "closed" | "merged" }, [number]>(
            `SELECT pull_request.id, pull_request.number, pull_request.state, pull_request.role, repo.id AS repo_id, repo.name AS repo FROM pull_request ${repoOfPullRequest} WHERE pull_request.id = ?`,
          )
          .get(id);
  if (row === null) throw new Error(`Lander follows no PR ${name}, so it keeps no merge answer for it.`);
  if (row.role === "promotion") {
    throw new Error(`PR ${row.number} is a promotion PR, so it has no merge question. Turn on auto-merge for it with \`gh pr merge --auto\` when Lander tells you that it is mergeable.`);
  }
  if (row.state !== "open") throw new Error(`PR ${row.number} is ${row.state}, so it takes no merge answer.`);
  const gate = mergeGateOf(config, row.repo);
  if (answer === "repo" && gate.mode === "ask" && gate.source !== "default") {
    throw new Error(`${gate.source} sets the merge gate of the Repo ${row.repo} to "${gate.mode}", and that wins over a yes for every PR of the Repo. Record pr or no.`);
  }
  const { repo_id: repoId, repo } = row;
  db.transaction(() => {
    db.query<never, [number, "yes" | "no", number]>(
      "INSERT INTO merge_answer (pull_request_id, answer, said_at) VALUES (?, ?, ?) ON CONFLICT (pull_request_id) DO UPDATE SET answer = excluded.answer, said_at = excluded.said_at",
    ).run(row.id, answer === "no" ? "no" : "yes", said);
    if (answer === "repo") {
      db.query<never, [number, number]>("INSERT INTO merge_repo_yes (repo_id, said_at) VALUES (?, ?) ON CONFLICT (repo_id) DO UPDATE SET said_at = excluded.said_at").run(repoId, said);
    }
  }).immediate();
  return { number: row.number, repo };
}

/** A stored yes of the user for every PR of a Repo: the name of the Repo, and the time of the yes. */
type KeptRepoYes = { repo: string; said_at: number };

/**
 * A stored yes for every PR of a Repo, with the file that sets the merge gate of the Repo and its mode, which decides in place of the yes,
 * or undefined when no file sets the gate, so the yes turns on auto-merge for each PR of the Repo.
 */
export type RepoYes = KeptRepoYes & { ignoredBy: { source: Exclude<GateSource, "default">; mode: GateSetting["mode"] } | undefined };

/** Each stored yes for every PR of a Repo, by the name of the Repo, with no config. */
export function readKeptRepoYeses(db: Database): KeptRepoYes[] {
  return db
    .query<KeptRepoYes, []>("SELECT repo.name AS repo, merge_repo_yes.said_at FROM merge_repo_yes JOIN repo ON repo.id = merge_repo_yes.repo_id ORDER BY repo.name")
    .all();
}

/** Each stored yes for every PR of a Repo, by the name of the Repo, with the merge gate that a file sets in place of it. */
export function readRepoYeses(db: Database, config: MergeConfig): RepoYes[] {
  return readKeptRepoYeses(db).map((yes) => {
    const { mode, source } = mergeGateOf(config, yes.repo);
    return { ...yes, ignoredBy: source === "default" ? undefined : { source, mode } };
  });
}

/** Removes the stored yes for every PR of the Repo with the name, so the agents of the Repo ask again. The answer for each PR stays. */
export function clearRepoYes(db: Database, repo: string): void {
  db.query<never, [string]>("DELETE FROM merge_repo_yes WHERE repo_id = (SELECT id FROM repo WHERE name = ?)").run(repo);
}
