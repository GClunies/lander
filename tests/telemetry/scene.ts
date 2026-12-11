import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkConfig } from "../../src/core/config/load.ts";
import { openDatabase } from "../../src/core/database.ts";
import type { HarnessAdapter, Mission } from "../../src/harness/contract.ts";
import type { MissionRow, Start } from "../../src/core/mission.ts";
import type { Launched } from "../../src/telemetry/launch.ts";
import type { TelemetryWatch } from "../../src/telemetry/process/background.ts";
import type { ReviewStart } from "../../src/telemetry/review/mission.ts";
import type { SetupSources } from "../../src/telemetry/setup.ts";
import { type Control, missionOf, prepareMission, type Target } from "../../src/telemetry/mission.ts";
import { fakeHarness } from "../harness/fake.ts";
import { fakeGitHub } from "./fake-github.ts";

type StartRequest = Parameters<HarnessAdapter["start"]>[0];

/** Sources of the setup that read nothing: no shared skill, no git remote, no label, no Linear team, and no finding of `lander doctor`. */
export const noSources: SetupSources = {
  skills: async () => [],
  remotes: async () => [],
  labels: async () => [],
  teams: async () => [],
  doctor: async () => ({ faults: [], notes: [] }),
};

/** A watch of telemetry that gives no state, so the board shows no line of telemetry and starts no process. */
export const noTelemetry: TelemetryWatch = () => () => undefined;

/**
 * A home folder with the Git repo `repos/data` and its `.lander.toml`, a config with that Repo and the TOML of the test, and a database with the Repo
 * and the Issue #14. The harness of each mission is the fake, and `starts` holds each request that it got. GitHub answers 404 to each request.
 */
export async function scene(toml = "", landerToml = "rungs = []\n") {
  const home = await mkdtemp(join(tmpdir(), "lander-home-"));
  const repo = join(home, "repos", "data");
  await Bun.$`git init -q ${repo}`;
  await Bun.$`git -C ${repo} -c user.name=lander -c user.email=lander@example.invalid commit -q --allow-empty -m init`;
  await Bun.write(join(repo, ".lander.toml"), landerToml);
  const configFile = join(home, ".config", "lander", "config.toml");
  const configText = `${toml}\n[[repos]]\npath = "${repo}"\n`;
  await Bun.write(configFile, configText);
  const config = await checkConfig(configFile, configText);
  const db = openDatabase(":memory:");
  db.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO issue (id, repo_id, tracker, source_id, key, title, body, url, state) VALUES
      (1, 1, 'github', 'i14', '#14', 'Mission for one payload', '## Acceptance criteria\n\n- [ ] A start writes one mission row.', 'https://github.com/acme/data/issues/14', 'open');
  `);
  const fake = fakeHarness();
  const starts: StartRequest[] = [];
  const adapter: HarnessAdapter = {
    ...fake,
    start: (request) => {
      starts.push(request);
      return fake.start(request);
    },
  };
  const control: Control = { db, config, home, adapterFor: () => adapter, faultsOf: async () => [], github: fakeGitHub(() => undefined).github, now: () => 1_000 };
  return { home, configFile, repo, db, fake, starts, control };
}

/** The Project Billing of the Repo data: #21 and #22, and #23, which #21 blocks when `links` is true. The scene also has #14, with no Project. */
export async function billing(toml = "", links = true) {
  const world = await scene(toml);
  world.db.exec(`
    INSERT INTO project (id, tracker, source_id, title, url) VALUES (1, 'github', 'p1', 'Billing', 'https://github.com/orgs/acme/projects/1');
    INSERT INTO issue (id, repo_id, project_id, tracker, source_id, key, title, body, url, state) VALUES
      (21, 1, 1, 'github', 'i21', '#21', 'Invoice table', 'Add the invoice table.', 'https://github.com/acme/data/issues/21', 'open'),
      (22, 1, 1, 'github', 'i22', '#22', 'Invoice export', 'Export the invoices.', 'https://github.com/acme/data/issues/22', 'open'),
      (23, 1, 1, 'github', 'i23', '#23', 'Invoice email', 'Mail each invoice.', 'https://github.com/acme/data/issues/23', 'open');
  `);
  if (links) world.db.run("INSERT INTO blocked_by (issue_id, blocker_id) VALUES (23, 21)");
  return world;
}

/** The ID and the `Mission` of a start, when its harness gave the session. */
export async function settled(started: Promise<Launched>): Promise<{ id: number; mission: Mission }> {
  const { id, tab, session } = await started;
  return { id, mission: { ...tab, session: await session } };
}

/** The launch of a review that started a mission. A PR that has a review mission already throws. */
export async function reviewLaunched(start: Promise<ReviewStart>): Promise<Launched> {
  const done = await start;
  if (done.kind !== "started") throw new Error(`The PR has the review mission ${done.row.id} already.`);
  return done.launched;
}

/** The `Mission` of a row whose harness gave the session. */
export function withSession(row: MissionRow): Mission {
  const mission = missionOf(row);
  if (!("session" in mission)) throw new Error(`Mission ${row.id} has no session.`);
  return mission;
}

/** Starts a mission for the target with no question, as after a yes of the user, and waits for its session. */
export async function startMission(control: Control, target: Target, start: Start) {
  return settled((await prepareMission(control, target, start)).start());
}

/** The control with a harness whose `probes` state that it has subagents with a worktree each. */
export function withSubagents(control: Control): Control {
  return {
    ...control,
    adapterFor: (harness) => {
      const adapter: HarnessAdapter = control.adapterFor(harness);
      return { ...adapter, probes: () => ({ subagents: true, worktrees: "per_subagent" }) };
    },
  };
}
