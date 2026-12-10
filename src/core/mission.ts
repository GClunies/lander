import type { Database } from "bun:sqlite";
import type { AbsolutePath, HarnessName, TrackerName } from "./config/user-file.ts";
import { readIssueRows, readPayloadRows } from "./rows.ts";
import { isBlocked, isFinal, stage } from "./stage.ts";

/** How a mission started: `manual` with a key of the board or with `lander mission start`, or `auto` for an Issue with the label of `auto_start_label`. */
export type Start = "manual" | "auto";

/** An Issue that a mission can execute or plan, with the name of its Repo, its Tracker, and the mission that has it, if one has it. */
export type IssueRow = { id: number; repo: string; tracker: TrackerName; key: string; title: string; body: string; url: string; mission_id: number | null };

/**
 * A mission that runs: it has a tab, and a payload that is not in a final stage, or it is a plan mission that runs. The session, the
 * block, and the folder are the `Mission` of the harness contract. The label is the key and the title of the Issue of its payload, the
 * request of a payload with no Issue, or what a plan mission plans.
 */
export type MissionRow = { id: number; harness: HarnessName; start: Start; session: string; block: string; folder: AbsolutePath; label: string };

/** A plan mission that runs, and what it plans: one Issue, or the Issues of one Project in the Repo of the mission. */
export type PlanRow = { mission_id: number; repo_id: number } & ({ issue_id: number; project_id: null } | { issue_id: null; project_id: number });

/** A new mission in its Repo. The session, the block, and the folder are the `Mission` of the harness contract. */
type NewTab = { repo: string; harness: HarnessName; start: Start; session: string; block: string; folder: AbsolutePath; started_at: number };

/** A payload of a new mission: an Issue, or a request with no Issue. */
export type NewPayload = { issue_id: number; request: null } | { issue_id: null; request: string };

/** A new mission and its payloads. */
type NewMission = NewTab & { payloads: readonly NewPayload[] };

/** A new plan mission and what it plans: one Issue, or one Project in the Repo of the mission. */
type NewPlanMission = NewTab & ({ issue_id: number; project_id: null } | { issue_id: null; project_id: number });

