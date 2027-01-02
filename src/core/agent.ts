import type { Database } from "bun:sqlite";
import { type Config, type ConfigRepos, repoNames } from "./config/load.ts";
import type { AbsolutePath, HarnessName } from "./config/user-file.ts";
import { doneAt } from "./done.ts";
import { currentMergeStage } from "./merge.ts";
import { currentBlockerAction } from "./project.ts";
import type { ResumeStarter } from "./metrics/history.ts";
import { type PullRequestName, readReviewQueue } from "./review-queue.ts";
import { followedId, readWorkRows } from "./rows.ts";
import { baseSignal, deletedIssueSignal, hasSignal, mergeableSignal, type SignalOrigin, unansweredSignal } from "./signal.ts";
import { isFinal, newestPullRequest, stage } from "./stage.ts";

/** An Issue that an agent can execute, with the name of its Repo, and the agent that has it, if one has it. */
export type IssueRow = { id: number; repo: string; key: string; title: string; body: string; url: string; agent_id: number | null };

/**
 * An agent that runs: it has Issues or requests and has not ended, it is the review agent of the PR that the review queue
 * shows, or it is a review by hand that runs. The repo is the name of its Repo. The block and the folder are the `Tab` of the harness
 * contract, and the session is null until the harness gives it. The label is the key and the title of the Issue of its first Issue, its
 * request, or the PR of a review. The tab name is the name of its Rex tab that Lander chose at the start, or null for a tab with no name
 * of Lander.
 */
export type AgentRow = { id: number; repo: string; harness: HarnessName; session: string | null; block: string; folder: AbsolutePath; label: string; tab_name: string | null };

/**
 * A new agent in its Repo. The block and the folder are the `Tab` of the harness contract, the branch is the branch that Lander made for
 * the worktree, if it made one, and the tab name is the name of the tab that Lander chose, if it chose one.
 */
export type NewTab = { repo: string; harness: HarnessName; block: string; folder: AbsolutePath; started_at: number; branch: string | null; tab_name: string | null };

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
 * What a new agent works on: its Issues or its request, or the PR of another person that it reviews. `project_id` is the ID of the row of the
 * Project that the start named, or null for a start on an Issue, a request, or a PR. A review agent has no row of `work`, because it opens
 * no PR of its own.
 */
export type Subject =
  | { readonly kind: "work"; readonly work: readonly NewWork[]; readonly project_id: number | null }
  | { readonly kind: "review"; readonly github_repo: string; readonly number: number; readonly by_hand: boolean };

