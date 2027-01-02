import type { Database } from "bun:sqlite";
import { readAgents } from "../agent.ts";
import type { Config } from "../config/load.ts";
import { type HarnessName, harnessNames } from "../config/user-file.ts";
import { doneAt } from "../done.ts";
import type { HistoryState, ResumeStarter } from "./history.ts";
import { type AgentFacts, type Item, type Range, type Report, report } from "./measure.ts";

/** What `lander metrics` measures: the range, and only the agents of the Repo and of the harness when they are given. */
export type MetricsQuery = { readonly range: Range; readonly repo: string | undefined; readonly harness: HarnessName | undefined };

/** The ID of the agent that a row names. */
const byAgent = ({ agent_id }: { agent_id: number }) => agent_id;

type AgentRow = Pick<AgentFacts, "id" | "repo" | "harness" | "started_at"> & { review: 0 | 1; ended_at: number | null; removed: 0 | 1 };

/**
 * The facts of each agent of the Repo and the harness of the query, from SQLite only, in one read transaction, so a commit of telemetry
 * between two reads cannot tear them. An agent ended at its first end row. A review agent of a PR has no row of its end, so it runs while
 * `readAgents` gives it, and else its end is unknown. An Issue end records the outcome at that time, even if telemetry keeps
 * its work to follow a merge run. Each other Issue or request was done when `doneAt` says.
 */
function readFacts(db: Database, config: Pick<Config, "review_queue" | "repos">, { repo, harness }: MetricsQuery): AgentFacts[] {
  return db.transaction((): AgentFacts[] => {
    const agents = db
      .query<AgentRow, [string | null, string | null]>(
        `SELECT agent.id, repo.name AS repo, agent.harness, agent.started_at,
          EXISTS (SELECT 1 FROM review_agent WHERE review_agent.agent_id = agent.id) AS review,
          (SELECT min(ended_at) FROM agent_end WHERE agent_end.agent_id = agent.id) AS ended_at,
          EXISTS (SELECT 1 FROM agent_end WHERE agent_end.agent_id = agent.id AND agent_end.issue_id IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM work WHERE work.agent_id = agent.id AND work.issue_id = agent_end.issue_id)) AS removed
        FROM agent JOIN repo ON repo.id = agent.repo_id
        WHERE (?1 IS NULL OR repo.name = ?1) AND (?2 IS NULL OR agent.harness = ?2) ORDER BY agent.id`,
      )
      .all(repo ?? null, harness ?? null);
    const running = new Set(readAgents(db, config).map(({ id }) => id));
    const kept = db
      .query<{ agent_id: number; id: number }, []>("SELECT agent_id, id FROM work WHERE NOT EXISTS (SELECT 1 FROM agent_end WHERE agent_end.agent_id = work.agent_id AND agent_end.issue_id = work.issue_id) ORDER BY id")
      .all()
      .map(({ agent_id, id }) => ({ agent_id, done_at: doneAt(db, id) ?? null, given_up: false }));
    const ends = db
      .query<{ agent_id: number; done_at: number | null }, []>("SELECT agent_id, done_at FROM agent_end WHERE issue_id IS NOT NULL ORDER BY id")
      .all()
      .map(({ agent_id, done_at }) => ({ agent_id, done_at, given_up: done_at === null }));
    const items = Map.groupBy<number, Item & { agent_id: number }>([...kept, ...ends], byAgent);
    const states = Map.groupBy(db.query<HistoryState & { agent_id: number; at: number }, []>("SELECT agent_id, at, kind, reason, stage FROM agent_state ORDER BY agent_id, at, id").all(), byAgent);
    const resumes = Map.groupBy(db.query<{ agent_id: number; at: number; started_by: ResumeStarter }, []>("SELECT agent_id, at, started_by FROM agent_resume ORDER BY agent_id, at, id").all(), byAgent);
    const failures = Map.groupBy(
      db
        .query<{ agent_id: number; reported_at: number; fixed: 0 | 1 }, []>(
          `SELECT work.agent_id, qa_run.reported_at,
            EXISTS (SELECT 1 FROM pull_request WHERE pull_request.work_id = qa_run.work_id AND pull_request.role = 'fix' AND pull_request.opened_at > qa_run.reported_at) AS fixed
          FROM qa_run JOIN work ON work.id = qa_run.work_id WHERE qa_run.result = 'fail' ORDER BY qa_run.id`,
        )
        .all(),
      byAgent,
    );
    const merged = Map.groupBy(
      db
        .query<{ agent_id: number; opened_at: number; merged_at: number | null }, []>(
          `SELECT work.agent_id, pull_request.opened_at, pull_request.merged_at FROM pull_request JOIN work ON work.id = pull_request.work_id
          WHERE pull_request.state = 'merged' AND pull_request.role IN ('change', 'fix') ORDER BY pull_request.id`,
        )
        .all(),
      byAgent,
    );
    return agents.map(({ review, ended_at, removed, ...agent }) => ({
      ...agent,
      end: review === 1 && !running.has(agent.id) ? "unknown" : ended_at === null ? "running" : { at: ended_at, removed: removed === 1 },
      items: (items.get(agent.id) ?? []).map(({ done_at, given_up }) => ({ done_at, given_up })),
      states: states.get(agent.id) ?? [],
      resumes: resumes.get(agent.id) ?? [],
      qa_failures: (failures.get(agent.id) ?? []).map(({ reported_at, fixed }) => ({ reported_at, fixed: fixed === 1 })),
      merged: merged.get(agent.id) ?? [],
    }));
  }).deferred();
}

/**
 * The report of `lander metrics` for the query, with one group for each harness of the config, or only for the harness of the query. It
 * reads SQLite only and writes nothing. `now` ends the time of each agent that runs.
 */
export function readMetrics(db: Database, config: Pick<Config, "review_queue" | "repos">, query: MetricsQuery, now: number): Report {
  return report(readFacts(db, config, query), query.harness === undefined ? harnessNames : [query.harness], query.range, now);
}
