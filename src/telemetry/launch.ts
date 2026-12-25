import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { Config } from "../core/config/load.ts";
import { type AbsolutePath, type HarnessName, rexSessionOf, type SkillName } from "../core/config/user-file.ts";
import { dataFolder } from "../core/database.ts";
import { forgetAgent, recordAgent, recordSession, type Subject } from "../core/agent.ts";
import type { HarnessAdapter, SessionId, Tab } from "../harness/contract.ts";
import type { Control } from "./agent.ts";

type Repo = Config["repos"][number];

/** The folder of the tab of an agent: a new worktree on the branch `lander/<name>`, or a new worktree at the HEAD with no branch. */
export type Place = { readonly kind: "branch"; readonly name: string } | { readonly kind: "detached"; readonly name: string };

/** The new branch of a worktree on a branch. */
export function branchName(place: Extract<Place, { kind: "branch" }>): string {
  return `lander/${place.name}`;
}

/**
 * An agent that started: its ID, its tab, the name of the tab if Lander chose one, the label of the Rex session of the tab, and its
 * session, which comes when the harness has taken the first prompt.
 */
export type Launched = { readonly id: number; readonly tab: Tab; readonly tabName: string | undefined; readonly rexSession: string; readonly session: Promise<SessionId> };

/**
 * What one kind of agent gives its start: the skill and the first prompt for the harness of the config, what the agent works on, and the
 * name of its tab, if it has one.
 */
type Brief = { readonly skill: SkillName | undefined; readonly prompt: string; readonly subject: Subject; readonly tabName: string | undefined };

/**
 * The name of the Rex tab of an agent for an Issue, `<key> <title>`, or for a Project, `PROJ: <title>`. A resume gives the new tab the
 * same name.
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
 * also when the board, `lander start`, and `lander review` start agents at the same time. The kernel holds the lock, and it ends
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
 * Gives the ID of the agent that `record` writes for the tab. A record that throws leaves the tab with no agent, for example when
 * telemetry linked the PR of a takeover while the tab opened. Then Lander closes the tab, and the error of the record is the error of the
 * start. A close that fails adds its reason to that error.
 */
async function recorded(control: Control, tab: Tab, session: Promise<SessionId>, record: () => number): Promise<number> {
  try {
    return record();
  } catch (error) {
    session.catch(() => {
      // The tab closes with no agent, so no start waits for its session.
    });
    await control.closeTab(tab.block).catch((closeError: unknown) => {
      throw new Error(`${String(error)} Lander could not close the tab ${tab.block} of the start. ${String(closeError)}`, { cause: error });
    });
    throw error;
  }
}

/**
 * Starts an agent in the Repo: the checks of `lander doctor`, the worktree, one Rex tab in the Rex session of the Repo with the command
 * of the harness of `agent.harness` and the first prompt, and then the `agent` row and the rows of its subject when the tab opens,
 * before the harness has a session. `brief` gives the skill, the prompt, and the subject for the settings and the subagent support of that harness. A fault of
 * the checks stops the start before it makes anything, and a write of the rows that fails closes the tab.
 */
export async function launch(
  control: Control,
  repo: Repo,
  place: Place,
  brief: (settings: Config["harness"][HarnessName], support: ReturnType<HarnessAdapter["subagents"]>) => Brief,
): Promise<Launched> {
  const started_at = control.now();
  await stopOnFaults(control, repo);
  const harness = control.config.agent.harness;
  const adapter = control.adapterFor(harness);
  const settings = control.config.harness[harness];
  const { skill, prompt, subject, tabName } = brief(settings, adapter.subagents());
  const folder = await worktree(control.home, repo, place);
  const rexSession = rexSessionOf(repo);
  const { tab, session } = await adapter.start({
    command: settings.command,
    folder,
    rexSession,
    ...(tabName === undefined ? {} : { tabName }),
    prompt,
    ...(skill === undefined ? {} : { skill }),
  });
  const id = await recorded(control, tab, session, () =>
    recordAgent(control.db, { repo: repo.name, harness, ...tab, started_at, branch: place.kind === "branch" ? branchName(place) : null, tab_name: tabName ?? null }, subject),
  );
  return { id, tab, tabName, rexSession, session: sessionOf(control.db, id, session) };
}
