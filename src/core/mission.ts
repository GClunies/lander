import type { Database } from "bun:sqlite";
import type { AbsolutePath, HarnessName } from "./config/user-file.ts";
import { readPayloadRows } from "./rows.ts";
import { isFinal, stage } from "./stage.ts";

/** How a mission started: `manual` with a key of the board or with `lander mission start`, or `auto` for an Issue with the label of `auto_start_label`. */
export type Start = "manual" | "auto";

/** An Issue that a mission can execute, with the name of its Repo, and the mission that has it, if one has it. */
export type IssueRow = { id: number; repo: string; key: string; title: string; body: string; url: string; mission_id: number | null };

/** A mission that runs: it has a tab, and a payload that is not in a final stage. The session, the block, and the folder are the `Mission` of the harness contract. */
export type MissionRow = { id: number; harness: HarnessName; session: string; block: string; folder: AbsolutePath };

/** A new mission and its one payload: an Issue, or a request with no Issue. The session, the block, and the folder are the `Mission` of the harness contract. */
type NewMission = { repo: string; harness: HarnessName; start: Start; session: string; block: string; folder: AbsolutePath; started_at: number } & (
  | { issue_id: number; request: null }
  | { issue_id: null; request: string }
);

/** The Issues whose key or URL is the reference, for example "#14", "DATA-123", or the URL of the Issue. */
export function findIssues(db: Database, reference: string): IssueRow[] {
  return db
    .query<IssueRow, [string]>(
      "SELECT issue.id, repo.name AS repo, issue.key, issue.title, issue.body, issue.url, payload.mission_id FROM issue JOIN repo ON repo.id = issue.repo_id LEFT JOIN payload ON payload.issue_id = issue.id WHERE issue.key = ?1 OR issue.url = ?1 ORDER BY issue.id",
    )
    .all(reference);
}

/** The missions that run, oldest first. A mission from before migration 4 has no tab, so it is not in the list. */
export function readMissions(db: Database): MissionRow[] {
  const payloads = db.query<{ id: number }, [number]>("SELECT id FROM payload WHERE mission_id = ?");
  return db
    .query<MissionRow, []>("SELECT id, harness, session, block, folder FROM mission WHERE session IS NOT NULL ORDER BY id")
    .all()
    .filter((mission) => payloads.all(mission.id).some(({ id }) => !isFinal(stage(readPayloadRows(db, id)))));
}

/** Writes the mission and its payload in one transaction, and gives the ID of the mission. A Repo with no row gets one. */
export function recordMission(db: Database, { repo, issue_id, request, ...mission }: NewMission): number {
  return db.transaction(() => {
    db.query<never, [string]>("INSERT INTO repo (name) VALUES (?) ON CONFLICT (name) DO NOTHING").run(repo);
    const { lastInsertRowid } = db
      .query<never, Omit<NewMission, "issue_id" | "request">>(
        "INSERT INTO mission (repo_id, harness, start, session, block, folder, started_at) VALUES ((SELECT id FROM repo WHERE name = $repo), $harness, $start, $session, $block, $folder, $started_at)",
      )
      .run({ repo, ...mission });
    const id = Number(lastInsertRowid);
    db.query<never, [number, number | null, string | null]>("INSERT INTO payload (mission_id, issue_id, request) VALUES (?, ?, ?)").run(id, issue_id, request);
    return id;
  })();
}
