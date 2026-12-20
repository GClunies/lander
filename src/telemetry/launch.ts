import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { Config } from "../core/config/load.ts";
import { type AbsolutePath, type HarnessName, rexSessionOf, type SkillName } from "../core/config/user-file.ts";
import { dataFolder } from "../core/database.ts";
import { forgetAgent, interruptedStarts, recordAgent, recordSession, type Start, type Subject } from "../core/agent.ts";
import type { HarnessAdapter, RexBlockId, SessionId, Tab } from "../harness/contract.ts";
import type { Control } from "./agent.ts";

type Repo = Config["repos"][number];

/** The folder of the tab of an agent: a new worktree on the branch `lander/<name>`, or a new worktree at the HEAD with no branch. */
export type Place = { readonly kind: "branch"; readonly name: string } | { readonly kind: "detached"; readonly name: string };

/** The new branch of a worktree on a branch. */
export function branchName(place: Extract<Place, { kind: "branch" }>): string {
  return `lander/${place.name}`;
}

/** An agent that started: its ID and its tab, and its session, which comes when the harness has taken the first prompt. */
export type Launched = { readonly id: number; readonly tab: Tab; readonly session: Promise<SessionId> };

/**
 * What one kind of agent gives its start: the skill and the first prompt for the harness of the config, what the agent works on, and the
 * name of its tab, if it has one.
 */
type Brief = { readonly skill: SkillName | undefined; readonly prompt: string; readonly subject: Subject; readonly tabName: string | undefined };

/**
 * The name of the Rex tab of an agent for an Issue, `<key> <title>`, or for a Project, `PROJ: <title>`, also when the agent plans it. A
 * resume gives the new tab the same name.
 */
export function tabNameOf(work: { readonly kind: "issue"; readonly key: string; readonly title: string } | { readonly kind: "project"; readonly title: string }): string {
  return work.kind === "issue" ? `${work.key} ${work.title}` : `PROJ: ${work.title}`;
}

/** Stops a start before it makes anything when the checks of `lander doctor` find a fault for the Repo. */
async function stopOnFaults(control: Control, repo: Repo): Promise<void> {
  const faults = await control.faultsOf(control.config, repo);
  if (faults.length > 0) throw new Error(`The agent did not start. ${faults.map(({ fault, repair }) => `${fault} Repair: ${repair}`).join(" ")}`);
}

/**
 * The worktree of an agent in the data folder, made from the HEAD of the Repo. `git worktree add` reads the folder of each other
 * worktree of the repo, and it fails when another add writes one at the same time. So each add holds the lock of its Repo with `lockf`,
 * also when the board, `lander start`, and telemetry start agents at the same time. The kernel holds the lock, and it ends
 * when the add ends, also when the process stops. The lock file holds no data.
 */
async function worktree(home: string, repo: Repo, place: Place): Promise<AbsolutePath> {
  const worktrees = join(dataFolder(home), "worktrees");
  const folder = join(worktrees, repo.name, place.name) as AbsolutePath;
  // A start that failed after this step left the worktree, so the next start of the same Issue or request uses it again.
  if (existsSync(folder)) return folder;
  await mkdir(worktrees, { recursive: true });
  const options = place.kind === "branch" ? ["-b", branchName(place)] : ["--detach"];
  const made = await Bun.$`lockf -k ${join(worktrees, `${repo.name}.lock`)} git -C ${repo.path} worktree add -q ${options} ${folder}`.nothrow().quiet();
  if (made.exitCode !== 0) throw new Error(`git could not make the worktree ${folder}: ${made.stderr.toString().trim()}`);
  return folder;
}

/**
 * Writes the session to the agent when the harness gives it. With no session, for example after the user closed the tab at a trust
 * dialog, the start failed, so its rows go and its target can start again. The process that started the agent must run until then.
 */
function sessionOf(db: Database, id: number, session: Promise<SessionId>): Promise<SessionId> {
  return session.then(
    (value) => {
      recordSession(db, id, value);
      return value;
    },
    (error: unknown) => {
      forgetAgent(db, id);
      throw new Error(`Agent ${id} did not start, because its harness gave no session. ${String(error)}`, { cause: error });
    },
  );
}

/**
 * Ends each auto start that the stop of the telemetry process before this one interrupted: it closes the tab, and removes the rows of
 * the agent as a start with no session does. Then the Issue starts an auto agent again. A tab that Rex cannot close keeps its rows,
 * so no tab stays with no agent, and the next start of telemetry tries again.
 */
export async function endInterruptedStarts(db: Database, close: (block: RexBlockId) => Promise<void>, warn: (message: string) => void): Promise<void> {
  for (const { id, block } of interruptedStarts(db)) {
    try {
      await close(block as RexBlockId);
    } catch (error) {
      warn(`The start of agent ${id} stopped before its harness gave a session, and Lander could not close its tab. ${String(error)}`);
      continue;
    }
    forgetAgent(db, id);
  }
}

/**
 * Starts an agent in the Repo: the checks of `lander doctor`, the worktree, one Rex tab in the Rex session of the Repo with the command
 * of the harness of `agent.harness` and the first prompt, and then the `agent` row and the rows of its subject when the tab opens,
 * before the harness has a session. `brief` gives the skill, the prompt, and the subject for the settings and the subagent support of that harness. A fault of
 * the checks stops the start before it makes anything.
 */
export async function launch(
  control: Control,
  repo: Repo,
  place: Place,
  start: Start,
  brief: (settings: Config["harness"][HarnessName], support: ReturnType<HarnessAdapter["subagents"]>) => Brief,
): Promise<Launched> {
  const started_at = control.now();
  await stopOnFaults(control, repo);
  const harness = control.config.agent.harness;
  const adapter = control.adapterFor(harness);
  const settings = control.config.harness[harness];
  const { skill, prompt, subject, tabName } = brief(settings, adapter.subagents());
  const folder = await worktree(control.home, repo, place);
  const { tab, session } = await adapter.start({
    command: settings.command,
    folder,
    rexSession: rexSessionOf(repo),
    ...(tabName === undefined ? {} : { tabName }),
    prompt,
    ...(skill === undefined ? {} : { skill }),
  });
  const id = recordAgent(control.db, { repo: repo.name, harness, start, ...tab, started_at, branch: place.kind === "branch" ? branchName(place) : null, tab_name: tabName ?? null }, subject);
  return { id, tab, session: sessionOf(control.db, id, session) };
}