/** The Issues of the Repos whose key or URL is the reference, for example "#14", "DATA-123", or the URL of the Issue. */
export function findIssues(db: Database, reference: string, repos: ConfigRepos): IssueRow[] {
  return db
    .query<IssueRow, [string, string]>(
      `SELECT issue.id, repo.name AS repo, issue.key, issue.title, issue.body, issue.url, work.agent_id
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

/** The SQL of the condition that the row `agent` ended: an end record names it, from an end at done, by hand, or by telemetry, or from migration 26. */
export const ended = "EXISTS (SELECT 1 FROM agent_end WHERE agent_end.agent_id = agent.id)";

/** The SQL of the columns of an `AgentRow` of the row `agent`, joined to its `repo`. */
const agentColumns = `agent.id, repo.name AS repo, agent.harness, agent.session, agent.block, agent.folder, agent.tab_name,
  (SELECT coalesce(issue.key || ' ' || issue.title, work.request) FROM work LEFT JOIN issue ON issue.id = work.issue_id WHERE work.agent_id = agent.id ORDER BY work.id LIMIT 1) AS label`;

/**
 * The agents of Issues and requests that run: each agent with a row of `work` that has not ended, also when its work is in a final stage, so
 * that the last fact and the done fact reach it. An agent from before migration 4 has no tab.
 */
export function workAgents(db: Database): AgentRow[] {
  return db
    .query<AgentRow, []>(
      `SELECT ${agentColumns} FROM agent JOIN repo ON repo.id = agent.repo_id
      WHERE block IS NOT NULL AND EXISTS (SELECT 1 FROM work WHERE work.agent_id = agent.id) AND NOT ${ended} ORDER BY agent.id`,
    )
    .all();
}

/**
 * The agents that run, oldest first: each agent of Issues and requests that has not ended, the review agent of the PR that
 * the review queue shows, and each review by hand that runs. A review of the queue closes the tab of the review of the queue before it,
 * so only one review of the queue runs.
 */
export function readAgents(db: Database, config: Pick<Config, "review_queue" | "repos">): AgentRow[] {
  const { agent, byHand } = readReviewQueue(db, config.review_queue, config.repos);
  return [...workAgents(db), ...(agent === undefined ? [] : [agent]), ...byHand.map((review) => review.agent)].toSorted((a, b) => a.id - b.id);
}

/**
 * A signal that calls for action on the agent's work. `interrupted` is true when a delivery of the signal started and did not finish,
 * because telemetry stopped during it, so the harness can have the fact already.
 */
export type SignalRow = { id: number; origin: SignalOrigin; target: string; fact: string; action: string; url: string; interrupted: boolean };

/**
 * The signals with an action that telemetry saw after the start and whose delivery did not finish, oldest first.
 * A signal of an Issue or request belongs to the Issue, to one
 * of its PRs, or to a promotion PR that carries it. An agent that ended gets no signal. A merge instruction or a reminder to answer
 * a thread waits until the PR is in the stage that gave the signal, because the stage can change even on the same head.
 * A fact of an old head, a superseded base verdict, or a closed or moved Issue whose PR has since merged stays on the board only.
 */
export function undeliveredSignals(db: Database, agentId: number): SignalRow[] {
  return db
    .query<Omit<SignalRow, "interrupted"> & { interrupted: 0 | 1; required: "in-review" | "mergeable" | null; pr: number | null; work_id: number | null }, [number]>(
      `SELECT signal.id, signal.origin, signal.fact, signal.action, signal.url, delivery.signal_id IS NOT NULL AS interrupted,
        CASE WHEN signal.source_id GLOB '${unansweredSignal}*' THEN 'in-review'
          WHEN signal.source_id GLOB '${mergeableSignal}*' THEN 'mergeable' END AS required, fact_pr.id AS pr, fact_pr.work_id,
        coalesce(group_concat(issue.key, ', ' ORDER BY work.id), 'your request') AS target
      FROM signal JOIN agent ON agent.id = ?1
      LEFT JOIN delivery ON delivery.signal_id = signal.id AND delivery.agent_id = agent.id
      LEFT JOIN pull_request AS fact_pr ON fact_pr.id = signal.pull_request_id
      JOIN work ON work.agent_id = agent.id AND (work.issue_id = signal.issue_id OR work.id = fact_pr.work_id
        OR work.id IN (SELECT work_id FROM promotion_work WHERE pull_request_id = fact_pr.id))
      LEFT JOIN issue ON issue.id = work.issue_id
      WHERE signal.action IS NOT NULL AND signal.observed_at >= agent.started_at AND NOT ${ended}
        AND coalesce(delivery.finished, 0) = 0 AND ${currentBlockerAction}
        AND (signal.head_sha IS NULL OR signal.head_sha = fact_pr.head_sha)
        AND (signal.source_id NOT GLOB '${baseSignal}*' OR signal.source_id GLOB ('*:' || fact_pr.merge_verdict || ':' || fact_pr.head_sha))
        AND NOT ((signal.source_id GLOB 'issue:*:*:closed:*' OR signal.source_id GLOB 'issue:*:*:moved:*'
          OR signal.source_id GLOB 'issue:*:*:gone:*' OR signal.source_id GLOB 'issue:*:*:deleted')
          AND EXISTS (SELECT 1 FROM pull_request WHERE work_id = work.id AND state = 'merged'))
      GROUP BY signal.id
      ORDER BY signal.observed_at, signal.id`,
    )
    .all(agentId)
    .flatMap(({ required, pr, work_id, ...signal }) => {
      if (pr !== null && required !== null && currentMergeStage(db, pr, work_id)?.kind !== required) return [];
      return { ...signal, interrupted: signal.interrupted === 1 };
    });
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

/**
 * Moves the agent from the tab `from` to the new tab of a resume, and writes the `agent_resume` row of the resume at the time `at`, with who
 * started it, in one transaction. It changes nothing and gives false when the agent is in another tab already, or when it ended during the
 * resume, so that its cleanup does not miss the new tab.
 */
export function moveAgent(db: Database, id: number, from: string, to: { session: string; block: string }, startedBy: ResumeStarter, at: number): boolean {
  return db.transaction(() => {
    const moved =
      db
        .query<never, { id: number; from: string; session: string; block: string }>(`UPDATE agent SET session = $session, block = $block WHERE id = $id AND block = $from AND NOT ${ended}`)
        .run({ id, from, ...to }).changes === 1;
    if (moved) db.query<never, [number, number, ResumeStarter]>("INSERT INTO agent_resume (agent_id, at, started_by) VALUES (?, ?, ?)").run(id, at, startedBy);
    return moved;
  }).immediate();
}

/** Whether a process with the ID runs: the signal 0 sends nothing, and fails for no process and for a process of another user, which holds no claim. */
export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** What a claim of the Issues of a start gives: the claim of each Issue, or the first Issue that an agent has, that a start that runs claims, or that moves. */
export type IssueClaim = { kind: "claimed" } | { kind: "taken"; issue_id: number; agent_id: number } | { kind: "starting" | "moving"; issue_id: number };

/**
 * Claims each Issue of the start of an agent for the process `pid`, before its tab opens, as `claimReview` claims a PR. The claim is one
 * transaction that holds the write lock of the database, so two starts never both claim an Issue, also in two processes. It claims each
 * Issue or none: an Issue that an agent has, that the claim of a process that runs holds, as `alive` tells, or that has a pending write of
 * its team refuses the whole claim. The refusal of a move checks the claims under the same lock, so an Issue never moves while its agent
 * starts. The claim of a process that stopped during its start is stale, so the new claim replaces it.
 */
export function claimIssues(db: Database, issueIds: readonly number[], pid: number, alive: (pid: number) => boolean): IssueClaim {
  return db
    .transaction((): IssueClaim => {
      const work = db.query<{ agent_id: number }, [number]>("SELECT agent_id FROM work WHERE issue_id = ?");
      const held = db.query<{ pid: number }, [number]>("SELECT pid FROM issue_claim WHERE issue_id = ?");
      const move = db.query<{ id: number }, [number]>("SELECT id FROM write WHERE issue_id = ? AND field = 'team' AND outcome IS NULL");
      for (const issueId of issueIds) {
        const agent = work.get(issueId);
        if (agent !== null) return { kind: "taken", issue_id: issueId, agent_id: agent.agent_id };
        const claim = held.get(issueId);
        if (claim !== null && alive(claim.pid)) return { kind: "starting", issue_id: issueId };
        if (move.get(issueId) !== null) return { kind: "moving", issue_id: issueId };
      }
      const write = db.query<never, [number, number]>("INSERT INTO issue_claim (issue_id, pid) VALUES (?, ?) ON CONFLICT (issue_id) DO UPDATE SET pid = excluded.pid");
      for (const issueId of issueIds) write.run(issueId, pid);
      return { kind: "claimed" };
    })
    .immediate();
}

/** Removes the claims of the process `pid` on the Issues, when its start wrote the `agent` row or failed. */
export function releaseIssues(db: Database, issueIds: readonly number[], pid: number): void {
  db.query<never, [string, number]>("DELETE FROM issue_claim WHERE issue_id IN (SELECT value FROM json_each(?)) AND pid = ?").run(JSON.stringify(issueIds), pid);
}

/** What a claim of the takeover of a PR gives: the claim, a PR that Lander follows already, or a PR that the takeover of a process that runs claims. */
export type TakeoverClaim = { kind: "claimed" } | { kind: "followed" } | { kind: "starting" };

/**
 * Claims the takeover of the PR for the process `pid`, before its tab opens, as `claimIssues` claims an Issue. A PR that Lander follows
 * gets no claim. GitHub matches the names of repositories in any case, so a claim holds the name in lowercase.
 */
export function claimTakeover(db: Database, pr: PullRequestName, pid: number, alive: (pid: number) => boolean): TakeoverClaim {
  return db
    .transaction((): TakeoverClaim => {
      if (followedId(db, pr.github_repo, pr.number) !== undefined) return { kind: "followed" };
      const held = db.query<{ pid: number }, [string, number]>("SELECT pid FROM takeover_claim WHERE github_repo = lower(?) AND number = ?").get(pr.github_repo, pr.number);
      if (held !== null && alive(held.pid)) return { kind: "starting" };
      db.query<never, [string, number, number]>(
        "INSERT INTO takeover_claim (github_repo, number, pid) VALUES (lower(?), ?, ?) ON CONFLICT (github_repo, number) DO UPDATE SET pid = excluded.pid",
      ).run(pr.github_repo, pr.number, pid);
      return { kind: "claimed" };
    })
    .immediate();
}

/** Removes the claim of the process `pid` on the takeover of the PR, when its start wrote the `agent` row or failed. */
export function releaseTakeover(db: Database, pr: PullRequestName, pid: number): void {
  db.query<never, [string, number, number]>("DELETE FROM takeover_claim WHERE github_repo = lower(?) AND number = ? AND pid = ?").run(pr.github_repo, pr.number, pid);
}

/**
 * Writes the agent with its tab and the rows of its subject in one transaction, and gives the ID of the agent. A Repo with no row gets
 * one. The row of `work` of an Issue keeps the status that the Issue has now, which tells later whether the status changed since the start. A
 * `follow` of a row of `work` that throws writes no row. The agent has no session until `recordSession` writes it.
 */
export function recordAgent(db: Database, tab: NewTab, subject: Subject): number {
  return db.transaction(() => {
    db.query<never, [string]>("INSERT INTO repo (name) VALUES (?) ON CONFLICT (name) DO NOTHING").run(tab.repo);
    const { lastInsertRowid } = db
      .query<never, NewTab & { project_id: number | null }>(
        "INSERT INTO agent (repo_id, harness, block, folder, started_at, branch, tab_name, project_id) VALUES ((SELECT id FROM repo WHERE name = $repo), $harness, $block, $folder, $started_at, $branch, $tab_name, $project_id)",
      )
      .run({ ...tab, project_id: subject.kind === "work" ? subject.project_id : null });
    const id = Number(lastInsertRowid);
    switch (subject.kind) {
      case "work": {
        const insert = db.query<never, [number, number | null, string | null]>(
          "INSERT INTO work (agent_id, issue_id, request, start_status) VALUES (?1, ?2, ?3, (SELECT coalesce(status, 'null') FROM issue WHERE id = ?2))",
        );
        for (const work of subject.work) {
          const workId = Number(insert.run(id, work.issue_id, work.request).lastInsertRowid);
          if ("follow" in work) work.follow(db, workId, tab.started_at);
        }
        break;
      }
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

/** Writes the session that the harness gave to an agent with no session. */
export function recordSession(db: Database, id: number, session: string): void {
  db.query<never, [string, number]>("UPDATE agent SET session = ? WHERE id = ? AND session IS NULL").run(session, id);
}

/**
 * Removes each row that names one of the rows of the table with the rowids through a foreign key of the schema, at any depth, except the
 * rows of the tables `keep` that name them. So a removal of the rows after it never fails on a foreign key, and a second removal changes nothing.
 */
function removeDependents(db: Database, table: string, rowids: readonly number[], keep: readonly string[] = []): void {
  if (rowids.length === 0) return;
  const references = db
    .query<{ name: string; from: string; to: string }, [string]>(
      "SELECT schema.name, key.\"from\", key.\"to\" FROM sqlite_schema AS schema, pragma_foreign_key_list(schema.name) AS key WHERE schema.type = 'table' AND key.\"table\" = ?",
    )
    .all(table);
  for (const { name, from, to } of references.filter(({ name }) => !keep.includes(name))) {
    const dependents = db
      .query<{ dependent: number }, [string]>(`SELECT rowid AS dependent FROM ${name} WHERE ${from} IN (SELECT ${to} FROM ${table} WHERE rowid IN (SELECT value FROM json_each(?)))`)
      .all(JSON.stringify(rowids));
    removeWithDependents(db, name, dependents.map(({ dependent }) => dependent));
  }
}

/** Removes the rows of the table with the rowids, and first each row that names one of them, as `removeDependents` does. */
function removeWithDependents(db: Database, table: string, rowids: readonly number[]): void {
  if (rowids.length === 0) return;
  removeDependents(db, table, rowids);
  db.query<never, [string]>(`DELETE FROM ${table} WHERE rowid IN (SELECT value FROM json_each(?))`).run(JSON.stringify(rowids));
}

/**
 * Removes an agent whose harness gave no session, with each row that names it: the rows of its subject, and the rows that telemetry wrote
 * for its Issues and its request before the session came, for example a PR that closes the Issue and the facts of that PR. Then the target of the start
 * can start again, and a poll writes those rows again only for a new agent.
 */
export function forgetAgent(db: Database, id: number): void {
  db.transaction(() => removeWithDependents(db, "agent", [id])).immediate();
}

/**
 * The tables that an end that is not at done keeps with the row of the agent: its history, so `lander metrics` counts the agent, and its
 * follow-ups, which show after its end. The end handles work separately for each Issue.
 */
const kept = ["agent_end", "agent_state", "agent_resume", "follow_up", "work"];

/** Why an agent ended: its Issue closed or was deleted in its Tracker, or the user ended it by hand. */
export type EndReason = "closed" | "deleted" | "by_hand";

/**
 * An agent of Issues that can end: its tab, which is null for an agent from before migration 4, its worktree and its branch, and each of its
 * Issues with its row of `work` and the way that it left its Tracker, or null while it is open.
 */
export type EndingAgent = {
  id: number;
  block: string | null;
  folder: AbsolutePath | null;
  branch: string | null;
  issues: { id: number; work_id: number; key: string; gone: "closed" | "deleted" | null }[];
};

/** The agent of Issues with the ID, or undefined when no agent has the ID, the agent has a request, or the agent ended. */
export function readEndingAgent(db: Database, id: number): EndingAgent | undefined {
  const agent = db
    .query<Omit<EndingAgent, "issues"> & { requests: number }, [number]>(
      `SELECT id, block, folder, branch, (SELECT count(*) FROM work WHERE work.agent_id = agent.id AND work.issue_id IS NULL) AS requests FROM agent WHERE id = ? AND NOT ${ended}`,
    )
    .get(id);
  if (agent === null || agent.requests > 0) return undefined;
  const issues = db
    .query<{ id: number; work_id: number; key: string; state: "open" | "closed"; tracker: string; source_id: string }, [number]>(
      "SELECT issue.id, work.id AS work_id, issue.key, issue.state, issue.tracker, issue.source_id FROM work JOIN issue ON issue.id = work.issue_id WHERE work.agent_id = ? ORDER BY work.id",
    )
    .all(id)
    .map(({ id: issueId, work_id, key, state, tracker, source_id }) => ({
      id: issueId,
      work_id,
      key,
      gone: state === "open" ? null : hasSignal(db, deletedIssueSignal(tracker, source_id)) ? ("deleted" as const) : ("closed" as const),
    }));
  if (issues.length === 0) return undefined;
  const { block, folder, branch } = agent;
  return { id, block, folder, branch, issues };
}

/**
 * The agents of Issues of the Repos that have nothing left to do: each of their Issues closed or was deleted in its Tracker, and none of them has
 * a PR, so nothing of theirs climbs the rungs. An agent with a PR stays until its Issues are in a final stage.
 */
export function abandonedAgents(db: Database, repos: ConfigRepos): EndingAgent[] {
  return db
    .query<{ id: number }, [string]>(
      `SELECT agent.id FROM agent JOIN repo ON repo.id = agent.repo_id WHERE repo.name IN (SELECT value FROM json_each(?))
        AND NOT EXISTS (SELECT 1 FROM work LEFT JOIN issue ON issue.id = work.issue_id WHERE work.agent_id = agent.id AND issue.state IS NOT 'closed')
        AND NOT EXISTS (SELECT 1 FROM pull_request JOIN work ON work.id = pull_request.work_id WHERE work.agent_id = agent.id) AND NOT ${ended}
      ORDER BY agent.id`,
    )
    .all(repoNames(repos))
    .flatMap(({ id }) => readEndingAgent(db, id) ?? []);
}

/**
 * The result of an end: `ended`, `gone` when no agent of Issues has the ID, for example after a second end of it at the same time, or `moved`
 * when the agent has another tab than the tab that the end closed, because a resume opened a new tab in that time.
 */
export type EndResult = "ended" | "gone" | "moved";

/**
 * Ends the agent of Issues in one transaction, after the close of its tab `block`: it writes one `agent_end` row for each of its Issues with
 * the reason, by hand or the way that the Issue left its Tracker, and the time when the Issue was done for an Issue in a final stage, and it
 * keeps the work of an Issue whose newest merge still needs a read or has a push run that has not passed. Other Issues can start again. The row of the agent stays
 * with its history, and its end rows make it an agent that ended. Writes nothing unless the result is `ended`.
 */
export function endAgent(db: Database, id: number, block: string | null, byHand: boolean, now: number): EndResult {
  return db
    .transaction((): EndResult => {
      const agent = readEndingAgent(db, id);
      if (agent === undefined) return "gone";
      if (agent.block !== block) return "moved";
      const write = db.query<never, { $issue: number; $agent: number; $now: number; $reason: EndReason; $done: number | null }>(
        "INSERT INTO agent_end (agent_id, issue_id, ended_at, reason, done_at) VALUES ($agent, $issue, $now, $reason, $done)",
      );
      // Telemetry ends only an agent whose Issues each left their Tracker with no PR, and only its poll of the Issues, which runs before the end,
      // changes the state of an Issue, so only an end by hand finds an open Issue or an Issue that is done.
      const remove: number[] = [];
      for (const issue of agent.issues) {
        write.run({ $issue: issue.id, $agent: id, $now: now, $reason: byHand ? "by_hand" : (issue.gone ?? "by_hand"), $done: doneAt(db, issue.work_id) ?? null });
        const rows = readWorkRows(db, issue.work_id);
        const newest = newestPullRequest(rows.pullRequests);
        if (newest?.state === "merged" && (newest.push_runs_read === 0 || rows.mergeRuns.some((run) => run.pull_request_id === newest.id && run.state !== "passed"))) continue;
        remove.push(issue.work_id);
      }
      removeWithDependents(db, "work", remove);
      removeDependents(db, "agent", [id], kept);
      return "ended";
    })
    .immediate();
}

/**
 * The end of an agent whose rows stay: `done`, from `lander end` with the closing report, or `upgrade`, from migration 26 for an agent whose
 * work was in a final stage already. `cleaned_at` is the time when telemetry closed its tab, removed its worktree, and deleted its branch, or
 * null before.
 */
export type AgentEnd = { reason: "done" | "upgrade"; report: string | null; ended_at: number; cleaned_at: number | null };

/** The end of the agent with the ID, or undefined while it runs or when its end did not keep its rows. */
export function readAgentEnd(db: Database, agentId: number): AgentEnd | undefined {
  return db.query<AgentEnd, [number]>("SELECT reason, report, ended_at, cleaned_at FROM agent_end WHERE agent_id = ? AND issue_id IS NULL").get(agentId) ?? undefined;
}

/** The agent of the work of a PR that Lander follows, a change PR or a fix PR, or undefined when Lander follows no such PR. */
export function pullRequestAgent(db: Database, githubRepo: string, number: number): number | undefined {
  return (
    db
      .query<{ agent_id: number }, [string, number]>(
        "SELECT work.agent_id FROM pull_request JOIN work ON work.id = pull_request.work_id WHERE lower(pull_request.github_repo) = lower(?) AND pull_request.number = ?",
      )
      .get(githubRepo, number)?.agent_id ?? undefined
  );
}

/**
 * Ends the agent of Issues or requests at done, in one transaction: it writes the end record with the reason `done` and the closing report,
 * and it keeps each row of the agent, so its Issues, PRs, checks, QA results, and deliveries stay. Telemetry then delivers no signal to the
 * agent, and it closes the tab, removes the worktree, and deletes the branch when the turn of the agent ends. It throws the reason when no
 * agent of Issues or requests has the ID, when the agent ended already, and when an Issue or request of the agent is not in a final stage,
 * with the reason of each such stage.
 */
export function endAsDone(db: Database, agentId: number, report: string, now: number): void {
  db.transaction(() => {
    const work = db
      .query<{ id: number; name: string }, [number]>(
        "SELECT work.id, coalesce(issue.key, 'the request ' || work.request) AS name FROM work LEFT JOIN issue ON issue.id = work.issue_id WHERE work.agent_id = ? ORDER BY work.id",
      )
      .all(agentId);
    if (work.length === 0) throw new Error(`Agent ${agentId} works on no Issue and no request.`);
    if (db.query("SELECT 1 FROM agent_end WHERE agent_id = ?").get(agentId) !== null) throw new Error(`Agent ${agentId} ended already.`);
    const open = work.flatMap(({ id, name }) => {
      const result = stage(readWorkRows(db, id));
      return isFinal(result) ? [] : [`${name} is not done yet: ${result.reason}`];
    });
    if (open.length > 0) throw new Error(`Agent ${agentId} cannot end, because its work is not done. ${open.join(". ")}. End after the done fact of each Issue or request.`);
    db.query<never, [number, number, string]>("INSERT INTO agent_end (agent_id, ended_at, reason, report) VALUES (?, ?, 'done', ?)").run(agentId, now, report);
  }).immediate();
}

/** The agents that ended at done or at the upgrade, whose tab, worktree, and branch telemetry has not cleaned up yet, oldest first. An agent with no tab has nothing to clean up. */
export function endingAgents(db: Database): AgentRow[] {
  return db
    .query<AgentRow, []>(
      `SELECT ${agentColumns} FROM agent JOIN repo ON repo.id = agent.repo_id JOIN agent_end ON agent_end.agent_id = agent.id
      WHERE agent.block IS NOT NULL AND agent_end.issue_id IS NULL AND agent_end.cleaned_at IS NULL ORDER BY agent.id`,
    )
    .all();
}

/**
 * The other agent that runs in the same worktree, if one does. Two Issues with the same key in two GitHub repositories of one Repo get the
 * same worktree, so the cleanup of one must not remove the worktree of the other.
 */
export function sharerOf(db: Database, id: number, folder: string): number | undefined {
  return db.query<{ id: number }, [number, string]>(`SELECT id FROM agent WHERE id != ? AND folder = ? AND NOT ${ended} ORDER BY id LIMIT 1`).get(id, folder)?.id;
}

/** Writes the time when telemetry finished the cleanup of the agent that ended, so the cleanup does not run again. */
export function recordCleanup(db: Database, agentId: number, now: number): void {
  db.query<never, [number, number]>("UPDATE agent_end SET cleaned_at = ? WHERE agent_id = ? AND issue_id IS NULL AND cleaned_at IS NULL").run(now, agentId);
}
