import type { Database } from "bun:sqlite";
import type { Config } from "./config/load.ts";
import type { AbsolutePath, HarnessName, TrackerName } from "./config/user-file.ts";
import { readReviewQueue } from "./review-queue.ts";
import { readIssueRows, readPayloadRows } from "./rows.ts";
import { isBlocked, isFinal, stage } from "./stage.ts";

/** How a mission started: `manual` with a key of the board or with `lander mission start`, or `auto` for an Issue with the label of `auto_start_label`. */
export type Start = "manual" | "auto";

/** An Issue that a mission can execute or plan, with the name of its Repo, its Tracker, and the mission that has it, if one has it. */
export type IssueRow = { id: number; repo: string; tracker: TrackerName; key: string; title: string; body: string; url: string; mission_id: number | null };

/**
 * A mission that runs: it has a payload that is not in a final stage, it is a plan mission that runs, it is the review mission of the
 * PR that the review queue shows, or it is a review by hand that runs. The repo is the name of its Repo. The block and the folder are the
 * `Tab` of the harness contract, and the session is null until the harness gives it. The label is the key and the title of the Issue
 * of its payload, the request of a payload with no Issue, what a plan mission plans, or the PR of a review.
 */
export type MissionRow = { id: number; repo: string; harness: HarnessName; start: Start; session: string | null; block: string; folder: AbsolutePath; label: string };

/** A plan mission that runs, and what it plans: one Issue, or the Issues of one Project in the Repo of the mission. */
export type PlanRow = { mission_id: number; repo_id: number } & ({ issue_id: number; project_id: null } | { issue_id: null; project_id: number });

/** A new mission in its Repo. The block and the folder are the `Tab` of the harness contract, and the branch is the branch that Lander made for the worktree, if it made one. */
export type NewTab = { repo: string; harness: HarnessName; start: Start; block: string; folder: AbsolutePath; started_at: number; branch: string | null };

/**
 * A payload of a new mission: an Issue, a request with no Issue, or a request with no Issue whose rows `follow` writes in the
 * transaction of the payload, with the ID of the payload and the start time of the mission, for example the open PR that the mission
 * takes over.
 */
export type NewPayload =
  | { issue_id: number; request: null }
  | { issue_id: null; request: string }
  | { issue_id: null; request: string; follow: (db: Database, payloadId: number, startedAt: number) => void };

/**
 * What a new mission works on: its payloads, the Issue or the Project in its Repo that it plans, or the PR of another person that it
 * reviews. A plan mission and a review mission have no payload, because they open no PR of their own.
 */
export type Subject =
  | { readonly kind: "payloads"; readonly payloads: readonly NewPayload[] }
  | { readonly kind: "plan"; readonly issue_id: number; readonly project_id: null }
  | { readonly kind: "plan"; readonly issue_id: null; readonly project_id: number }
  | { readonly kind: "review"; readonly github_repo: string; readonly number: number; readonly by_hand: boolean };

/** The Issues whose key or URL is the reference, for example "#14", "DATA-123", or the URL of the Issue. */
export function findIssues(db: Database, reference: string): IssueRow[] {
  return db
    .query<IssueRow, [string]>(
      "SELECT issue.id, repo.name AS repo, issue.tracker, issue.key, issue.title, issue.body, issue.url, payload.mission_id FROM issue JOIN repo ON repo.id = issue.repo_id LEFT JOIN payload ON payload.issue_id = issue.id WHERE issue.key = ?1 OR issue.url = ?1 ORDER BY issue.id",
    )
    .all(reference);
}

/** The one Issue whose key or URL is the reference. No Issue, or two Issues with the key, throw the reason. */
export function findIssue(db: Database, reference: string): IssueRow {
  const [issue, ...others] = findIssues(db, reference);
  if (issue === undefined) throw new Error(`No Issue has the key or the URL ${reference}.`);
  if (others.length > 0) throw new Error(`${others.length + 1} Issues have the key ${reference}. Give the URL of one: ${[issue, ...others].map((i) => i.url).join(", ")}.`);
  return issue;
}

/**
 * The plan missions that run, oldest first. A plan mission runs until a later mission executes the Issue that it plans, or an Issue of
 * the Project that it plans in its Repo. A later mission has a higher ID.
 */
export function readPlans(db: Database): PlanRow[] {
  return db
    .query<PlanRow, []>(
      `SELECT plan.mission_id, mission.repo_id, plan.issue_id, plan.project_id FROM plan JOIN mission ON mission.id = plan.mission_id
      WHERE NOT EXISTS (
        SELECT 1 FROM payload JOIN issue ON issue.id = payload.issue_id
        WHERE payload.mission_id > plan.mission_id AND (issue.id = plan.issue_id OR (issue.project_id = plan.project_id AND issue.repo_id = mission.repo_id)))
      ORDER BY plan.mission_id`,
    )
    .all();
}

