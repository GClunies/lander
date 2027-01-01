import type { Database } from "bun:sqlite";
import type { Config } from "../../core/config/load.ts";
import type { TrackerName } from "../../core/config/user-file.ts";
import { readWorkRows } from "../../core/rows.ts";
import { settingsOf } from "../../core/rungs/rungs.ts";
import { type Stage, stage } from "../../core/stage.ts";
import type { Change } from "../../core/sync/change.ts";
import { deriveWrite } from "../../core/sync/write.ts";
import type { GitHub } from "../github.ts";
import type { Poll } from "../pull-request/pull-request.ts";
import { githubWriter } from "./github-writes.ts";
import type { Linear } from "./linear.ts";
import { linearWriter } from "./linear-writes.ts";
import { sendWrites, type Writers } from "./send.ts";
import { landedStatuses } from "./statuses.ts";

/** The writes to GitHub and to Linear through their GraphQL APIs. */
export function connectWriters(github: GitHub, linear: Linear): Writers {
  return { github: githubWriter(github), linear: linearWriter(linear) };
}

/**
 * The change that closes a landed Issue in each Tracker. A Linear Issue closes by its workflow state, so its close is a write of the
 * status to the first done state of its team, with the workflow state as its base, and a person who moves the Issue first keeps it.
 */
const closes = {
  github: { field: "state", kind: "set", value: "closed" },
  linear: { field: "status", kind: "set", value: { project: null, name: null } },
} as const satisfies Record<TrackerName, Change>;

/** The change to a status by its name: on GitHub in each Project of the Issue, and not its issue status, and in Linear its workflow state. */
function toStatus(tracker: TrackerName, name: string): Change {
  return { field: "status", kind: "set", value: { project: tracker === "github" ? "each" : null, name } };
}

/** An Issue of an agent, with the ID of the Issue in its Tracker. */
type WorkIssue = { work_id: number; issue_id: number; tracker: TrackerName; source_id: string; state: "open" | "closed" };

/**
 * The writes that the stage of the Issue asks of its Tracker, each with the source ID that names it. A landed Issue that is open
 * closes, and a landed GitHub Issue gets the status "Done" when Lander set the status of a rung on it (`ARCH-TRACKER-008`). A merge
 * commit that is live on a rung with a `status` sets the status, one time for the commit and the rung, so a fix PR whose merge commit
 * climbs again sets it again.
 */
function writesOf(db: Database, config: Config, issue: WorkIssue, current: Stage): { source_id: string; change: Change }[] {
  if (current.kind === "landed") {
    const landed = landedStatuses[issue.tracker];
    const statusDone = db.query<{ id: number }, [number]>("SELECT id FROM write WHERE issue_id = ? AND source_id GLOB 'status:*' AND outcome = 'done'").get(issue.issue_id) !== null;
    return [
      ...(issue.state === "open" ? [{ source_id: `closed:${issue.tracker}:${issue.source_id}`, change: closes[issue.tracker] }] : []),
      ...(landed !== undefined && statusDone ? [{ source_id: `landed_status:${issue.tracker}:${issue.source_id}`, change: toStatus(issue.tracker, landed) }] : []),
    ];
  }
  if (current.kind !== "qa") return [];
  const status = settingsOf(db, config, current.climb)?.rung.status;
  if (status === undefined) return [];
  return [{ source_id: `status:${issue.tracker}:${issue.source_id}:${current.climb.rung.id}:${current.climb.commit}`, change: toStatus(issue.tracker, status) }];
}

/**
 * Derives the writes that the stage of each Issue of an agent asks of its Tracker, each one time, and then sends each pending write,
 * of the stage or of the user, with `sendWrites`. A write that a person changed in the Tracker after the last read of Lander is
 * skipped, so an Issue that the user opens again stays open, and a status that a person sets stays. Lander reads the state of an Issue
 * only as open or closed and reads no stage from a status, so a status that it sets moves no Issue. Gives true when a move settled.
 */
export async function writeTrackers(poll: Poll, writers: Writers, config: Config): Promise<boolean> {
  const { db } = poll;
  const issues = db
    .query<WorkIssue, []>("SELECT work.id AS work_id, issue.id AS issue_id, issue.tracker, issue.source_id, issue.state FROM work JOIN issue ON issue.id = work.issue_id ORDER BY work.id")
    .all();
  for (const issue of issues) {
    for (const { source_id, change } of writesOf(db, config, issue, stage(readWorkRows(db, issue.work_id)))) deriveWrite(db, issue.issue_id, source_id, change, poll.now());
  }
  return sendWrites(poll, writers, config.repos);
}

/**
 * Gives a function that runs each job that it gets after each job that it got before has ended, failed or not. Telemetry runs the read
 * of the Issues and the sends through one, so a read that started before a send cannot commit its older value of an Issue after the
 * send confirmed the new one.
 */
export function inTurn(): <T>(job: () => Promise<T>) => Promise<T> {
  let last: Promise<unknown> = Promise.resolve();
  return (job) => {
    const next = last.then(job);
    last = next.catch(() => undefined);
    return next;
  };
}

/**
 * Gives a function that runs `run`, one run at a time, so two runs of the sends never send one write, or one create, at the same time.
 * A call while a run goes on asks for one more run after it, and gives the promise that ends after that run, so a write that a commit
 * adds during a run goes out in the next run.
 */
export function oneAtATime(run: () => Promise<void>): () => Promise<void> {
  let running: Promise<void> | undefined;
  let again = false;
  return () => {
    if (running !== undefined) {
      again = true;
      return running;
    }
    running = (async () => {
      try {
        do {
          again = false;
          await run();
        } while (again);
      } finally {
        running = undefined;
      }
    })();
    return running;
  };
}
