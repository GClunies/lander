import type { Database } from "bun:sqlite";
import type { Kind, Part } from "./config/kind.ts";
import { kinds } from "./config/kinds.ts";
import type { Config } from "./config/load.ts";
import { readPayloadRows, type RungName } from "./rows.ts";
import { type Climb, isFinal, stage } from "./stage.ts";

type Repo = Config["repos"][number];
/** The settings of one rung in the `.lander.toml` of its Repo. */
export type RungSettings = Repo["rungs"][number];

/** The PR of a merge commit that climbs, the Repo of its payload, and the settings of the rung that the commit climbs to. */
export type ClimbSettings = { pullRequest: { github_repo: string; number: number; url: string }; repo: Repo; rung: RungSettings };

/** A payload whose merge commit waits for its next rung, with the settings of that rung. */
export type Climbing = ClimbSettings & { payload_id: number; next: Climb };

/** The kind of the part with the name. The loader parsed each strategy with the kind of its name, so the kind exists. */
export function kindOf<P extends Part>(part: P, name: string): Extract<Kind, { part: P }> {
  const kind = kinds.find((k): k is Extract<Kind, { part: P }> => k.part === part && k.name === name);
  if (kind === undefined) throw new Error(`Lander has no ${part} kind with the name ${name}.`);
  return kind;
}

/** Writes a `repo` row for each Repo, and one `rung` row for each rung of its `.lander.toml`. A Repo with `rungs = []` has no rung row. */
export function recordRungs(db: Database, repos: readonly Pick<Repo, "name" | "rungs">[]): void {
  const repo = db.query<never, [string]>("INSERT INTO repo (name) VALUES (?) ON CONFLICT (name) DO NOTHING");
  const rung = db.query<never, [string, RungName]>("INSERT INTO rung (repo_id, name) VALUES ((SELECT id FROM repo WHERE name = ?), ?) ON CONFLICT (repo_id, name) DO NOTHING");
  db.transaction(() => {
    for (const { name, rungs } of repos) {
      repo.run(name);
      for (const settings of rungs) rung.run(name, settings.name);
    }
  }).immediate();
}

/** The settings of the rung that the merge commit climbs to, from the config. A Repo or a rung that the config no longer has gives undefined. */
export function settingsOf(db: Database, config: Config, next: Climb): ClimbSettings | undefined {
  const row = db
    .query<{ repo: string; github_repo: string; number: number }, [number, number]>(
      "SELECT repo.name AS repo, pull_request.github_repo, pull_request.number FROM rung JOIN repo ON repo.id = rung.repo_id, pull_request WHERE rung.id = ? AND pull_request.id = ?",
    )
    .get(next.rung.id, next.pull_request_id);
  const repo = config.repos.find(({ name }) => name === row?.repo);
  const rung = repo?.rungs.find(({ name }) => name === next.rung.name);
  if (row === null || repo === undefined || rung === undefined) return undefined;
  const { github_repo, number } = row;
  return { pullRequest: { github_repo, number, url: `https://github.com/${github_repo}/pull/${number}` }, repo, rung };
}

/** A merged change PR or fix PR of a payload. */
export type MergedPullRequest = { id: number; payload_id: number; github_repo: string; number: number; merge_sha: string };

/** The ID of the row of the rung of the Repo. `recordRungs` wrote it. */
export function rungId(db: Database, repo: string, rung: RungName): number | undefined {
  return db.query<{ id: number }, [string, RungName]>("SELECT rung.id FROM rung JOIN repo ON repo.id = rung.repo_id WHERE repo.name = ? AND rung.name = ?").get(repo, rung)?.id;
}

/** The merged change PRs and fix PRs of the payloads of the Repo that are not in a final stage, oldest first. */
export function readMergedPullRequests(db: Database, repo: string): MergedPullRequest[] {
  return db
    .query<MergedPullRequest, [string]>(
      `SELECT pull_request.id, pull_request.payload_id, pull_request.github_repo, pull_request.number, pull_request.merge_sha FROM pull_request
        JOIN payload ON payload.id = pull_request.payload_id JOIN mission ON mission.id = payload.mission_id JOIN repo ON repo.id = mission.repo_id
      WHERE repo.name = ? AND pull_request.state = 'merged' ORDER BY pull_request.id`,
    )
    .all(repo)
    .filter(({ payload_id }) => !isFinal(stage(readPayloadRows(db, payload_id))));
}

/** Each payload whose merge commit waits for a rung of a Repo of the config, with the settings of that rung, oldest payload first. */
export function readClimbs(db: Database, config: Config): Climbing[] {
  return db
    .query<{ id: number }, []>("SELECT id FROM payload ORDER BY id")
    .all()
    .flatMap(({ id }) => {
      const result = stage(readPayloadRows(db, id));
      if (result.kind !== "merged" && result.kind !== "qa-passed") return [];
      const settings = settingsOf(db, config, result.next);
      return settings === undefined ? [] : [{ ...settings, payload_id: id, next: result.next }];
    });
}
