import type { Database } from "bun:sqlite";
import { branchPrefixOf } from "../core/config/branch-prefix.ts";
import { gateOf } from "../core/config/gates.ts";
import type { Config } from "../core/config/load.ts";
import { type HarnessName, rexSessionOf } from "../core/config/user-file.ts";
import type { MergeAction } from "../core/merge.ts";
import { claimIssues, claimTakeover, findIssue, type AgentRow, forgetAgent, isAlive, moveAgent, type NewWork, releaseIssues, releaseTakeover } from "../core/agent.ts";
import type { NeedsYouReason, ResumeStarter } from "../core/metrics/history.ts";
import { findProject, projectIssues } from "../core/project.ts";
import { followedId, readIssueRows } from "../core/rows.ts";
import { openBlockers, type Stage } from "../core/stage.ts";
import type { HarnessAdapter, Agent, RexBlockId, SessionId, Status, Tab } from "../harness/contract.ts";
import type { Fault } from "./doctor/doctor.ts";
import { type GitHub, pullRequestNamed } from "./github.ts";
import { type Launched, launch, tabNameOf } from "./launch/launch.ts";
import type { Resumed } from "./process/socket.ts";
import { type Assignment, firstPrompt, issueCount } from "./prompt.ts";
import { readFacts } from "./pull-request/facts.ts";
import { readPull, takeOver } from "./pull-request/pull-request.ts";
import { promotionRungOf } from "./rungs.ts";

type Repo = Config["repos"][number];

/**
 * What an agent needs from Lander: the database, the configuration, the home folder, the adapter of each harness, the checks of
 * `lander doctor` for the Repo of an agent, the client of GitHub, the clock, and the close of a Rex tab, which succeeds for a tab that is gone.
 */
export type Control = {
  readonly db: Database;
  readonly config: Config;
  readonly home: string;
  readonly adapterFor: (harness: HarnessName) => HarnessAdapter;
  readonly faultsOf: (config: Config, repo: Repo) => Promise<Fault[]>;
  readonly github: GitHub;
  readonly now: () => number;
  readonly closeTab: (block: RexBlockId) => Promise<void>;
};

/**
 * The work of a new agent: an Issue by its key or its URL, a request with no Issue in a Repo of the config, the
 * Issues of a Project by its title or its URL, or an open PR that the agent takes over, by its URL or "owner/name#12". A Project
 * target with a Repo takes only the Issues in that Repo.
 */
export type Target =
  | { readonly kind: "issue"; readonly reference: string }
  | { readonly kind: "request"; readonly repo: string; readonly text: string }
  | { readonly kind: "project"; readonly reference: string; readonly repo: string | undefined }
  | { readonly kind: "pull_request"; readonly reference: string };

/** What Lander knows of an agent now: its status from the harness contract, or lost when its tab is gone or the program of the tab exited. */
export type Contact = Status | { readonly kind: "lost" };

/** Whether Lander can give a fact to the agent: the harness contract delivers only while the session is working or idle. */
export function permits(contact: Contact | undefined): boolean {
  return contact?.kind === "working" || contact?.kind === "idle";
}

/**
 * What the board, `lander status`, and telemetry show of an agent that runs: it moves forward, or it needs the user, with the reason. The
 * harness asks a question, a permission, or a sign-in; the agent is stuck; or Lander lost contact with it and cannot resume it.
 */
export type AgentState = { readonly kind: "working" } | { readonly kind: "needs_you"; readonly reason: NeedsYouReason };

/**
 * What one line of an agent waits on. A review agent waits for no outside fact, and neither does an agent whose Issues and request are
 * each done, because only its end moves it. Else an Issue or request waits on its stage, on whether an older PR of it is open, and in
 * `mergeable` on the merge action of its PR, which is null for each other stage, so a done Issue of a Project agent waits on the other
 * Issues of the agent.
 */
export type Subject =
  | { readonly kind: "review" }
  | { readonly kind: "done" }
  | { readonly kind: "work"; readonly stage: Stage; readonly olderOpen: boolean; readonly merge: MergeAction["kind"] | null };

