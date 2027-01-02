import type { Database } from "bun:sqlite";
import { gateOf } from "./config/gates.ts";
import type { Config } from "./config/load.ts";
import { recordMergeableFact, recordUnansweredFact } from "./merge.ts";
import { readPromotionRows, type RungName } from "./rows.ts";
import { kindOf } from "./config/kind-of.ts";
import { type Climbing, type ClimbSettings, readClimbs, settingsOf } from "./rungs/rungs.ts";
import { recordSignal } from "./signal.ts";
import { beforeTheMerge, type Climb, isApproved, type Stage } from "./stage.ts";

/**
 * Where the promotion of a merge commit to its rung gets the yes of the user. It needs no yes for a rung other than prod, for the gate
 * `promote_prod = "auto"`, and for a kind with no promotion. The approval of the promotion PR on GitHub is the yes for a kind whose
 * promotion is a PR. Each other kind waits for the yes on the board.
 */
type Yes = "none" | "approval" | "board";

function yesOf(config: Config, { repo, rung }: ClimbSettings, next: Climb): Yes {
  const kind = kindOf("promote", rung.promote.kind);
  if (next.rung.name !== "prod" || kind.preference(rung.promote) === undefined || gateOf(config.gates, repo, "promote_prod") === "auto") return "none";
  return kind.pullRequests === undefined ? "board" : "approval";
}

/** The time when the user said yes on the board to the promotion of the merge commit to its rung, or null before the yes. */
function saidAt(db: Database, next: Climb): number | null {
  return db.query<{ said_at: number }, [number, string]>("SELECT said_at FROM promote_yes WHERE rung_id = ? AND commit_sha = ?").get(next.rung.id, next.commit)?.said_at ?? null;
}

/**
 * The time of the yes that the promotion of the merge commit to its next rung waits for: the yes on the board, or the first approval of
 * a promotion PR to the rung that carries the Issue or request. It gives null before the yes, and undefined when the promotion waits for no yes.
 */
export function yesAt(db: Database, config: Config, climb: Climbing): number | null | undefined {
  const yes = yesOf(config, climb, climb.next);
  if (yes === "none") return undefined;
  if (yes === "board") return saidAt(db, climb.next);
  return (
    db
      .query<{ at: number | null }, [number, number]>(
        `SELECT min(review.submitted_at) AS at FROM review
          JOIN pull_request AS promotion ON promotion.id = review.pull_request_id
          JOIN promotion_work ON promotion_work.pull_request_id = promotion.id
        WHERE promotion_work.work_id = ? AND promotion.rung_id = ? AND review.state = 'approved'`,
      )
      .get(climb.work_id, climb.next.rung.id)?.at ?? null
  );
}

/** The promotion PRs to the rung of the climb that are open and carry the Issue or request of the merged PR, oldest first. */
function openPromotions(db: Database, next: Climb): { id: number; number: number }[] {
  return db
    .query<{ id: number; number: number }, [number, number]>(
      `SELECT promotion.id, promotion.number FROM pull_request AS promotion
        JOIN promotion_work ON promotion_work.pull_request_id = promotion.id
        JOIN pull_request AS merged ON merged.work_id = promotion_work.work_id
      WHERE merged.id = ? AND promotion.rung_id = ? AND promotion.state = 'open' ORDER BY promotion.id`,
    )
    .all(next.pull_request_id, next.rung.id);
}

function approved(db: Database, pullRequestId: number): boolean {
  const { reviews, pullRequest } = readPromotionRows(db, pullRequestId);
  return isApproved(reviews, pullRequest);
}

/**
 * The stage with the gate `promote_prod` of the Repo. A merge commit that can go to prod shows the wait for the yes of the user on the
 * board, or the wait for an approval of the promotion PR that carries it. Each other promotion waits for its agent.
 */
