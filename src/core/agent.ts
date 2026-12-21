import type { Database } from "bun:sqlite";
import type { Config } from "./config/load.ts";
import type { AbsolutePath, HarnessName, TrackerName } from "./config/user-file.ts";
import { readReviewQueue } from "./review-queue.ts";
import { readIssueRows, readWorkRows } from "./rows.ts";
import { isFinal, openBlockers, stage } from "./stage.ts";

/** How an agent started: `manual` with a key of the board or with `lander start`, or `auto` for an Issue with the label of `auto_start_label`. */
export type Start = "manual" | "auto";

/** An Issue that an agent can execute or plan, with the name of its Repo, its Tracker, and the agent that has it, if one has it. */
export type IssueRow = { id: number; repo: string; tracker: TrackerName; key: string; title: string; body: string; url: string; agent_id: number | null };

/**
 * An agent that runs: it has an Issue or request that is not in a final stage, it is a plan agent that runs, it is the review agent of the
 * PR that the review queue shows, or it is a review by hand that runs. The repo is the name of its Repo. The block and the folder are the
 * `Tab` of the harness contract, and the session is null until the harness gives it. The label is the key and the title of the Issue
 * of its first Issue, its request, what a plan agent plans, or the PR of a review. The tab name is the name of its Rex tab that Lander
 * chose at the start, or null for a tab with no name of Lander.
 */
export type AgentRow = { id: number; repo: string; harness: HarnessName; start: Start; session: string | null; block: string; folder: AbsolutePath; label: string; tab_name: string | null };

/** A plan agent that runs, and what it plans: one Issue, or the Issues of one Project in the Repo of the agent. */
export type PlanRow = { agent_id: number; repo_id: number } & ({ issue_id: number; project_id: null } | { issue_id: null; project_id: number });

/**
 * A new agent in its Repo. The block and the folder are the `Tab` of the harness contract, the branch is the branch that Lander made for
 * the worktree, if it made one, and the tab name is the name of the tab that Lander chose, if it chose one.
 */
export type NewTab = { repo: string; harness: HarnessName; start: Start; block: string; folder: AbsolutePath; started_at: number; branch: string | null; tab_name: string | null };

/**
 * The row of `work` of a new agent: an Issue, a request with no Issue, or a request with no Issue whose rows `follow` writes in the
 * transaction of the row, with the ID of the row and the start time of the agent, for example the open PR that the agent
 * takes over.
 */
export type NewWork =
  | { issue_id: number; request: null }
  | { issue_id: null; request: string }
  | { issue_id: null; request: string; follow: (db: Database, workId: number, startedAt: number) => void };

/**
 * What a new agent works on: its Issues or its request, the Issue or the Project in its Repo that it plans, or the PR of another person that it
 * reviews. A plan agent and a review agent have no row of `work`, because they open no PR of their own.
 */
export type Subject =
  | { readonly kind: "work"; readonly work: readonly NewWork[] }
  | { readonly kind: "plan"; readonly issue_id: number; readonly project_id: null }
  | { readonly kind: "plan"; readonly issue_id: null; readonly project_id: number }
  | { readonly kind: "review"; readonly github_repo: string; readonly number: number; readonly by_hand: boolean };

/** The Repos of the config, by name. A reader of open work reads only the rows of these Repos, and the rows of each other Repo stay. */
export type ConfigRepos = readonly Pick<Config["repos"][number], "name">[];

/** The names of the Repos as one JSON array, for `json_each` in a query. */
export function repoNames(repos: ConfigRepos): string {
  return JSON.stringify(repos.map(({ name }) => name));
}

/** The Issues of the Repos whose key or URL is the reference, for example "#14", "DATA-123", or the URL of the Issue. */
export function findIssues(db: Database, reference: string, repos: ConfigRepos): IssueRow[] {
  return db
    .query<IssueRow, [string, string]>(
      `SELECT issue.id, repo.name AS repo, issue.tracker, issue.key, issue.title, issue.body, issue.url, work.agent_id
      FROM issue JOIN repo ON repo.id = issue.repo_id LEFT JOIN work ON work.issue_id = issue.id
      WHERE (issue.key = ?1 OR issue.url = ?1) AND repo.name IN (SELECT value FROM json_each(?2)) ORDER BY issue.id`,
    )
    .all(reference, repoNames(repos));
}