/**
 * What Lander knows of an agent, apart from its line: its contact; whether it took its first prompt, which is when its harness gave the
 * session; whether it has a signal whose delivery did not finish; and whether a lost contact works, by `canResume`.
 */
export type AgentFacts = { readonly contact: Contact; readonly firstPrompt: boolean; readonly undelivered: boolean; readonly resumable: boolean };

/** Whether the subject waits for the agent, and for no outside fact: a review, work that is each done, or an Issue or request whose stage only the agent moves. */
function waitsForAgent(subject: Subject): boolean {
  if (subject.kind !== "work") return true;
  if (subject.olderOpen) return false;
  const { stage } = subject;
  switch (stage.kind) {
    case "started":
    case "conflict":
    case "behind":
    case "in-review":
    case "qa":
    case "qa-failed":
      return true;
    case "ci":
    case "merge-ci":
      return stage.failed;
    case "mergeable":
      return subject.merge === "ask";
    case "ready":
    case "blocked":
    case "merged":
    case "qa-check":
    case "qa-passed":
    case "landed":
    case "no-qa-rungs":
      return false;
  }
}

/**
 * The state of an agent on one line. A harness that asks the user gives its reason. A lost agent works while telemetry can resume it.
 * An idle agent works before its first prompt, while it has a fact to get, and while its line waits for an outside fact. Else it is
 * stuck: only the user moves it.
 */
export function agentState({ contact, firstPrompt, undelivered, resumable }: AgentFacts, subject: Subject): AgentState {
  switch (contact.kind) {
    case "needs_user":
      return { kind: "needs_you", reason: contact.reason };
    case "lost":
      return resumable ? { kind: "working" } : { kind: "needs_you", reason: "lost" };
    case "working":
      return { kind: "working" };
    case "idle":
      return firstPrompt && !undelivered && waitsForAgent(subject) ? { kind: "needs_you", reason: "stuck" } : { kind: "working" };
  }
}

/**
 * What decides whether telemetry resumes a lost agent by itself: `auto_resume`, whether telemetry runs and found rex, and each resume by
 * this telemetry process that ended. Each agent gets one resume while telemetry runs.
 */
export type ResumeState = { readonly autoResume: boolean; readonly rexFound: boolean; readonly resumed: readonly Resumed[] };

/**
 * Whether a lost agent works in the eyes of telemetry: telemetry resumes it by itself, because the agent has a session to resume and no
 * resume of its session ended, or the row is older than a resume that moved the agent to a new tab, because the row is in the tab that
 * the resume started from.
 */
export function canResume(row: Pick<AgentRow, "session" | "block">, { autoResume, rexFound, resumed }: ResumeState): boolean {
  if (!autoResume || !rexFound || row.session === null) return false;
  return resumed.every(({ session, from, moved }) => session !== row.session || (moved && from === row.block));
}

/** The Repo of the config with the name. A name that the config does not have throws an error. */
export function repoNamed(config: Config, name: string): Repo {
  const repo = config.repos.find((r) => r.name === name);
  if (repo === undefined) throw new Error(`config.toml has no Repo with the name ${name}. The name of a Repo is the last part of its path.`);
  return repo;
}

/** The Repo of the config with the GitHub repository, with case ignored as GitHub does, and the name of that repository in the config. */
export function repoWithGitHub(config: Config, githubRepo: string): { repo: Repo; github_repo: string } | undefined {
  for (const repo of config.repos) {
    const source = repo.github.find((name) => name.toLowerCase() === githubRepo.toLowerCase());
    if (source !== undefined) return { repo, github_repo: source };
  }
  return undefined;
}

/**
 * The open PR that the reference names, which an agent takes over, in a GitHub repository of a Repo of the config, as GitHub gives
 * it now, with the facts of its head. The reference must name a PR that Lander does not follow yet and that is no promotion PR of a rung
 * of the Repo, because Lander follows each promotion PR itself, and whose head branch GitHub gives in a GitHub repository, so the
 * agent can push to it. Each other case throws an Error with the reason.
 */
