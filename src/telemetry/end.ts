import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { abandonedAgents, type AgentRow, endAgent, type EndingAgent, type EndResult, readAgentEnd, readEndingAgent, recordCleanup, sharerOf } from "../core/agent.ts";
import type { AbsolutePath } from "../core/config/user-file.ts";
import type { RexBlockId } from "../harness/contract.ts";
import type { Control, Tabs } from "./agent.ts";
import { isQuiet, type Notification } from "./notify.ts";

/** The end by hand of an agent: the question that names what the end does and keeps, and the end, which gives the text of its result. */
export type PreparedEnd = { readonly question: string; readonly end: () => Promise<string> };

/** The commits of a branch that are not on the default branch: each one as its short hash and its subject, newest first, or the reason that git gave no answer. */
type Unmerged = { readonly kind: "read"; readonly commits: readonly string[] } | { readonly kind: "unread"; readonly reason: string };

/** The default branch of a Repo, as the clone of the Repo names it. */
const defaultBranch = "origin/HEAD";

/** At most this many commits show by name, so a long branch keeps the question short. */
const shownCommits = 5;

/** The tries of an end whose agent a resume moved to a new tab. Telemetry resumes an agent one time, so the second try finds its last tab. */
const endTries = 3;

/** The Issues of the agent by their keys, for example "#14", or "#14, #15, and #16". */
function keysOf({ issues }: EndingAgent): string {
  const keys = issues.map(({ key }) => key);
  return keys.length < 3 ? keys.join(" and ") : `${keys.slice(0, -1).join(", ")}, and ${keys.at(-1)}`;
}

/** The commits of the work of the agent that are not on the default branch: its branch, or the HEAD of its worktree with no branch. */
async function commitsOf({ folder, branch }: EndingAgent): Promise<Unmerged> {
  if (folder === null) return { kind: "unread", reason: "the agent has no worktree" };
  return unmergedCommits(folder, branch ?? "HEAD");
}

async function unmergedCommits(folder: AbsolutePath, ref: string): Promise<Unmerged> {
  const read = await Bun.$`git -C ${folder} log --format=${"%h %s"} ${ref} --not ${defaultBranch} --`.nothrow().quiet();
  if (read.exitCode !== 0) return { kind: "unread", reason: read.stderr.toString().trim() };
  return { kind: "read", commits: read.stdout.toString().split("\n").filter((line) => line !== "") };
}

/** Where the work of the agent stays, and the commits there that are not on the default branch, by name up to `shownCommits`. */
function keptText(agent: EndingAgent, unmerged: Unmerged): string {
  const place = agent.branch === null ? `its worktree ${agent.folder}` : `its branch ${agent.branch} in ${agent.folder}`;
  if (unmerged.kind === "unread") return `Lander keeps ${place}, and git could not read its commits: ${unmerged.reason}.`;
  const { commits } = unmerged;
  if (commits.length === 0) return `Lander keeps ${place}, which has no commit that is not on ${defaultBranch}.`;
  const more = commits.length > shownCommits ? `; and ${commits.length - shownCommits} more` : "";
  const count = commits.length === 1 ? "1 commit" : `${commits.length} commits`;
  return `Lander keeps ${place}, which has ${count} that ${commits.length === 1 ? "is" : "are"} not on ${defaultBranch}: ${commits.slice(0, shownCommits).join("; ")}${more}.`;
}

/**
 * Ends the agent: it closes the Rex tab that the agent has now, which ends the session of the harness, and then writes the end and removes
 * the rows of the agent. A close that fails keeps the rows, so no tab runs with no line on the board, and the error gives the reason. When a
 * resume opened a new tab of the agent after the close, the end closes that tab too. An agent from before migration 4 has no tab to close.
 */
async function end(control: Control, id: number, byHand: boolean, close: Tabs["close"]): Promise<Exclude<EndResult, "moved">> {
  for (let tries = 1; ; tries += 1) {
    const agent = readEndingAgent(control.db, id);
    if (agent === undefined) return "gone";
    if (agent.block !== null) {
      await close(agent.block as RexBlockId).catch((error: unknown) => {
        throw new Error(`Lander could not close the tab of agent ${id}, so it keeps the agent. ${String(error)}`, { cause: error });
      });
    }
    const result = endAgent(control.db, id, agent.block, byHand, control.now());
    if (result !== "moved") return result;
    if (tries === endTries) throw new Error(`Agent ${id} moved to a new tab ${endTries} times during its end, so Lander keeps the agent.`);
  }
}

/**
 * The end by hand of the agent with the ID: the question names its Issues, its tab, and the commits of its work that are not on the default
 * branch, so that the user loses no work by surprise. The end keeps the worktree and the branch, and its text names the commits again. It
 * throws when no agent of Issues has the ID.
 */
