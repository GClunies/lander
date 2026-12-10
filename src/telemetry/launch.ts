import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { Config } from "../core/config/load.ts";
import type { AbsolutePath, HarnessName, SkillName } from "../core/config/user-file.ts";
import { dataFolder } from "../core/database.ts";
import { recordMission, type Start, type Subject } from "../core/mission.ts";
import type { HarnessAdapter, Mission } from "../harness/contract.ts";
import type { Control } from "./mission.ts";

type Repo = Config["repos"][number];

/** The folder of the tab of a mission: a new worktree on the branch `lander/<name>`, a new worktree at the HEAD with no branch, or the main checkout of the Repo. */
export type Place = { readonly kind: "branch" | "detached"; readonly name: string } | { readonly kind: "checkout" };

/** What one kind of mission gives its start: the skill and the first prompt for the harness of the config, and what the mission works on. */
type Brief = { readonly skill: SkillName | undefined; readonly prompt: string; readonly subject: Subject };

/** Stops a start before it makes anything when the checks of `lander doctor` find a fault for the Repo. */
async function stopOnFaults(control: Control, repo: Repo): Promise<void> {
  const faults = await control.faultsOf(repo);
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
  const options = place.kind === "branch" ? ["-b", `lander/${place.name}`] : ["--detach"];
  const made = await Bun.$`lockf -k ${join(worktrees, `${repo.name}.lock`)} git -C ${repo.path} worktree add -q ${options} ${folder}`.nothrow().quiet();
  if (made.exitCode !== 0) throw new Error(`git could not make the worktree ${folder}: ${made.stderr.toString().trim()}`);
  return folder;
}

/**
 * Starts a mission in the Repo: the checks of `lander doctor`, the folder, one Rex tab with the command of the harness of
 * `mission.harness` and the first prompt, and then the `mission` row and the rows of its subject. `brief` gives the skill, the
 * prompt, and the subject for the settings and the `probes` of that harness. A fault of the checks stops the start before it makes anything.
 */
export async function launch(
  control: Control,
  repo: Repo,
  place: Place,
  start: Start,
  brief: (settings: Config["harness"][HarnessName], probes: ReturnType<HarnessAdapter["probes"]>) => Brief,
): Promise<{ id: number; mission: Mission }> {
  const started_at = control.now();
  await stopOnFaults(control, repo);
  const harness = control.config.mission.harness;
  const adapter = control.adapterFor(harness);
  const settings = control.config.harness[harness];
  const { skill, prompt, subject } = brief(settings, adapter.probes());
  const folder = place.kind === "checkout" ? repo.path : await worktree(control.home, repo, place);
  const mission = await adapter.start({ command: settings.command, folder, prompt, ...(skill === undefined ? {} : { skill }) });
  return { id: recordMission(control.db, { repo: repo.name, harness, start, ...mission, started_at }, subject), mission };
}