async function pullRequestOf({ db, config, github, now }: Control, reference: string): Promise<{ repo: Repo; assignment: Extract<Assignment, { kind: "pull_request" }> }> {
  const named = pullRequestNamed(reference);
  const found = repoWithGitHub(config, named.github_repo);
  if (found === undefined) throw new Error(`No Repo of config.toml has the GitHub repository ${named.github_repo}. An agent works in the folder of a Repo.`);
  const name = `${found.github_repo}#${named.number}`;
  if (followedId(db, found.github_repo, named.number) !== undefined) throw new Error(`Lander follows ${name} already.`);
  const pull = await readPull(github, found.github_repo, named.number);
  if (pull.row.state !== "open") throw new Error(`${name} is ${pull.row.state}. An agent takes over only an open PR.`);
  const headRepo = pull.head.repo;
  if (headRepo === null) throw new Error(`GitHub gives no head repository for ${name}, for example after its fork was deleted, so an agent cannot push to its head branch.`);
  const rung = await promotionRungOf(github, found.repo, found.github_repo, named.number);
  if (rung !== undefined) throw new Error(`${name} is a promotion PR to the rung ${rung}. Lander follows each promotion PR itself, so an agent does not take it over.`);
  const facts = await readFacts(github, now, { github_repo: found.github_repo, number: named.number, head_sha: pull.row.head_sha, merge_sha: null, base: pull.base });
  return { repo: found.repo, assignment: { kind: "pull_request", pull: { ...pull, head: { branch: pull.head.branch, repo: headRepo } }, facts } };
}

/** The open Issues of the Project that no agent has. An agent works in one Repo, so the Issues must be in one Repo. */
function projectOf({ db, config }: Control, target: Extract<Target, { kind: "project" }>): { repo: Repo; assignment: Extract<Assignment, { kind: "project" }> } {
  const project = findProject(db, target.reference, config.repos);
  const issues = projectIssues(db, project.id, config.repos).filter((issue) => target.repo === undefined || issue.repo === target.repo);
  const repos = [...new Set(issues.map((issue) => issue.repo))];
  if (repos[0] === undefined) throw new Error(`The Project ${project.title} has no open Issue with no agent${target.repo === undefined ? "" : ` in the Repo ${target.repo}`}.`);
  if (repos.length > 1) {
    throw new Error(`The Project ${project.title} has Issues in the Repos ${repos.join(", ")}. An agent works in one Repo, so start it from the line of the Project under one Repo on the board.`);
  }
  return { repo: repoNamed(config, repos[0]), assignment: { kind: "project", project, issues } };
}

async function assignmentOf(control: Control, target: Target): Promise<{ repo: Repo; assignment: Assignment }> {
  const { db, config } = control;
  if (target.kind === "pull_request") return pullRequestOf(control, target.reference);
  if (target.kind === "project") return projectOf(control, target);
  if (target.kind === "request") return { repo: repoNamed(config, target.repo), assignment: { kind: "request", request: target.text } };
  const issue = findIssue(db, target.reference, config.repos);
  if (issue.agent_id !== null) throw new Error(`The Issue ${issue.key} has the agent ${issue.agent_id} already.`);
  return { repo: repoNamed(config, issue.repo), assignment: { kind: "issue", issue } };
}

/** A part of a branch name: the lowercase letters and digits of the text, with a hyphen between words. */
function slug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function branchOf(assignment: Assignment, startedAt: number): string {
  // A request has no ID, and a Project can get a second agent for its new Issues, so the time of the start keeps their branches apart.
  // A PR that Lander follows gets no second agent, so its name is enough, and a start that failed uses its worktree again.
  switch (assignment.kind) {
    case "issue":
      return slug(assignment.issue.key);
    case "pull_request":
      return slug(`pr ${assignment.pull.github_repo} ${assignment.pull.number}`);
    case "request":
      return `${slug(assignment.request.slice(0, 40))}-${startedAt.toString(36)}`;
    case "project":
      return `${slug(assignment.project.title.slice(0, 40))}-${startedAt.toString(36)}`;
  }
}