/** The missions with a payload that is not in a final stage, and the plan missions that run. A mission from before migration 4 has no tab. */
function missionsWithWork(db: Database): MissionRow[] {
  const payloads = db.query<{ id: number }, [number]>("SELECT id FROM payload WHERE mission_id = ?");
  const plans = new Set(readPlans(db).map((plan) => plan.mission_id));
  return db
    .query<MissionRow, []>(
      `SELECT mission.id, repo.name AS repo, harness, start, session, block, folder, coalesce(
          (SELECT coalesce(issue.key || ' ' || issue.title, payload.request) FROM payload LEFT JOIN issue ON issue.id = payload.issue_id WHERE payload.mission_id = mission.id ORDER BY payload.id LIMIT 1),
          (SELECT 'Plan of ' || coalesce(issue.key || ' ' || issue.title, 'the Project ' || project.title) FROM plan LEFT JOIN issue ON issue.id = plan.issue_id LEFT JOIN project ON project.id = plan.project_id WHERE plan.mission_id = mission.id)
        ) AS label
      FROM mission JOIN repo ON repo.id = mission.repo_id WHERE block IS NOT NULL ORDER BY mission.id`,
    )
    .all()
    .filter((mission) => plans.has(mission.id) || payloads.all(mission.id).some(({ id }) => !isFinal(stage(readPayloadRows(db, id)))));
}

/**
 * The missions that run, oldest first: each mission with a payload that is not in a final stage, each plan mission that runs, the
 * review mission of the PR that the review queue shows, and each review by hand that runs. A review of the queue closes the tab of the
 * review of the queue before it, so only one review of the queue runs.
 */
export function readMissions(db: Database, config: Pick<Config, "review_queue" | "repos">): MissionRow[] {
  const { mission, byHand } = readReviewQueue(db, config.review_queue, config.repos);
  return [...missionsWithWork(db), ...(mission === undefined ? [] : [mission]), ...byHand.map((review) => review.mission)].toSorted((a, b) => a.id - b.id);
}

/**
 * The queue of auto missions: the open Issues with the label that no mission has and no Issue blocks, oldest first, and the count of the
 * auto missions that run. A lost auto mission runs until its payload is in a final stage, so it counts.
 */
export function autoQueue(db: Database, label: string): { ready: { id: number; url: string }[]; running: number } {
  const ready = db
    .query<{ id: number; url: string }, [string]>(
      "SELECT id, url FROM issue WHERE state = 'open' AND EXISTS (SELECT 1 FROM json_each(issue.labels) WHERE json_each.value = ?) AND NOT EXISTS (SELECT 1 FROM payload WHERE payload.issue_id = issue.id) ORDER BY id",
    )
    .all(label)
    .filter(({ id }) => !isBlocked(readIssueRows(db, id)));
  return { ready, running: missionsWithWork(db).filter((mission) => mission.start === "auto").length };
}

/**
 * A signal for a mission: its ID, the fact, and its link. `interrupted` is true when a delivery of the signal started and did not finish,
 * because telemetry stopped during it, so the harness can have the fact already.
 */
export type SignalRow = { id: number; fact: string; url: string; interrupted: boolean };

/**
 * The signals of the payloads of the mission that telemetry saw after the start and whose delivery did not finish, oldest first: each
 * signal with no `delivery` row, and each signal whose `delivery` row is not finished. A signal of a payload belongs to its Issue, to one
 * of its PRs, or to a promotion PR that carries it.
 */
export function undeliveredSignals(db: Database, missionId: number): SignalRow[] {
  return db
    .query<Omit<SignalRow, "interrupted"> & { interrupted: 0 | 1 }, [number]>(
      `SELECT signal.id, signal.fact, signal.url, delivery.signal_id IS NOT NULL AS interrupted FROM signal JOIN mission ON mission.id = ?1
      LEFT JOIN delivery ON delivery.signal_id = signal.id AND delivery.mission_id = ?1
      WHERE signal.observed_at >= mission.started_at
        AND (signal.issue_id IN (SELECT issue_id FROM payload WHERE mission_id = ?1)
          OR signal.pull_request_id IN (SELECT pull_request.id FROM pull_request JOIN payload ON payload.id = pull_request.payload_id WHERE payload.mission_id = ?1)
          OR signal.pull_request_id IN (SELECT promotion_payload.pull_request_id FROM promotion_payload JOIN payload ON payload.id = promotion_payload.payload_id WHERE payload.mission_id = ?1))
        AND coalesce(delivery.finished, 0) = 0
      ORDER BY signal.observed_at, signal.id`,
    )
    .all(missionId)
    .map((signal) => ({ ...signal, interrupted: signal.interrupted === 1 }));
}