/** The Issues whose key or URL is the reference, for example "#14", "DATA-123", or the URL of the Issue. */
export function findIssues(db: Database, reference: string): IssueRow[] {
  return db
    .query<IssueRow, [string]>(
      "SELECT issue.id, repo.name AS repo, issue.tracker, issue.key, issue.title, issue.body, issue.url, payload.mission_id FROM issue JOIN repo ON repo.id = issue.repo_id LEFT JOIN payload ON payload.issue_id = issue.id WHERE issue.key = ?1 OR issue.url = ?1 ORDER BY issue.id",
    )
    .all(reference);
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

/** The missions that run, oldest first. A mission from before migration 4 has no tab, so it is not in the list. */
export function readMissions(db: Database): MissionRow[] {
  const payloads = db.query<{ id: number }, [number]>("SELECT id FROM payload WHERE mission_id = ?");
  const plans = new Set(readPlans(db).map((plan) => plan.mission_id));
  return db
    .query<MissionRow, []>(
      `SELECT id, harness, start, session, block, folder, coalesce(
          (SELECT coalesce(issue.key || ' ' || issue.title, payload.request) FROM payload LEFT JOIN issue ON issue.id = payload.issue_id WHERE payload.mission_id = mission.id ORDER BY payload.id LIMIT 1),
          (SELECT 'Plan of ' || coalesce(issue.key || ' ' || issue.title, 'the Project ' || project.title) FROM plan LEFT JOIN issue ON issue.id = plan.issue_id LEFT JOIN project ON project.id = plan.project_id WHERE plan.mission_id = mission.id)
        ) AS label
      FROM mission WHERE session IS NOT NULL ORDER BY id`,
    )
    .all()
    .filter((mission) => plans.has(mission.id) || payloads.all(mission.id).some(({ id }) => !isFinal(stage(readPayloadRows(db, id)))));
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
  return { ready, running: readMissions(db).filter((mission) => mission.start === "auto").length };
}

/** A signal for a mission: the fact and its link. */
export type SignalRow = { id: number; fact: string; url: string };

/**
 * The signals of the payloads of the mission that telemetry saw after the start and that the mission did not get, oldest first.
 * A signal of a payload belongs to its Issue, to one of its PRs, or to a promotion PR that carries it.
 */
export function undeliveredSignals(db: Database, missionId: number): SignalRow[] {
  return db
    .query<SignalRow, [number]>(
      `SELECT signal.id, signal.fact, signal.url FROM signal JOIN mission ON mission.id = ?1
      WHERE signal.observed_at >= mission.started_at
        AND (signal.issue_id IN (SELECT issue_id FROM payload WHERE mission_id = ?1)
          OR signal.pull_request_id IN (SELECT pull_request.id FROM pull_request JOIN payload ON payload.id = pull_request.payload_id WHERE payload.mission_id = ?1)
          OR signal.pull_request_id IN (SELECT promotion_payload.pull_request_id FROM promotion_payload JOIN payload ON payload.id = promotion_payload.payload_id WHERE payload.mission_id = ?1))
        AND NOT EXISTS (SELECT 1 FROM delivery WHERE delivery.signal_id = signal.id AND delivery.mission_id = ?1)
      ORDER BY signal.observed_at, signal.id`,
    )
    .all(missionId);
}

/** Writes one `delivery` row for each signal. A signal that the mission got already makes the write fail, so no signal goes to a mission two times. */
export function recordDeliveries(db: Database, missionId: number, signals: readonly SignalRow[]): void {
  const insert = db.query<never, [number, number]>("INSERT INTO delivery (signal_id, mission_id) VALUES (?, ?)");
  db.transaction(() => {
    for (const { id } of signals) insert.run(id, missionId);
  })();
}

/** Removes the `delivery` rows of signals whose delivery failed, so that a later delivery gives them again. */
export function forgetDeliveries(db: Database, missionId: number, signals: readonly SignalRow[]): void {
  const remove = db.query<never, [number, number]>("DELETE FROM delivery WHERE signal_id = ? AND mission_id = ?");
  db.transaction(() => {
    for (const { id } of signals) remove.run(id, missionId);
  })();
}

/** Moves the mission from the tab `from` to the new tab of a resume. It changes nothing and gives false when the mission is in another tab already. */
export function moveMission(db: Database, id: number, from: string, to: { session: string; block: string }): boolean {
  return (
    db
      .query<never, { id: number; from: string; session: string; block: string }>("UPDATE mission SET session = $session, block = $block WHERE id = $id AND block = $from")
      .run({ id, from, ...to }).changes === 1
  );
}

/** Writes the mission row, and gives its ID. A Repo with no row gets one. */
function insertMission(db: Database, mission: NewTab): number {
  db.query<never, [string]>("INSERT INTO repo (name) VALUES (?) ON CONFLICT (name) DO NOTHING").run(mission.repo);
  const { lastInsertRowid } = db
    .query<never, NewTab>(
      "INSERT INTO mission (repo_id, harness, start, session, block, folder, started_at) VALUES ((SELECT id FROM repo WHERE name = $repo), $harness, $start, $session, $block, $folder, $started_at)",
    )
    .run(mission);
  return Number(lastInsertRowid);
}

/** Writes the mission and its payloads in one transaction, and gives the ID of the mission. */
export function recordMission(db: Database, { payloads, ...mission }: NewMission): number {
  return db.transaction(() => {
    const id = insertMission(db, mission);
    const insert = db.query<never, [number, number | null, string | null]>("INSERT INTO payload (mission_id, issue_id, request) VALUES (?, ?, ?)");
    for (const { issue_id, request } of payloads) insert.run(id, issue_id, request);
    return id;
  })();
}

/** Writes the plan mission and its `plan` row in one transaction, and gives the ID of the mission. A plan mission has no payload. */
export function recordPlanMission(db: Database, { issue_id, project_id, ...mission }: NewPlanMission): number {
  return db.transaction(() => {
    const id = insertMission(db, mission);
    db.query<never, [number, number | null, number | null]>("INSERT INTO plan (mission_id, issue_id, project_id) VALUES (?, ?, ?)").run(id, issue_id, project_id);
    return id;
  })();
}