/** The name of the Rex tab of the agent. A request and a PR get none, so Rex shows the title of the harness. */
function tabOf(assignment: Assignment): string | undefined {
  switch (assignment.kind) {
    case "issue":
      return tabNameOf({ kind: "issue", ...assignment.issue });
    case "project":
      return tabNameOf({ kind: "project", ...assignment.project });
    case "request":
    case "pull_request":
      return undefined;
  }
}

function newWorkOf(assignment: Assignment): NewWork[] {
  switch (assignment.kind) {
    case "issue":
      return [{ issue_id: assignment.issue.id, request: null }];
    case "request":
      return [{ issue_id: null, request: assignment.request }];
    case "pull_request": {
      const { pull, facts } = assignment;
      return [{ issue_id: null, request: `${pull.github_repo}#${pull.number} ${pull.title}`, follow: (db, workId, startedAt) => takeOver(db, workId, pull, facts, startedAt) }];
    }
    case "project":
      return assignment.issues.map(({ id }) => ({ issue_id: id, request: null }));
  }
}

/** The `Tab` of the harness contract in a row, and the `Agent` when the harness gave the session. The row holds the values that the adapter gave. */
export function agentOf(row: AgentRow): Tab | Agent {
  const tab = { block: row.block as RexBlockId, folder: row.folder };
  return row.session === null ? tab : { ...tab, session: row.session as SessionId };
}

/**
 * Calls `onContact` with each status of the agent, and then with lost when the statuses end. A status stream that fails ends with
 * lost too, and `onError` gets the error. The returned function stops the watch, and no contact comes after it. Its promise ends when
 * the statuses end.
 */
export function watchContact(adapter: HarnessAdapter, agent: Tab | Agent, onContact: (contact: Contact) => void, onError: (error: Error) => void): () => Promise<void> {
  let stopped = false;
  const statuses = adapter.status(agent)[Symbol.asyncIterator]();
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
  return async () => {
    stopped = true;
    await statuses.return?.().catch(onError);
  };
}

/**
 * Watches the contact of each agent of a list. `update` starts a watch for each new agent, for an agent in a new tab, and for a
 * agent whose harness gave its session, and it stops the watch of each agent that left the list. `onContact` gets each contact of an
 * agent, and `contacts` gives the last contact of each agent of the list. The promise of `stop` ends
 * when the statuses of each watch end.
 */
export function watchAgents(
  adapterFor: Control["adapterFor"],
  onContact: (row: AgentRow, contact: Contact) => void,
  onError: (error: Error) => void,
): { update(rows: readonly AgentRow[]): void; contacts(): ReadonlyMap<number, Contact>; stop(): Promise<void> } {
  type Watch = { block: string; session: string | null; contact: Contact | undefined; stop: () => Promise<void> };
  const watches = new Map<number, Watch>();
  const unwatch = (id: number) => {
    const stopped = watches.get(id)?.stop();
    watches.delete(id);
    return stopped;
  };
  return {
    update(rows) {
      for (const row of rows) {
        const last = watches.get(row.id);
        if (last?.block === row.block && last.session === row.session) continue;
        unwatch(row.id);
        // The watch of a tab whose harness gave its session goes on from the last contact of the tab, so the state of the agent stays shown.
        const watch: Watch = { block: row.block, session: row.session, contact: last?.block === row.block ? last.contact : undefined, stop: async () => undefined };
        watches.set(row.id, watch);
        watch.stop = watchContact(
          adapterFor(row.harness),
          agentOf(row),
          (contact) => {
            watch.contact = contact;
            onContact(row, contact);
          },
          onError,
        );
      }
      for (const id of watches.keys()) if (!rows.some((row) => row.id === id)) unwatch(id);
    },
    contacts: () => new Map([...watches].flatMap(([id, { contact }]) => (contact === undefined ? [] : [[id, contact]]))),
    async stop() {
      await Promise.all([...watches.keys()].map(unwatch));
    },
  };
}

