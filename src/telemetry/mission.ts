import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { gateOf } from "../core/config/gates.ts";
import type { Config } from "../core/config/load.ts";
import type { AbsolutePath, HarnessName } from "../core/config/user-file.ts";
import { dataFolder } from "../core/database.ts";
import { findIssues, type MissionRow, moveMission, type NewPayload, recordMission, type Start } from "../core/mission.ts";
import { findProjects, projectIssues } from "../core/project.ts";
import type { HarnessAdapter, Mission, RexBlockId, SessionId, Status } from "../harness/contract.ts";
import type { Fault } from "./doctor.ts";
import { type Assignment, firstPrompt, issueCount } from "./prompt.ts";

type Repo = Config["repos"][number];

/**
 * What a mission needs from Lander: the database, the configuration, the home folder, the adapter of each harness, the checks of
 * `lander doctor` for the Repo of a mission, and the clock.
 */
export type Control = {
  readonly db: Database;
  readonly config: Config;
  readonly home: string;
  readonly adapterFor: (harness: HarnessName) => HarnessAdapter;
  readonly faultsOf: (repo: Repo) => Promise<Fault[]>;
  readonly now: () => number;
};

/**
 * The payloads of a new mission: an Issue by its key or its URL, a request with no Issue in a Repo of the config, or the
 * Issues of a Project by its title or its URL. A Project target with a Repo takes only the Issues in that Repo.
 */
export type Target =
  | { readonly kind: "issue"; readonly reference: string }
  | { readonly kind: "request"; readonly repo: string; readonly text: string }
  | { readonly kind: "project"; readonly reference: string; readonly repo: string | undefined };

/** What Lander knows of a mission now: its status from the harness contract, or lost when its tab is gone or the program of the tab exited. */
export type Contact = Status | { readonly kind: "lost" };

/** The Repo of the config with the name. A name that the config does not have throws an error. */
export function repoNamed(config: Config, name: string): Repo {
  const repo = config.repos.find((r) => r.name === name);
  if (repo === undefined) throw new Error(`config.toml has no Repo with the name ${name}. The name of a Repo is the last part of its path.`);
  return repo;
}

/** The open Issues of the Project that no mission has. A mission works in one Repo, so the Issues must be in one Repo. */
function projectOf({ db, config }: Control, target: Extract<Target, { kind: "project" }>): { repo: Repo; assignment: Extract<Assignment, { kind: "project" }> } {
  const [project, ...others] = findProjects(db, target.reference);
  if (project === undefined) throw new Error(`No Project has the title or the URL ${target.reference}.`);
  if (others.length > 0) {
    throw new Error(`${others.length + 1} Projects have the title ${target.reference}. Give the URL of one: ${[project, ...others].map((p) => p.url).join(", ")}.`);
  }
  const issues = projectIssues(db, project.id).filter((issue) => target.repo === undefined || issue.repo === target.repo);
  const repos = [...new Set(issues.map((issue) => issue.repo))];
  if (repos[0] === undefined) throw new Error(`The Project ${project.title} has no open Issue with no mission${target.repo === undefined ? "" : ` in the Repo ${target.repo}`}.`);
  if (repos.length > 1) {
    throw new Error(`The Project ${project.title} has Issues in the Repos ${repos.join(", ")}. A mission works in one Repo, so start it from the line of the Project under one Repo on the board.`);
  }
  return { repo: repoNamed(config, repos[0]), assignment: { kind: "project", project, issues } };
}

function assignmentOf(control: Control, target: Target): { repo: Repo; assignment: Assignment } {
  const { db, config } = control;
  if (target.kind === "project") return projectOf(control, target);
  if (target.kind === "request") return { repo: repoNamed(config, target.repo), assignment: { kind: "request", request: target.text } };
  const [issue, ...others] = findIssues(db, target.reference);
  if (issue === undefined) throw new Error(`No Issue has the key or the URL ${target.reference}.`);
  if (others.length > 0) {
    throw new Error(`${others.length + 1} Issues have the key ${target.reference}. Give the URL of one: ${[issue, ...others].map((i) => i.url).join(", ")}.`);
  }
  if (issue.mission_id !== null) throw new Error(`The Issue ${issue.key} has the mission ${issue.mission_id} already.`);
  return { repo: repoNamed(config, issue.repo), assignment: { kind: "issue", issue } };
}

/** Stops a start before it makes anything when the checks of `lander doctor` find a fault for the Repo. */
export async function stopOnFaults(control: Control, repo: Repo): Promise<void> {
  const faults = await control.faultsOf(repo);
  if (faults.length > 0) throw new Error(`The mission did not start. ${faults.map(({ fault, repair }) => `${fault} Repair: ${repair}`).join(" ")}`);
}

/** A part of a branch name: the lowercase letters and digits of the text, with a hyphen between words. */
function slug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function branchOf(assignment: Assignment, startedAt: number): string {
  // A request has no ID, and a Project can get a second mission for its new Issues, so the time of the start keeps their branches apart.
  switch (assignment.kind) {
    case "issue":
      return slug(assignment.issue.key);
    case "request":
      return `${slug(assignment.request.slice(0, 40))}-${startedAt.toString(36)}`;
    case "project":
      return `${slug(assignment.project.title.slice(0, 40))}-${startedAt.toString(36)}`;
  }
}

