import type { ColumnName } from "../../src/core/config/user-file.ts";
import { isFinal, type Stage } from "../../src/core/stage.ts";
import type { ClosedIssue, IssueWork } from "../../src/core/work.ts";

/** The time of the last read of the board in its tests, which is also the time of the newest signal of each Issue. */
export const now = 1_000_000_000;

/** The columns of a board with no setting for them. */
export const defaultColumns: readonly ColumnName[] = ["phase", "status", "estimate", "blockers", "pr", "agent", "updated"];

/**
 * An Issue of the first Repo with no Project, as `readWork` gives it: an Issue in a final stage is closed as Done, and each other Issue is
 * open as Todo, with the blockers of its stage.
 */
export function issue(id: number, title: string, stage: Stage): IssueWork {
  const tracked = isFinal(stage) ? ({ state: "closed", status: "Done", phase: "completed" } as const) : ({ state: "open", status: "Todo", phase: "planned" } as const);
  return {
    id,
    repo_id: 1,
    project_id: null,
    key: `#${id}`,
    title,
    ...tracked,
    short_status: null,
    status_position: 1,
    estimate: null,
    assignees: [],
    labels: [],
    blockers: stage.kind === "blocked" ? stage.blockers : [],
    url: `https://github.com/acme/data/issues/${id}`,
    stage,
    older_open: false,
    merge: null,
    changed_at: now,
    agent_id: null,
    write_pending: false,
  };
}

/** An Issue that closed in its Tracker and that no agent has, as Done. */
export function closedIssue(id: number, title: string): ClosedIssue {
  return { ...issue(id, title, { kind: "landed", reason: "" }), stage: null };
}
