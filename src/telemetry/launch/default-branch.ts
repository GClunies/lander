import type { AbsolutePath } from "../../core/config/user-file.ts";
import { quote } from "../../harness/command.ts";

/** The default branch of a Repo on GitHub, as the clone of the Repo names it, in the text of Lander. Each worktree of an agent starts there, and `lander end` compares a branch with it. */
export const originHead = "origin/HEAD";

/** The full ref of `originHead`, which Lander gives to git, so that a local branch or tag with the name `origin/HEAD` cannot take its place. */
export const originHeadRef = `refs/remotes/${originHead}`;

/** The command that sets `origin/HEAD` of the repo at the path to the default branch of GitHub. */
export function setHeadCommand(path: string): string {
  return `git -C ${quote(path)} remote set-head origin --auto`;
}

/** The result of a run of git: its exit code, its output with no newline at its end, and its error text. */
type Run = { readonly code: number; readonly stdout: string; readonly stderr: string };

/**
 * Runs the command with the arguments: `git`, which is the git of the PATH of Lander, the git that `lander doctor` finds on the PATH of
 * its environment, or `lockedGit` for a command that changes the repo. Only the newline at the end of the output goes, because a path
 * that git gives can end in a space.
 */
async function run(command: readonly string[], args: readonly string[]): Promise<Run> {
  const done = await Bun.$`${command} ${args}`.nothrow().quiet();
  return { code: done.exitCode, stdout: done.stdout.toString().replace(/\n$/, ""), stderr: done.stderr.toString().trim() };
}

/**
 * The git of the PATH of Lander under the lock of the Repo: `lockf` holds the lock of the kernel on the lock file while git runs. The
 * lock ends when git ends, and not before, also when Lander stops during the command. The lock file holds no data.
 */
export function lockedGit(lockFile: string): readonly string[] {
  return ["lockf", "-k", lockFile, "git"];
}

/** The ref of `origin/<branch>`. */
function remoteRef(branch: string): string {
  return `refs/remotes/origin/${branch}`;
}

/** The `origin/HEAD` of a clone: set to `origin/<branch>`, or not set. */
type OriginHead = { readonly kind: "set"; readonly branch: string } | { readonly kind: "unset" };

/** The `origin/HEAD` of the repo at the path, read with the git, with no fetch, or none when git reads no repo at the path. */
export async function originHeadOf(path: string, git = "git"): Promise<OriginHead | undefined> {
  const read = await run([git], ["-C", path, "symbolic-ref", "-q", originHeadRef]);
  // symbolic-ref exits with 1 for a ref that is missing or not symbolic, and with 128 when git reads no repo.
  if (read.code !== 0) return read.code === 1 ? { kind: "unset" } : undefined;
  const prefix = remoteRef("");
  return read.stdout.startsWith(prefix) ? { kind: "set", branch: read.stdout.slice(prefix.length) } : { kind: "unset" };
}

/**
 * Fetches the default branch from `origin` under the lock of the Repo, so `origin/HEAD` is the default branch on GitHub now. The ref spec
 * names `origin/<branch>`, so a `remote.origin.fetch` that names other branches cannot leave it old. A failed fetch throws with the error of git.
 */
export async function fetchDefaultBranch(path: string, branch: string, lockFile: string): Promise<void> {
  const fetched = await run(lockedGit(lockFile), ["-C", path, "fetch", "-q", "origin", `+refs/heads/${branch}:${remoteRef(branch)}`]);
  if (fetched.code !== 0) throw new Error(`git could not fetch ${branch} from origin in ${path}: ${fetched.stderr}`);
}

/**
 * The local default branch next to `origin/<branch>` as the last fetch left it: the count of commits that it lacks, the worktree that
 * has it checked out, as git gives its real path, or none, and the reason that Lander keeps it where it is, or none when Lander tries to
 * fast-forward it. Only a branch that is behind has a reason.
 */
export type DefaultBranchState = { readonly branch: string; readonly behind: number; readonly worktree: AbsolutePath | undefined; readonly keepReason: string | undefined };

/** The ref spec that moves the local default branch to `origin/<branch>`. A fetch refuses a move that is not a fast-forward, and a branch that a worktree has checked out or rebases. */
function localSpec(branch: string): string {
  return `${remoteRef(branch)}:refs/heads/${branch}`;
}

/**
 * Why Lander keeps the local default branch, which is behind and has no commit that is not on `origin/<branch>`: a worktree that has it
 * checked out has a change, also an untracked file, or the dry run of the fetch into a branch that no worktree has checked out fails,
 * for example in a rebase, with the error of git. The status takes no optional lock, so the read writes no index.
 */
async function readKeepReason(path: string, branch: string, worktree: AbsolutePath | undefined, git: string): Promise<string | undefined> {
  if (worktree === undefined) {
    const tried = await run([git], ["-C", path, "fetch", "-q", "--dry-run", ".", localSpec(branch)]);
    return tried.code === 0 ? undefined : tried.stderr;
  }
  const changes = await run([git], ["--no-optional-locks", "-C", worktree, "status", "--porcelain"]);
  if (changes.code !== 0) return changes.stderr;
  return changes.stdout === "" ? undefined : `The worktree ${worktree}, which has ${branch} checked out, has a change.`;
}

/**
 * The state of the local default branch of the repo at the path, read with the git, with no fetch and no change to the repo. Gives
 * none when git cannot compare the branch with `origin/<branch>`, for example because the local branch does not exist.
 */
export async function defaultBranchState(path: string, branch: string, git = "git"): Promise<DefaultBranchState | undefined> {
  const [counts, checkout] = await Promise.all([
    run([git], ["-C", path, "rev-list", "--left-right", "--count", `refs/heads/${branch}...${remoteRef(branch)}`]),
    run([git], ["-C", path, "for-each-ref", "--format=%(worktreepath)", `refs/heads/${branch}`]),
  ]);
  if (counts.code !== 0) return undefined;
  const [ahead = 0, behind = 0] = counts.stdout.split("\t").map(Number);
  const worktree = checkout.stdout === "" ? undefined : (checkout.stdout as AbsolutePath);
  if (behind === 0) return { branch, behind, worktree, keepReason: undefined };
  const keepReason = ahead > 0 ? `${branch} has ${ahead === 1 ? "1 commit that is" : `${ahead} commits that are`} not on origin/${branch}.` : await readKeepReason(path, branch, worktree, git);
  return { branch, behind, worktree, keepReason };
}

/**
 * Fast-forwards the local default branch to `origin/<branch>` under the lock of the Repo when `defaultBranchState` finds it behind with
 * no reason to keep it: with a fetch from the repo itself when no worktree has it checked out, or with `git merge --ff-only` in the
 * worktree that has it checked out, which overwrites no ignored file. A branch that is current, missing, or kept changes nothing, and a
 * move that git refuses leaves the branch where it is.
 */
export async function fastForward(path: string, branch: string, lockFile: string): Promise<void> {
  const state = await defaultBranchState(path, branch);
  if (state === undefined || state.behind === 0 || state.keepReason !== undefined) return;
  if (state.worktree === undefined) await run(lockedGit(lockFile), ["-C", path, "fetch", "-q", ".", localSpec(branch)]);
  else await run(lockedGit(lockFile), ["-C", state.worktree, "merge", "-q", "--ff-only", "--no-overwrite-ignore", remoteRef(branch)]);
}
