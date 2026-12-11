import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { Config } from "../core/config/load.ts";
import type { AbsolutePath, HarnessName, SkillName } from "../core/config/user-file.ts";
import { dataFolder } from "../core/database.ts";
import { forgetMission, interruptedStarts, recordMission, recordSession, type Start, type Subject } from "../core/mission.ts";
import type { HarnessAdapter, RexBlockId, SessionId, Tab } from "../harness/contract.ts";
import type { Control } from "./mission.ts";

type Repo = Config["repos"][number];

/** The folder of the tab of a mission: a new worktree on the branch `lander/<name>`, a new worktree at the HEAD with no branch, or the main checkout of the Repo. */
export type Place = { readonly kind: "branch"; readonly name: string } | { readonly kind: "detached"; readonly name: string } | { readonly kind: "checkout" };

/** The new branch of a worktree on a branch. */
export function branchName(place: Extract<Place, { kind: "branch" }>): string {
  return `lander/${place.name}`;
}

/** A mission that started: its ID and its tab, and its session, which comes when the harness has taken the first prompt. */
export type Launched = { readonly id: number; readonly tab: Tab; readonly session: Promise<SessionId> };

/** What one kind of mission gives its start: the skill and the first prompt for the harness of the config, and what the mission works on. */
type Brief = { readonly skill: SkillName | undefined; readonly prompt: string; readonly subject: Subject };

/** Stops a start before it makes anything when the checks of `lander doctor` find a fault for the Repo. */
async function stopOnFaults(control: Control, repo: Repo): Promise<void> {
  const faults = await control.faultsOf(control.config, repo);
  if (faults.length > 0) throw new Error(`The mission did not start. ${faults.map(({ fault, repair }) => `${fault} Repair: ${repair}`).join(" ")}`);
}

/**
 * The worktree of a mission in the data folder, made from the HEAD of the Repo. `git worktree add` reads the folder of each other
 * worktree of the repo, and it fails when another add writes one at the same time. So each add holds the lock of its Repo with `lockf`,
 * also when the board, `lander mission start`, and telemetry start missions at the same time. The kernel holds the lock, and it ends
 * when the add ends, also when the process stops. The lock file holds no data.
 */
async function worktree(home: string, repo: Repo, place: Extract<Place, { name: string }>): Promise<AbsolutePath> {
  const worktrees = join(dataFolder(home), "worktrees");
  const folder = join(worktrees, repo.name, place.name) as AbsolutePath;
  // A start that failed after this step left the worktree, so the next start of the same payload uses it again.
  if (existsSync(folder)) return folder;
  await mkdir(worktrees, { recursive: true });
  const options = place.kind === "branch" ? ["-b", branchName(place)] : ["--detach"];
  const made = await Bun.$`lockf -k ${join(worktrees, `${repo.name}.lock`)} git -C ${repo.path} worktree add -q ${options} ${folder}`.nothrow().quiet();
  if (made.exitCode !== 0) throw new Error(`git could not make the worktree ${folder}: ${made.stderr.toString().trim()}`);
  return folder;
}

/**
 * Writes the session to the mission when the harness gives it. With no session, for example after the user closed the tab at a trust
 * dialog, the start failed, so its rows go and its target can start again. The process that started the mission must run until then.
 */
function sessionOf(db: Database, id: number, session: Promise<SessionId>): Promise<SessionId> {
  return session.then(
    (value) => {
      recordSession(db, id, value);
      return value;
    },
    (error: unknown) => {
      forgetMission(db, id);
      throw new Error(`Mission ${id} did not start, because its harness gave no session. ${String(error)}`, { cause: error });
    },
  );
}

/**
 * Ends each auto start that the stop of the telemetry process before this one interrupted: it closes the tab, and removes the rows of
 * the mission as a start with no session does. Then the Issue starts an auto mission again. A tab that Rex cannot close keeps its rows,
 * so no tab stays with no mission, and the next start of telemetry tries again.
 */
export async function endInterruptedStarts(db: Database, close: (block: RexBlockId) => Promise<void>, warn: (message: string) => void): Promise<void> {
  for (const { id, block } of interruptedStarts(db)) {
    try {
      await close(block as RexBlockId);
    } catch (error) {
      warn(`The start of mission ${id} stopped before its harness gave a session, and Lander could not close its tab. ${String(error)}`);
      continue;
    }
    forgetMission(db, id);
  }
}

/**
 * Starts a mission in the Repo: the checks of `lander doctor`, the folder, one Rex tab with the command of the harness of
 * `mission.harness` and the first prompt, and then the `mission` row and the rows of its subject when the tab opens, before the harness
 * has a session. `brief` gives the skill, the prompt, and the subject for the settings and the `probes` of that harness. A fault of
 * the checks stops the start before it makes anything.
 */
export async function launch(
  control: Control,
  repo: Repo,
  place: Place,
  start: Start,
  brief: (settings: Config["harness"][HarnessName], probes: ReturnType<HarnessAdapter["probes"]>) => Brief,
): Promise<Launched> {
  const started_at = control.now();
  await stopOnFaults(control, repo);
  const harness = control.config.mission.harness;
  const adapter = control.adapterFor(harness);
  const settings = control.config.harness[harness];
  const { skill, prompt, subject } = brief(settings, adapter.probes());
  const folder = place.kind === "checkout" ? repo.path : await worktree(control.home, repo, place);
  const { tab, session } = await adapter.start({ command: settings.command, folder, prompt, ...(skill === undefined ? {} : { skill }) });
  const id = recordMission(control.db, { repo: repo.name, harness, start, ...tab, started_at, branch: place.kind === "branch" ? branchName(place) : null }, subject);
  return { id, tab, session: sessionOf(control.db, id, session) };
}