/**
 * Gives the signals to the mission with `send`, and records the state of each delivery in its `delivery` row: `finished = 0` before the
 * send starts, and `finished = 1` when `send` returns, because then the harness has the fact. So a stop of telemetry during the send
 * leaves the row of each signal with `finished = 0`, and the next delivery gives the signal again as a fact that can be a repeat. A send
 * that fails removes the rows that it wrote and throws the error, because the harness does not have the fact.
 */
export async function deliverSignals(db: Database, missionId: number, signals: readonly SignalRow[], send: () => Promise<void>): Promise<void> {
  const write = (sql: string, rows: readonly SignalRow[]) => {
    const statement = db.query<never, [number, number]>(sql);
    db.transaction(() => {
      for (const { id } of rows) statement.run(id, missionId);
    }).immediate();
  };
  const unsent = signals.filter(({ interrupted }) => !interrupted);
  write("INSERT INTO delivery (signal_id, mission_id, finished) VALUES (?, ?, 0)", unsent);
  try {
    await send();
  } catch (error) {
    write("DELETE FROM delivery WHERE signal_id = ? AND mission_id = ?", unsent);
    throw error;
  }
  write("UPDATE delivery SET finished = 1 WHERE signal_id = ? AND mission_id = ?", signals);
}

/** Moves the mission from the tab `from` to the new tab of a resume. It changes nothing and gives false when the mission is in another tab already. */
export function moveMission(db: Database, id: number, from: string, to: { session: string; block: string }): boolean {
  return (
    db
      .query<never, { id: number; from: string; session: string; block: string }>("UPDATE mission SET session = $session, block = $block WHERE id = $id AND block = $from")
      .run({ id, from, ...to }).changes === 1
  );
}

/**
 * Writes the mission with its tab and the rows of its subject in one transaction, and gives the ID of the mission. A Repo with no row gets
 * one. A `follow` of a payload that throws writes no row. The mission has no session until `recordSession` writes it.
 */
export function recordMission(db: Database, tab: NewTab, subject: Subject): number {
  return db.transaction(() => {
    db.query<never, [string]>("INSERT INTO repo (name) VALUES (?) ON CONFLICT (name) DO NOTHING").run(tab.repo);
    const { lastInsertRowid } = db
      .query<never, NewTab>(
        "INSERT INTO mission (repo_id, harness, start, block, folder, started_at, branch) VALUES ((SELECT id FROM repo WHERE name = $repo), $harness, $start, $block, $folder, $started_at, $branch)",
      )
      .run(tab);
    const id = Number(lastInsertRowid);
    switch (subject.kind) {
      case "payloads": {
        const insert = db.query<never, [number, number | null, string | null]>("INSERT INTO payload (mission_id, issue_id, request) VALUES (?, ?, ?)");
        for (const payload of subject.payloads) {
          const payloadId = Number(insert.run(id, payload.issue_id, payload.request).lastInsertRowid);
          if ("follow" in payload) payload.follow(db, payloadId, tab.started_at);
        }
        break;
      }
      case "plan":
        db.query<never, [number, number | null, number | null]>("INSERT INTO plan (mission_id, issue_id, project_id) VALUES (?, ?, ?)").run(id, subject.issue_id, subject.project_id);
        break;
      case "review":
        db.query<never, [number, string, number, number]>("INSERT INTO review_mission (mission_id, github_repo, number, by_hand) VALUES (?, ?, ?, ?)").run(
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
 * The auto missions with a tab and no session. Only telemetry starts an auto mission and writes its session, and one telemetry process
 * runs, so when telemetry starts, each such mission is a start that the stop of the process before it interrupted.
 */
export function interruptedStarts(db: Database): { id: number; block: string }[] {
  return db.query<{ id: number; block: string }, []>("SELECT id, block FROM mission WHERE start = 'auto' AND block IS NOT NULL AND session IS NULL ORDER BY id").all();
}

/** Writes the session that the harness gave to a mission with no session. */
export function recordSession(db: Database, id: number, session: string): void {
  db.query<never, [string, number]>("UPDATE mission SET session = ? WHERE id = ? AND session IS NULL").run(session, id);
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
 * Removes a mission whose harness gave no session, with each row that names it: the rows of its subject, and the rows that telemetry wrote
 * for its payloads before the session came, for example a PR that closes the Issue and the facts of that PR. Then the target of the start
 * can start again, and a poll writes those rows again only for a new payload.
 */
export function forgetMission(db: Database, id: number): void {
  db.transaction(() => removeWithDependents(db, "mission", [id])).immediate();
}
