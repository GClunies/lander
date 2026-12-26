import type { Database } from "bun:sqlite";
import type { Stage } from "../stage.ts";

/** Why an agent needs the user: its harness asks a question, a permission, or a sign-in; it is stuck; or Lander lost contact with it and cannot resume it. */
export type NeedsYouReason = "question" | "permission" | "auth" | "stuck" | "lost";

/**
 * One state of an agent in its history, as a row of `agent_state` holds it: a harness turn runs, the agent waits for a fact that it expects,
 * it needs the user with the reason, or telemetry did not observe it, because telemetry stopped. The stage is the stage of the line that
 * decided the state, null when no line has a stage, and null for `unobserved`. No code reads it to decide a stage or a state.
 */
export type HistoryState =
  | { readonly kind: "turn" | "waiting"; readonly reason: null; readonly stage: Stage["kind"] | null }
  | { readonly kind: "needs_you"; readonly reason: NeedsYouReason; readonly stage: Stage["kind"] | null }
  | { readonly kind: "unobserved"; readonly reason: null; readonly stage: null };

/** Who started a resume, as a row of `agent_resume` holds it: the user, with `t` on the board or with `lander review`, or the auto resume of telemetry. */
export type ResumeStarter = "user" | "telemetry";

/**
 * Writes one `agent_state` row with the state of the agent in its tab `block` at the time `at`, when the state differs from the newest row
 * of the agent in its kind, its reason, or its stage. The read of the newest row and the write are one `BEGIN IMMEDIATE` transaction, so a
 * repeat writes nothing. It writes nothing when the agent is gone, is in another tab, or ended, because a watch of telemetry holds the row
 * of an agent until the next reconcile, after another process removed or ended the agent. Only telemetry calls it.
 */
export function recordState(db: Database, agent: { readonly id: number; readonly block: string }, state: HistoryState, at: number): void {
  db.transaction(() => {
    const newest = db.query<HistoryState, [number]>("SELECT kind, reason, stage FROM agent_state WHERE agent_id = ? ORDER BY at DESC, id DESC LIMIT 1").get(agent.id);
    if (newest?.kind === state.kind && newest.reason === state.reason && newest.stage === state.stage) return;
    db.query<never, [number, HistoryState["kind"], HistoryState["reason"], HistoryState["stage"], number, string]>(
      `INSERT INTO agent_state (agent_id, at, kind, reason, stage) SELECT id, ?, ?, ?, ? FROM agent WHERE id = ? AND block = ?
        AND NOT EXISTS (SELECT 1 FROM agent_end WHERE agent_end.agent_id = agent.id)
        AND NOT EXISTS (SELECT 1 FROM project_review WHERE project_review.agent_id = agent.id AND project_review.ended_at IS NOT NULL)`,
    ).run(at, state.kind, state.reason, state.stage, agent.id, agent.block);
  }).immediate();
}