/** A start of an agent: the question that Lander asks first when the start waits for the yes of the user, and the start. */
export type PreparedStart = { readonly question: string | undefined; start(): Promise<Launched> };

/**
 * Claims the Issues or the PR of the assignment for this process, and gives the release of the claim. A request has no claim. A claim
 * that another start holds, an Issue or PR that an agent has, or an Issue with a pending move throws the reason, so the start makes
 * nothing. A Project claims each of its Issues or none, so its start never runs with fewer Issues than its question counted.
 */
function claimOf({ db }: Control, assignment: Assignment): () => void {
  if (assignment.kind === "request") return () => undefined;
  if (assignment.kind === "pull_request") {
    const { pull } = assignment;
    const name = `${pull.github_repo}#${pull.number}`;
    const claim = claimTakeover(db, pull, process.pid, isAlive);
    if (claim.kind === "followed") throw new Error(`Lander follows ${name} already.`);
    if (claim.kind === "starting") throw new Error(`A takeover of ${name} is in progress. Try again when it ends.`);
    return () => releaseTakeover(db, pull, process.pid);
  }
  const issues = assignment.kind === "issue" ? [assignment.issue] : assignment.issues;
  const ids = issues.map(({ id }) => id);
  const claim = claimIssues(db, ids, process.pid, isAlive);
  if (claim.kind === "claimed") return () => releaseIssues(db, ids, process.pid);
  const key = issues.find(({ id }) => id === claim.issue_id)?.key;
  if (assignment.kind === "issue") {
    if (claim.kind === "taken") throw new Error(`The Issue ${key} has the agent ${claim.agent_id} already.`);
    throw new Error(claim.kind === "starting" ? `A start of ${key} is in progress. Try again when it ends.` : `The Issue ${key} moves to another Linear team. Start its agent after the move.`);
  }
  const reasons = { starting: `a start of ${key} is in progress`, moving: `the Issue ${key} moves to another Linear team` };
  const reason = claim.kind === "taken" ? `the Issue ${key} has the agent ${claim.agent_id} already` : reasons[claim.kind];
  throw new Error(`The Project ${assignment.project.title} did not start, because ${reason}. Try again: the start reads the Issues of the Project again.`);
}

/**
 * Prepares the start of an agent for the target. It reads the target one time, so the question and the start have the same Issues.
 * The caller asks the question before the start. For an Issue with an open blocker, the question names each open blocker. For a Project
 * whose Repo has the gate `start_project` "ask", the question states the count of Issues. It fails with the reason when the target cannot
 * start. The start first claims its Issues or its PR, so a second start of one of them at the same time fails with the reason and makes
 * nothing. Then it makes a worktree on a new branch, opens one Rex tab with the harness of the config, the first prompt, and the work
 * skill of the harness when the config names one, and then writes one `agent` row and one `work` row for each Issue or request, and for
 * a PR target the `pull_request` row of its change PR with the facts of its head. It removes its claim when it wrote the rows or failed.
 */
export async function prepareAgent(control: Control, target: Target): Promise<PreparedStart> {
  const { repo, assignment } = await assignmentOf(control, target);
  return {
    question: questionOf(control, repo, assignment),
    start: async () => {
      const release = claimOf(control, assignment);
      try {
        const name = branchOf(assignment, control.now());
        const place = { kind: "branch", name, branch: `${branchPrefixOf(control.config.agent, repo).prefix}${name}` } as const;
        return await launch(control, repo, place, (settings, support, { branch }) => ({
          skill: settings.work_skill,
          prompt: firstPrompt(repo.name, branch, assignment, support.subagents, settings, repo.rungs, gateOf(control.config.gates, repo, "end_agent")),
          subject: { kind: "work", work: newWorkOf(assignment), project_id: assignment.kind === "project" ? assignment.project.id : null },
          tabName: tabOf(assignment),
        }));
      } finally {
        release();
      }
    },
  };
}