/** The one Issue of the Repos whose key or URL is the reference. No Issue, or two Issues with the key, throw the reason. */
export function findIssue(db: Database, reference: string, repos: ConfigRepos): IssueRow {
  const [issue, ...others] = findIssues(db, reference, repos);
  if (issue === undefined) throw new Error(`No Issue has the key or the URL ${reference}.`);
  if (others.length > 0) throw new Error(`${others.length + 1} Issues have the key ${reference}. Give the URL of one: ${[issue, ...others].map((i) => i.url).join(", ")}.`);
  return issue;
}

/**
 * The plan agents that run, oldest first. A plan agent runs until a later agent executes the Issue that it plans, or an Issue of
 * the Project that it plans in its Repo. A later agent has a higher ID.
 */
export function readPlans(db: Database): PlanRow[] {
  return db
    .query<PlanRow, []>(
      `SELECT plan.agent_id, agent.repo_id, plan.issue_id, plan.project_id FROM plan JOIN agent ON agent.id = plan.agent_id
      WHERE NOT EXISTS (
        SELECT 1 FROM work JOIN issue ON issue.id = work.issue_id
        WHERE work.agent_id > plan.agent_id AND (issue.id = plan.issue_id OR (issue.repo_id = agent.repo_id AND EXISTS (SELECT 1 FROM issue_project WHERE issue_project.issue_id = issue.id AND issue_project.project_id = plan.project_id))))
      ORDER BY plan.agent_id`,
    )
    .all();
}

/** The agents with an Issue or request that is not in a final stage, and the plan agents that run. An agent from before migration 4 has no tab. */
export function agentsWithWork(db: Database): AgentRow[] {
  const work = db.query<{ id: number }, [number]>("SELECT id FROM work WHERE agent_id = ?");
  const plans = new Set(readPlans(db).map((plan) => plan.agent_id));
  return db
    .query<AgentRow, []>(
      `SELECT agent.id, repo.name AS repo, harness, start, session, block, folder, tab_name, coalesce(
          (SELECT coalesce(issue.key || ' ' || issue.title, work.request) FROM work LEFT JOIN issue ON issue.id = work.issue_id WHERE work.agent_id = agent.id ORDER BY work.id LIMIT 1),
          (SELECT 'Plan of ' || coalesce(issue.key || ' ' || issue.title, 'the Project ' || project.title) FROM plan LEFT JOIN issue ON issue.id = plan.issue_id LEFT JOIN project ON project.id = plan.project_id WHERE plan.agent_id = agent.id)
        ) AS label
      FROM agent JOIN repo ON repo.id = agent.repo_id WHERE block IS NOT NULL ORDER BY agent.id`,
    )
    .all()
    .filter((agent) => plans.has(agent.id) || work.all(agent.id).some(({ id }) => !isFinal(stage(readWorkRows(db, id)))));
}

/**
 * The agents that run, oldest first: each agent with an Issue or request that is not in a final stage, each plan agent that runs, the
 * review agent of the PR that the review queue shows, and each review by hand that runs. A review of the queue closes the tab of the
 * review of the queue before it, so only one review of the queue runs.
 */
export function readAgents(db: Database, config: Pick<Config, "review_queue" | "repos">): AgentRow[] {
  const { agent, byHand } = readReviewQueue(db, config.review_queue, config.repos);
  return [...agentsWithWork(db), ...(agent === undefined ? [] : [agent]), ...byHand.map((review) => review.agent)].toSorted((a, b) => a.id - b.id);
}

/**
 * The queue of auto agents: the open Issues of the Repos of the config with the label that no agent has and no Issue blocks, oldest first,
 * and the count of the auto agents that run. A lost auto agent runs until its Issue is in a final stage, so it counts, and so does an auto
 * agent of a Repo that left the config, because its tab still runs.
 */
