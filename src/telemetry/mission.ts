import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Config } from "../core/config/load.ts";
import type { AbsolutePath, HarnessName } from "../core/config/user-file.ts";
import { dataFolder } from "../core/database.ts";
import { findIssues, type IssueRow, recordMission, type Start } from "../core/mission.ts";
import type { HarnessAdapter, Mission } from "../harness/contract.ts";

/** An error that the user can fix, for example a start for an Issue that has a mission already. The message tells what is wrong. */
export class MissionError extends Error {}

/** What a mission needs from Lander: the database, the configuration, the home folder, the adapter of each harness, and the clock. */
export type Control = {
  readonly db: Database;
  readonly config: Config;
  readonly home: string;
  readonly adapterFor: (harness: HarnessName) => HarnessAdapter;
  readonly now: () => number;
};

/** The payload of a new mission: an Issue by its key or its URL, or a request with no Issue in a Repo of the config. */
export type Target = { readonly kind: "issue"; readonly reference: string } | { readonly kind: "request"; readonly repo: string; readonly text: string };

type Payload = { kind: "issue"; issue: IssueRow } | { kind: "request"; request: string };
type Repo = Config["repos"][number];

const signalRule =
  "Only signals from GitHub and Linear move the payload to its next stage. You cannot mark the payload merged, deployed, or landed. Lander delivers each new signal to you as a fact with a link, for example: check `test` failed on PR 12.";
const parallelRule = "Split the work into as many parallel parts as possible, for speed and for a small context in each part.";

function repoNamed(config: Config, name: string): Repo {
  const repo = config.repos.find((r) => r.name === name);
  if (repo === undefined) throw new MissionError(`config.toml has no Repo with the name ${name}. The name of a Repo is the last part of its path.`);
  return repo;
}

function payloadOf({ db, config }: Control, target: Target): { repo: Repo; payload: Payload } {
  if (target.kind === "request") return { repo: repoNamed(config, target.repo), payload: { kind: "request", request: target.text } };
  const [issue, ...others] = findIssues(db, target.reference);
  if (issue === undefined) throw new MissionError(`No Issue has the key or the URL ${target.reference}.`);
  if (others.length > 0) {
    throw new MissionError(`${others.length + 1} Issues have the key ${target.reference}. Give the URL of one: ${[issue, ...others].map((i) => i.url).join(", ")}.`);
  }
  if (issue.mission_id !== null) throw new MissionError(`The Issue ${issue.key} has the mission ${issue.mission_id} already.`);
  return { repo: repoNamed(config, issue.repo), payload: { kind: "issue", issue } };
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
  if (made.exitCode !== 0) throw new MissionError(`git could not make the worktree ${folder}: ${made.stderr.toString().trim()}`);
  return folder;
}

/** The first prompt: the payload, what done means, the rule of the signals, and the guidance on parallel parts. It states no stage and no method. */
function firstPrompt(repo: string, payload: Payload): string {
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
  return [...work, "", signalRule, "", parallelRule].join("\n");
}

/**
 * Starts a mission for the target: a worktree on a new branch, one Rex tab with the harness of the config, and its first prompt.
 * Then it writes one `mission` row and one `payload` row. The work skill of the harness goes to the contract when the config names one.
 */
export async function startMission(control: Control, target: Target, start: Start): Promise<{ id: number; mission: Mission }> {
  const started_at = control.now();
  const { repo, payload } = payloadOf(control, target);
  const harness = control.config.mission.harness;
  const { command, work_skill } = control.config.harness[harness];
  const folder = await worktree(control.home, repo, branchOf(payload, started_at));
  const prompt = firstPrompt(repo.name, payload);
  const mission = await control.adapterFor(harness).start({ command, folder, prompt, ...(work_skill === undefined ? {} : { skill: work_skill }) });
  const of = payload.kind === "issue" ? { issue_id: payload.issue.id, request: null } : { issue_id: null, request: payload.request };
  return { id: recordMission(control.db, { repo: repo.name, harness, start, ...mission, started_at, ...of }), mission };
}