/** The question before the start of the assignment, or undefined when it starts with no yes of the user. */
function questionOf({ db, config }: Control, repo: Repo, assignment: Assignment): string | undefined {
  if (assignment.kind === "issue") {
    const { key, id } = assignment.issue;
    const blockers = openBlockers(readIssueRows(db, id));
    return blockers.length === 0 ? undefined : `${key} is blocked by ${blockers.join(", ")}. Start an agent for ${key} anyway?`;
  }
  if (assignment.kind === "project" && gateOf(config.gates, repo, "start_project") === "ask") {
    return `Start one agent for ${issueCount(assignment.issues)} of ${assignment.project.title} in ${repo.name}?`;
  }
  return undefined;
}

/** The ways to focus and to close a Rex tab. A close of a tab that is gone succeeds. */
export type Tabs = { readonly focus: (block: RexBlockId) => Promise<void>; readonly close: (block: RexBlockId) => Promise<void> };

/** Where `goToAgent` went: the tab of the agent, or no tab, because the agent had no session and Lander removed it, with the text that tells the user. */
export type Arrival = { readonly kind: "tab"; readonly block: RexBlockId } | { readonly kind: "removed"; readonly text: string };

/**
 * Moves the focus to the tab of the agent for the user, and gives the tab. A lost agent resumes in a new tab first, with the history of its
 * session, as a resume that the user started.
 * The caller tells if the agent is lost, because a harness can give no status for a long time, for example while the program of the tab
 * has reported none, so a wait for a status can last until the program of the tab exits. A lost agent with no session has nothing to
 * resume: the process of its start stopped before the harness gave the session. So Lander closes its tab and removes its rows, and its
 * work can start again. A close that fails keeps the rows, so no tab stays with no agent, and the error gives the reason.
 */
export async function goToAgent(control: Control, row: AgentRow, lost: boolean, tabs: Tabs): Promise<Arrival> {
  const agent = agentOf(row);
  if (lost && !("session" in agent)) {
    await tabs.close(agent.block).catch((error: unknown) => {
      throw new Error(`Agent ${row.id} has no session, and Lander could not close its tab, so it keeps the agent. ${String(error)}`, { cause: error });
    });
    forgetAgent(control.db, row.id);
    return { kind: "removed", text: `Agent ${row.id} had no session, so Lander closed its tab and removed it. Its work can start again.` };
  }
  const block = lost ? (await resumeAgent(control, row, "user")).block : agent.block;
  await tabs.focus(block);
  return { kind: "tab", block };
}

/**
 * Resumes a lost agent in a new Rex tab in the Rex session of its Repo, with the history of its session, and moves the agent to that tab,
 * with the `agent_resume` row that names who started the resume. When another process resumed the agent first, the agent keeps that tab,
 * no row is written, and the error names the new tab of this resume, so that the user can close it.
 */
export async function resumeAgent(control: Control, row: AgentRow, startedBy: ResumeStarter): Promise<Agent> {
  const agent = agentOf(row);
  if (!("session" in agent)) throw new Error(`Agent ${row.id} has no session to resume, because its harness gave none.`);
  const { session, folder } = agent;
  // A Repo that left the config has no GitHub repository that Lander knows, so its Rex session has the name of the Repo.
  const repo = control.config.repos.find(({ name }) => name === row.repo) ?? { name: row.repo, github: [] };
  const launch = { command: control.config.harness[row.harness].command, folder, rexSession: rexSessionOf(repo), ...(row.tab_name === null ? {} : { tabName: row.tab_name }) };
  const resumed = await control.adapterFor(row.harness).resume(session, launch);
  if (!moveAgent(control.db, row.id, row.block, resumed, startedBy, control.now())) throw new Error(`Agent ${row.id} has a new tab already, or it ended during the resume. Close the second tab ${resumed.block}.`);
  return resumed;
}