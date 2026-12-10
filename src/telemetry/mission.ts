import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "../core/config/load.ts";
import type { AbsolutePath, HarnessName } from "../core/config/user-file.ts";
import { dataFolder } from "../core/database.ts";
import { findIssues, type IssueRow, type MissionRow, moveMission, recordMission, type Start } from "../core/mission.ts";
import type { HarnessAdapter, Mission, RexBlockId, SessionId, Status } from "../harness/contract.ts";
import writingSkill from "../../skills/lander-writing/SKILL.md" with { type: "text" };
import type { Fault } from "./doctor.ts";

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

/** The payload of a new mission: an Issue by its key or its URL, or a request with no Issue in a Repo of the config. */
export type Target = { readonly kind: "issue"; readonly reference: string } | { readonly kind: "request"; readonly repo: string; readonly text: string };

/** What Lander knows of a mission now: its status from the harness contract, or lost when its tab is gone or the program of the tab exited. */
export type Contact = Status | { readonly kind: "lost" };

type Payload = { kind: "issue"; issue: IssueRow } | { kind: "request"; request: string };

const signalRule =
  "Only signals from GitHub and Linear move the payload to its next stage. You cannot mark the payload merged, deployed, or landed. Lander delivers each new signal to you as a fact with a link, for example: check `test` failed on PR 12.";
export const parallelRule = "Split the work into as many parallel parts as possible, for speed and for a small context in each part.";
const reviewRule =
  "Answer each review thread on your PR, from a person or a bot, with a change, a reply, or both. You need no approval of the user to reply in a thread on your PR.";
const mergeRule =
  "Lander tells you when a PR is ready to merge: CI passed, and each review thread has an answer. Then turn on auto-merge with `gh pr merge --auto`, so that GitHub decides the merge. Do not merge a PR before Lander tells you that it is ready.";

/** The skills of the harness that the user prefers. With no writing skill in the config, the writing skill of Lander applies. */
type Skills = Pick<Config["harness"][HarnessName], "work_skill" | "writing_skill">;

/** The skills that the user prefers, as preferences. The harness decides how to use each one. The writing skill of Lander follows the prompt. */
function preferences({ work_skill, writing_skill }: Skills): string[] {
  const writing = writing_skill === undefined ? "the writing skill of Lander, at the end of this prompt" : `the skill \`${writing_skill}\``;
  return [
    ...(work_skill === undefined ? [] : [`For the work, the user prefers the skill \`${work_skill}\`.`]),
    `For each PR title, PR body, thread reply, and Issue text, the user prefers ${writing}.`,
    ...(writing_skill === undefined ? ["", writingSkill.trimEnd()] : []),
  ];
}

/** The Repo of the config with the name. A name that the config does not have throws an error. */
export function repoNamed(config: Config, name: string): Repo {
  const repo = config.repos.find((r) => r.name === name);
  if (repo === undefined) throw new Error(`config.toml has no Repo with the name ${name}. The name of a Repo is the last part of its path.`);
  return repo;
}

function payloadOf({ db, config }: Control, target: Target): { repo: Repo; payload: Payload } {
  if (target.kind === "request") return { repo: repoNamed(config, target.repo), payload: { kind: "request", request: target.text } };
  const [issue, ...others] = findIssues(db, target.reference);
  if (issue === undefined) throw new Error(`No Issue has the key or the URL ${target.reference}.`);
  if (others.length > 0) {
    throw new Error(`${others.length + 1} Issues have the key ${target.reference}. Give the URL of one: ${[issue, ...others].map((i) => i.url).join(", ")}.`);
  }
  if (issue.mission_id !== null) throw new Error(`The Issue ${issue.key} has the mission ${issue.mission_id} already.`);
  return { repo: repoNamed(config, issue.repo), payload: { kind: "issue", issue } };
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

function branchOf(payload: Payload, startedAt: number): string {
  // A request has no ID, so the time of the start keeps its branch apart from the branch of another request with the same text.
  return payload.kind === "issue" ? slug(payload.issue.key) : `${slug(payload.request.slice(0, 40))}-${startedAt.toString(36)}`;
}

/** The worktree of the mission, on the new branch `lander/<branch>` from the HEAD of the Repo. */
async function worktree(home: string, repo: Repo, branch: string): Promise<AbsolutePath> {
  const folder = join(dataFolder(home), "worktrees", repo.name, branch) as AbsolutePath;
  // A start that failed after this step left the worktree, so the next start of the same Issue uses it again.
  if (existsSync(folder)) return folder;
  const made = await Bun.$`git -C ${repo.path} worktree add -q -b ${`lander/${branch}`} ${folder}`.nothrow().quiet();
  if (made.exitCode !== 0) throw new Error(`git could not make the worktree ${folder}: ${made.stderr.toString().trim()}`);
  return folder;
}

/**
 * The first prompt: the payload, what done means, the rules of the signals, of the review threads, and of the merge, the guidance on
 * parallel parts, and the skills that the user prefers. It states no stage and no method.
 */
function firstPrompt(repo: string, payload: Payload, skills: Skills): string {
  const work =
    payload.kind === "issue"
      ? [
          `Your payload is the Issue ${payload.issue.key} of the Repo ${repo}: ${payload.issue.title}`,
          payload.issue.url,
          "",
          payload.issue.body,
          "",
          "The payload is done when the change meets each acceptance criterion of the Issue.",
        ]
      : [`Your payload is this request in the Repo ${repo}:`, "", payload.request, "", "The payload is done when the change does what the request asks."];
  return [...work, "", signalRule, "", reviewRule, "", mergeRule, "", parallelRule, "", ...preferences(skills)].join("\n");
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
 * Starts a mission for the target: a worktree on a new branch, one Rex tab with the harness of the config, and its first prompt.
 * Then it writes one `mission` row and one `payload` row. The work skill of the harness goes to the contract when the config names one.
 * A fault of the checks of `lander doctor` for the Repo stops the start before it makes anything.
 */
export async function startMission(control: Control, target: Target, start: Start): Promise<{ id: number; mission: Mission }> {
  const started_at = control.now();
  const { repo, payload } = payloadOf(control, target);
  await stopOnFaults(control, repo);
  const harness = control.config.mission.harness;
  const { command, work_skill, writing_skill } = control.config.harness[harness];
  const folder = await worktree(control.home, repo, branchOf(payload, started_at));
  const prompt = firstPrompt(repo.name, payload, { work_skill, writing_skill });
  const mission = await control.adapterFor(harness).start({ command, folder, prompt, ...(work_skill === undefined ? {} : { skill: work_skill }) });
  const of = payload.kind === "issue" ? { issue_id: payload.issue.id, request: null } : { issue_id: null, request: payload.request };
  return { id: recordMission(control.db, { repo: repo.name, harness, start, ...mission, started_at, ...of }), mission };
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