export function autoQueue(db: Database, label: string, repos: ConfigRepos): { ready: { id: number; url: string }[]; running: number } {
  const ready = db
    .query<{ id: number; url: string }, [string, string]>(
      `SELECT issue.id, issue.url FROM issue JOIN repo ON repo.id = issue.repo_id
      WHERE issue.state = 'open' AND repo.name IN (SELECT value FROM json_each(?2))
        AND EXISTS (SELECT 1 FROM json_each(issue.labels) WHERE json_each.value = ?1) AND NOT EXISTS (SELECT 1 FROM work WHERE work.issue_id = issue.id)
      ORDER BY issue.id`,
    )
    .all(label, repoNames(repos))
    .filter(({ id }) => openBlockers(readIssueRows(db, id)).length === 0);
  return { ready, running: agentsWithWork(db).filter((agent) => agent.start === "auto").length };
}

/**
 * A signal for an agent: its ID, the fact, and its link. `interrupted` is true when a delivery of the signal started and did not finish,
 * because telemetry stopped during it, so the harness can have the fact already.
 */
export type SignalRow = { id: number; fact: string; url: string; interrupted: boolean };

/**
 * The signals of the Issues and the request of the agent that telemetry saw after the start and whose delivery did not finish, oldest first: each
 * signal with no `delivery` row, and each signal whose `delivery` row is not finished. A signal of an Issue or request belongs to the Issue, to one
 * of its PRs, or to a promotion PR that carries it.
 */
export function undeliveredSignals(db: Database, agentId: number): SignalRow[] {
  return db
    .query<Omit<SignalRow, "interrupted"> & { interrupted: 0 | 1 }, [number]>(
      `SELECT signal.id, signal.fact, signal.url, delivery.signal_id IS NOT NULL AS interrupted FROM signal JOIN agent ON agent.id = ?1
      LEFT JOIN delivery ON delivery.signal_id = signal.id AND delivery.agent_id = ?1
      WHERE signal.observed_at >= agent.started_at
        AND (signal.issue_id IN (SELECT issue_id FROM work WHERE agent_id = ?1)
          OR signal.pull_request_id IN (SELECT pull_request.id FROM pull_request JOIN work ON work.id = pull_request.work_id WHERE work.agent_id = ?1)
          OR signal.pull_request_id IN (SELECT promotion_work.pull_request_id FROM promotion_work JOIN work ON work.id = promotion_work.work_id WHERE work.agent_id = ?1))
        AND coalesce(delivery.finished, 0) = 0
      ORDER BY signal.observed_at, signal.id`,
    )
    .all(agentId)
    .map((signal) => ({ ...signal, interrupted: signal.interrupted === 1 }));
}

/**
 * Gives the signals to the agent with `send`, and records the state of each delivery in its `delivery` row: `finished = 0` before the
 * send starts, and `finished = 1` when `send` returns, because then the harness has the fact. So a stop of telemetry during the send
 * leaves the row of each signal with `finished = 0`, and the next delivery gives the signal again as a fact that can be a repeat. A send
 * that fails removes the rows that it wrote and throws the error, because the harness does not have the fact.
 */
export async function deliverSignals(db: Database, agentId: number, signals: readonly SignalRow[], send: () => Promise<void>): Promise<void> {
  const write = (sql: string, rows: readonly SignalRow[]) => {
    const statement = db.query<never, [number, number]>(sql);
    db.transaction(() => {
      for (const { id } of rows) statement.run(id, agentId);
    }).immediate();
  };
  const unsent = signals.filter(({ interrupted }) => !interrupted);
  write("INSERT INTO delivery (signal_id, agent_id, finished) VALUES (?, ?, 0)", unsent);
  try {
    await send();
  } catch (error) {
    write("DELETE FROM delivery WHERE signal_id = ? AND agent_id = ?", unsent);
    throw error;
  }
  write("UPDATE delivery SET finished = 1 WHERE signal_id = ? AND agent_id = ?", signals);
}

/** Moves the agent from the tab `from` to the new tab of a resume. It changes nothing and gives false when the agent is in another tab already. */
export function moveAgent(db: Database, id: number, from: string, to: { session: string; block: string }): boolean {
  return (
    db
      .query<never, { id: number; from: string; session: string; block: string }>("UPDATE agent SET session = $session, block = $block WHERE id = $id AND block = $from")
      .run({ id, from, ...to }).changes === 1
  );
}