function payloadsOf(assignment: Assignment): NewPayload[] {
  switch (assignment.kind) {
    case "issue":
      return [{ issue_id: assignment.issue.id, request: null }];
    case "request":
      return [{ issue_id: null, request: assignment.request }];
    case "project":
      return assignment.issues.map(({ id }) => ({ issue_id: id, request: null }));
  }
}

/** The worktree `name` of a mission in the data folder, made from the HEAD of the Repo with the options of `git worktree add`. */
export async function worktree(home: string, repo: Repo, name: string, options: readonly string[]): Promise<AbsolutePath> {
  const folder = join(dataFolder(home), "worktrees", repo.name, name) as AbsolutePath;
  // A start that failed after this step left the worktree, so the next start of the same payload uses it again.
  if (existsSync(folder)) return folder;
  const made = await Bun.$`git -C ${repo.path} worktree add -q ${options} ${folder}`.nothrow().quiet();
  if (made.exitCode !== 0) throw new Error(`git could not make the worktree ${folder}: ${made.stderr.toString().trim()}`);
  return folder;
}

/** The `Mission` of the harness contract in a row. The row holds the values that the adapter gave. */
export function missionOf(row: MissionRow): Mission {
  return { session: row.session as SessionId, block: row.block as RexBlockId, folder: row.folder };
}

/**
 * Calls `onContact` with each status of the mission, and then with lost when the statuses end. A status stream that fails ends with
 * lost too, and `onError` gets the error. The returned function stops the watch, and no contact comes after it.
 */
export function watchContact(adapter: HarnessAdapter, mission: Mission, onContact: (contact: Contact) => void, onError: (error: Error) => void): () => void {
  let stopped = false;
  const statuses = adapter.status(mission)[Symbol.asyncIterator]();
  const watch = async () => {
    for (let next = await statuses.next(); next.done !== true; next = await statuses.next()) {
      if (stopped) return;
      onContact(next.value);
    }
  };
  watch().then(
    () => {
      if (!stopped) onContact({ kind: "lost" });
    },
    (error: Error) => {
      if (stopped) return;
      onContact({ kind: "lost" });
      onError(error);
    },
  );
  return () => {
    stopped = true;
    statuses.return?.().catch(onError);
  };
}

/**
 * The question that Lander asks before a start when a gate waits for the yes of the user: for a Project, when the gate
 * `start_project` of its Repo is "ask". It gives undefined when the start needs no yes, and it throws the reason when the target cannot start.
 */
export function startQuestion(control: Control, target: Target): string | undefined {
  if (target.kind !== "project") return undefined;
  const { repo, assignment } = projectOf(control, target);
  if (gateOf(control.config.gates, repo, "start_project") === "auto") return undefined;
  return `Start one mission for ${issueCount(assignment.issues)} of ${assignment.project.title} in ${repo.name}?`;
}

/**
 * Starts a mission for the target: a worktree on a new branch, one Rex tab with the harness of the config, and its first prompt.
 * Then it writes one `mission` row and one `payload` row for each payload. The work skill of the harness goes to the contract when
 * the config names one. A fault of the checks of `lander doctor` for the Repo stops the start before it makes anything.
 */
export async function startMission(control: Control, target: Target, start: Start): Promise<{ id: number; mission: Mission }> {
  const started_at = control.now();
  const { repo, assignment } = assignmentOf(control, target);
  await stopOnFaults(control, repo);
  const harness = control.config.mission.harness;
  const { command, work_skill, writing_skill } = control.config.harness[harness];
  const adapter = control.adapterFor(harness);
  const branch = branchOf(assignment, started_at);
  const folder = await worktree(control.home, repo, branch, ["-b", `lander/${branch}`]);
  const prompt = firstPrompt(repo.name, assignment, adapter.probes().subagents, { work_skill, writing_skill }, repo.rungs);
  const mission = await adapter.start({ command, folder, prompt, ...(work_skill === undefined ? {} : { skill: work_skill }) });
  return { id: recordMission(control.db, { repo: repo.name, harness, start, ...mission, started_at, payloads: payloadsOf(assignment) }), mission };
}

/**
 * Resumes a lost mission in a new Rex tab with the history of its session, and moves the mission to that tab. When another process
 * resumed the mission first, the mission keeps that tab, and the error names the new tab of this resume, so that the user can close it.
 */
export async function resumeMission(control: Control, row: MissionRow): Promise<Mission> {
  const { session, folder } = missionOf(row);
  const mission = await control.adapterFor(row.harness).resume(session, { command: control.config.harness[row.harness].command, folder });
  if (!moveMission(control.db, row.id, row.block, mission)) throw new Error(`Mission ${row.id} has a new tab already. Close the second tab ${mission.block}.`);
  return mission;
}