export function withPromoteGate(db: Database, config: Config, result: Stage): Stage {
  if (result.kind !== "merged" && result.kind !== "qa-passed") return result;
  const settings = settingsOf(db, config, result.next);
  if (settings === undefined || kindOf("promote", settings.rung.promote.kind).preference(settings.rung.promote) === undefined) return result;
  const yes = yesOf(config, settings, result.next);
  if (yes === "board" && saidAt(db, result.next) === null) return { ...result, waits: { kind: "yes" }, reason: `press y to allow the promotion to ${result.next.rung.name}` };
  const waiting = yes === "approval" ? openPromotions(db, result.next).find(({ id }) => !approved(db, id)) : undefined;
  return waiting === undefined ? { ...result, waits: { kind: "agent" } } : { ...result, waits: { kind: "approval", number: waiting.number }, reason: `waiting for an approval of promotion PR ${waiting.number}` };
}

/**
 * Writes the yes of the user to the promotion of the merge commit of the stage to its rung, and gives the name of the rung. It gives
 * undefined, and writes nothing, when the promotion waits for no yes on the board.
 */
export function sayPromoteYes(db: Database, config: Config, result: Stage, now: number): RungName | undefined {
  if (result.kind !== "merged" && result.kind !== "qa-passed") return undefined;
  const settings = settingsOf(db, config, result.next);
  if (settings === undefined || yesOf(config, settings, result.next) !== "board" || saidAt(db, result.next) !== null) return undefined;
  db.query<never, [number, string, number]>("INSERT INTO promote_yes (rung_id, commit_sha, said_at) VALUES (?, ?, ?)").run(result.next.rung.id, result.next.commit, now);
  return result.next.rung.name;
}

/** An open promotion PR, with its rung. */
type PromotionRow = { id: number; github_repo: string; number: number; head_sha: string; rung_id: number };

/**
 * Writes the fact that a merge commit can go to its rung, for each Issue or request whose rung has a promotion, when the gate permits it: with
 * no yes, or after the yes of the user on the board. Then it writes the mergeable fact of each open promotion PR when each Issue or request that the
 * PR carries can go to the rung of the PR, and, when the gate asks, when the PR has an approval. That fact tells the agent to turn on auto-merge.
 */
export function recordPromoteFacts(db: Database, config: Config, now: () => number): void {
  const climbs = readClimbs(db, config);
  for (const climb of climbs) {
    const { next, rung, pullRequest } = climb;
    if (kindOf("promote", rung.promote.kind).preference(rung.promote) === undefined) continue;
    if (yesOf(config, climb, next) === "board" && saidAt(db, next) === null) continue;
    recordSignal(db, {
      source_id: `promote:${next.rung.id}:${next.commit}`,
      observed_at: now(),
      pull_request_id: next.pull_request_id,
      issue_id: null,
      origin: "Lander",
      fact: `the merge commit ${next.commit.slice(0, 7)} of PR ${pullRequest.number} can go to ${next.rung.name}`,
      action: "Promote it",
      url: pullRequest.url,
      step: "qa",
    });
  }
  const carried = db.query<{ work_id: number }, [number]>("SELECT work_id FROM promotion_work WHERE pull_request_id = ? ORDER BY work_id");
  for (const promotion of db
    .query<PromotionRow, []>("SELECT id, github_repo, number, head_sha, rung_id FROM pull_request WHERE role = 'promotion' AND state = 'open' ORDER BY id")
    .all()) {
    const rows = readPromotionRows(db, promotion.id);
    const before = beforeTheMerge(rows, rows.pullRequest);
    if (before.kind === "in-review") recordUnansweredFact(db, promotion, now);
    if (before.kind !== "mergeable") continue;
    const climbing = carried.all(promotion.id).map(({ work_id }) => climbs.find((climb) => climb.work_id === work_id && climb.next.rung.id === promotion.rung_id));
    const [first] = climbing;
    if (first === undefined || climbing.includes(undefined)) continue;
    if (yesOf(config, first, first.next) === "approval" && !isApproved(rows.reviews, rows.pullRequest)) continue;
    recordMergeableFact(db, config, promotion, now);
  }
}