/**
 * Writes the agent with its tab and the rows of its subject in one transaction, and gives the ID of the agent. A Repo with no row gets
 * one. A `follow` of a row of `work` that throws writes no row. The agent has no session until `recordSession` writes it.
 */
export function recordAgent(db: Database, tab: NewTab, subject: Subject): number {
  return db.transaction(() => {
    db.query<never, [string]>("INSERT INTO repo (name) VALUES (?) ON CONFLICT (name) DO NOTHING").run(tab.repo);
    const { lastInsertRowid } = db
      .query<never, NewTab>(
        "INSERT INTO agent (repo_id, harness, start, block, folder, started_at, branch, tab_name) VALUES ((SELECT id FROM repo WHERE name = $repo), $harness, $start, $block, $folder, $started_at, $branch, $tab_name)",
      )
      .run(tab);
    const id = Number(lastInsertRowid);
    switch (subject.kind) {
      case "work": {
        const insert = db.query<never, [number, number | null, string | null]>("INSERT INTO work (agent_id, issue_id, request) VALUES (?, ?, ?)");
        for (const work of subject.work) {
          const workId = Number(insert.run(id, work.issue_id, work.request).lastInsertRowid);
          if ("follow" in work) work.follow(db, workId, tab.started_at);
        }
        break;
      }
      case "plan":
        db.query<never, [number, number | null, number | null]>("INSERT INTO plan (agent_id, issue_id, project_id) VALUES (?, ?, ?)").run(id, subject.issue_id, subject.project_id);
        break;
      case "review":
        db.query<never, [number, string, number, number]>("INSERT INTO review_agent (agent_id, github_repo, number, by_hand) VALUES (?, ?, ?, ?)").run(
          id,
          subject.github_repo,
          subject.number,
          Number(subject.by_hand),
        );
        break;
    }
    return id;
  }).immediate();
}

/**
 * The auto agents with a tab and no session. Only telemetry starts an auto agent and writes its session, and one telemetry process
 * runs, so when telemetry starts, each such agent is a start that the stop of the process before it interrupted.
 */
export function interruptedStarts(db: Database): { id: number; block: string }[] {
  return db.query<{ id: number; block: string }, []>("SELECT id, block FROM agent WHERE start = 'auto' AND block IS NOT NULL AND session IS NULL ORDER BY id").all();
}

/** Writes the session that the harness gave to an agent with no session. */
export function recordSession(db: Database, id: number, session: string): void {
  db.query<never, [string, number]>("UPDATE agent SET session = ? WHERE id = ? AND session IS NULL").run(session, id);
}

/**
 * Removes the rows of the table with the rowids, and first each row that names one of them through a foreign key of the schema, at any
 * depth. So the removal never fails on a foreign key, and a second removal changes nothing.
 */
function removeWithDependents(db: Database, table: string, rowids: readonly number[]): void {
  if (rowids.length === 0) return;
  const ids = JSON.stringify(rowids);
  const references = db
    .query<{ name: string; from: string; to: string }, [string]>(
      "SELECT schema.name, key.\"from\", key.\"to\" FROM sqlite_schema AS schema, pragma_foreign_key_list(schema.name) AS key WHERE schema.type = 'table' AND key.\"table\" = ?",
    )
    .all(table);
  for (const { name, from, to } of references) {
    const dependents = db
      .query<{ dependent: number }, [string]>(`SELECT rowid AS dependent FROM ${name} WHERE ${from} IN (SELECT ${to} FROM ${table} WHERE rowid IN (SELECT value FROM json_each(?)))`)
      .all(ids);
    removeWithDependents(db, name, dependents.map(({ dependent }) => dependent));
  }
  db.query<never, [string]>(`DELETE FROM ${table} WHERE rowid IN (SELECT value FROM json_each(?))`).run(ids);
}

/**
 * Removes an agent whose harness gave no session, with each row that names it: the rows of its subject, and the rows that telemetry wrote
 * for its Issues and its request before the session came, for example a PR that closes the Issue and the facts of that PR. Then the target of the start
 * can start again, and a poll writes those rows again only for a new agent.
 */
export function forgetAgent(db: Database, id: number): void {
  db.transaction(() => removeWithDependents(db, "agent", [id])).immediate();
}
