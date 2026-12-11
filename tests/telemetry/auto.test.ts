import type { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { join } from "node:path";
import { checkConfig } from "../../src/core/config/load.ts";
import { readWork } from "../../src/core/work.ts";
import { superviseMissions } from "../../src/telemetry/supervise.ts";
import { scene, startMission } from "./scene.ts";

async function until(done: () => boolean): Promise<void> {
  for (const deadline = Date.now() + 5_000; !done(); await Bun.sleep(5)) {
    if (Date.now() > deadline) throw new Error("The condition did not hold in 5 seconds.");
  }
}

/** Three Issues with the label `lander`, and a fourth with the label that #14 blocks. */
function label(db: Database): void {
  db.exec(`
    INSERT INTO issue (id, repo_id, tracker, source_id, key, title, body, url, state, labels) VALUES
      (21, 1, 'github', 'i21', '#21', 'First', '', 'https://github.com/acme/data/issues/21', 'open', '["lander"]'),
      (22, 1, 'github', 'i22', '#22', 'Second', '', 'https://github.com/acme/data/issues/22', 'open', '["lander", "data"]'),
      (23, 1, 'github', 'i23', '#23', 'Third', '', 'https://github.com/acme/data/issues/23', 'open', '["lander"]'),
      (24, 1, 'github', 'i24', '#24', 'Blocked', '', 'https://github.com/acme/data/issues/24', 'open', '["lander"]');
    INSERT INTO blocked_by (issue_id, blocker_id) VALUES (24, 1);
  `);
}

/** The Issue and the start of each mission, by the key of the Issue. */
function missions(db: Database) {
  return db
    .query<{ key: string; start: string }, []>("SELECT issue.key, mission.start FROM mission JOIN payload ON payload.mission_id = mission.id JOIN issue ON issue.id = payload.issue_id")
    .all()
    .toSorted((a, b) => a.key.localeCompare(b.key));
}

test("three labeled Issues with max_auto_missions = 2 start two auto missions, a manual start runs as a third mission, and the third labeled Issue starts after an auto mission ends", async () => {
  const { db, control } = await scene('[mission]\nauto_start_label = "lander"\nmax_auto_missions = 2\n');
  label(db);
  const warnings: string[] = [];
  const telemetry = superviseMissions(control, (message) => warnings.push(message), undefined);
  const stageOf = (key: string) => readWork(db, control.config).issues.find((issue) => issue.key === key)?.stage;

  telemetry.reconcile();
  await until(() => missions(db).length === 2);
  expect(missions(db)).toEqual([
    { key: "#21", start: "auto" },
    { key: "#22", start: "auto" },
  ]);
  expect(stageOf("#23")).toEqual({ kind: "planned", reason: "waiting for an auto slot (2/2)" });
  expect(stageOf("#24")).toEqual({ kind: "planned", reason: "blocked by #14" });

  await startMission(control, { kind: "issue", reference: "#14" }, "manual");
  telemetry.reconcile();
  await Bun.sleep(50);
  expect(missions(db)).toEqual([
    { key: "#14", start: "manual" },
    { key: "#21", start: "auto" },
    { key: "#22", start: "auto" },
  ]);
  expect(stageOf("#23")).toEqual({ kind: "planned", reason: "waiting for an auto slot (2/2)" });

  // The PR of #21 merges in a Repo with no QA rungs, so the payload is in a final stage, and its auto mission ends.
  db.run(
    "INSERT INTO pull_request (github_repo, number, role, payload_id, opened_at, head_sha, head_committed_at, state, merge_sha) VALUES ('acme/data', 31, 'change', (SELECT id FROM payload WHERE issue_id = 21), 1, 'h31', 1, 'merged', 'm31')",
  );
  telemetry.reconcile();
  await until(() => missions(db).length === 4);
  expect(missions(db)).toEqual([
    { key: "#14", start: "manual" },
    { key: "#21", start: "auto" },
    { key: "#22", start: "auto" },
    { key: "#23", start: "auto" },
  ]);
  expect(warnings).toEqual([]);
  telemetry.stop();
});

test("with no auto_start_label, no mission starts by itself", async () => {
  const { db, control, starts } = await scene();
  label(db);
  const telemetry = superviseMissions(control, () => undefined, undefined);
  telemetry.reconcile();
  await Bun.sleep(50);
  expect(starts).toEqual([]);
  expect(readWork(db, control.config).issues.find((issue) => issue.key === "#21")?.stage).toEqual({ kind: "planned", reason: "no mission yet" });
  telemetry.stop();
});

test("a new config with an auto_start_label starts auto missions with no restart of telemetry", async () => {
  const { db, control, home } = await scene();
  label(db);
  const telemetry = superviseMissions(control, () => undefined, undefined);
  telemetry.reconcile();
  await Bun.sleep(50);
  expect(missions(db)).toEqual([]);

  const config = await checkConfig(join(home, ".config", "lander", "config.toml"), `[mission]\nauto_start_label = "lander"\nmax_auto_missions = 1\n\n[[repos]]\npath = "${join(home, "repos", "data")}"\n`);
  telemetry.configure(config);
  telemetry.reconcile();
  await until(() => missions(db).length === 1);
  expect(missions(db)).toEqual([{ key: "#21", start: "auto" }]);
  telemetry.stop();
});