export async function prepareEnd(control: Control, agentId: number, close: Tabs["close"]): Promise<PreparedEnd> {
  if (readAgentEnd(control.db, agentId) !== undefined) throw new Error(`Agent ${agentId} ended already.`);
  const agent = readEndingAgent(control.db, agentId);
  if (agent === undefined) throw new Error(`Agent ${agentId} runs on no Issue, so Lander cannot end it.`);
  const asked = keptText(agent, await commitsOf(agent));
  return {
    question: `End agent ${agent.id} of ${keysOf(agent)}? Lander closes its Rex tab, which ends its session. ${asked}`,
    end: async () => {
      if ((await end(control, agent.id, true, close)) === "gone") return `Agent ${agent.id} ended already.`;
      return `Ended agent ${agent.id} of ${keysOf(agent)}. ${keptText(agent, await commitsOf(agent))}`;
    },
  };
}

/** Why the agent ended by itself: how each of its Issues left its Tracker. */
function reasonText(agent: EndingAgent): string {
  const left = agent.issues.map(({ key, gone }) => `${key} ${gone === "deleted" ? "was deleted" : "closed"}`);
  return `${left.join(", ")} with no PR of the agent`;
}

/**
 * Ends each agent of the Repos whose Issues each closed or were deleted in the Tracker with no PR of the agent, because nothing of theirs
 * climbs the rungs. A poll whose read of Issues or of PRs failed ends no agent, because a PR that closed an Issue can be one that the poll did
 * not read. Each end writes one line to the log, and sends one notification with the reason and the commits that Lander keeps, unless the
 * channel is "none" or the time is in the quiet time. An end that fails keeps the agent, gives a warning, and the next poll tries again.
 * Each call reads the rows again, so it is idempotent.
 */
export async function endAbandonedAgents(
  control: Control,
  readFailed: boolean,
  close: Tabs["close"],
  notify: (notification: Notification) => Promise<void>,
  warn: (message: string) => void,
): Promise<void> {
  if (readFailed) return;
  for (const agent of abandonedAgents(control.db, control.config.repos)) {
    try {
      if ((await end(control, agent.id, false, close)) === "gone") continue;
      const message = `${reasonText(agent)}. Lander closed its Rex tab. ${keptText(agent, await commitsOf(agent))}`;
      console.log(`Agent ${agent.id} ended: ${message}`);
      if (!isQuiet(control.config.notifications.quiet_time, control.now())) {
        notify({ title: `Lander: agent ${agent.id} ended`, message }).catch((error: unknown) => warn(`The notification of agent ${agent.id} failed. ${String(error)}`));
      }
    } catch (error) {
      warn(`Lander could not end agent ${agent.id}, and the next poll tries again. ${String(error)}`);
    }
  }
}

/** Runs git with the arguments, and gives its output with no newline at the end. A git that fails throws its error. */
async function git(args: readonly string[]): Promise<string> {
  const run = await Bun.$`git ${args}`.nothrow().quiet();
  if (run.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${run.stderr.toString().trim()}`);
  return run.stdout.toString().trim();
}

/**
 * Cleans up an agent that ended and keeps its rows, after its turn ended: it closes its Rex tab, runs `git worktree remove --force` on its
 * worktree, which removes untracked, modified, and ignored files too, and runs `git branch -D` on the branch that the worktree had checked out,
 * whatever its name and also when git counts it as unmerged, for example after a squash merge. A worktree at a detached HEAD deletes no branch.
 * A tab or a worktree that is gone is no error. Then it writes the time of the cleanup, so the cleanup runs one time, and gives the line for
 * the log. Lander deletes no remote branch, because GitHub deletes the head branch of a merged PR.
 */
export async function cleanUp(db: Database, row: AgentRow, close: Tabs["close"], now: () => number): Promise<string> {
  await close(row.block as RexBlockId);
  const done = ["closed its Rex tab"];
  const sharer = sharerOf(db, row.id, row.folder);
  if (sharer !== undefined) done.push(`kept its worktree ${row.folder} and its branch, because agent ${sharer} runs in them`);
  else if (existsSync(row.folder)) {
    // The full ref names the branch also when a tag has its name, where --short gives heads/<name>. symbolic-ref exits with 1 and no
    // error at a detached HEAD, which has no branch.
    const head = await Bun.$`git -C ${row.folder} symbolic-ref -q HEAD`.nothrow().quiet();
    const branch = head.exitCode === 0 ? head.stdout.toString().trim().replace(/^refs\/heads\//, "") : undefined;
    if (branch === undefined && head.exitCode !== 1) throw new Error(`git could not read the HEAD of ${row.folder}: ${head.stderr.toString().trim()}`);
    const common = await git(["-C", row.folder, "rev-parse", "--path-format=absolute", "--git-common-dir"]);
    await git(["-C", row.folder, "worktree", "remove", "--force", row.folder]);
    done.push(`removed its worktree ${row.folder}`);
    if (branch !== undefined) {
      await git([`--git-dir=${common}`, "branch", "-D", "--", branch]);
      done.push(`deleted its branch ${branch}`);
    }
  }
  recordCleanup(db, row.id, now());
  return `Lander cleaned up agent ${row.id}, which ended: it ${new Intl.ListFormat("en").format(done)}.`;
}
