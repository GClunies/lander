import { existsSync } from "node:fs";
import { mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { AbsolutePath, RepoEntry } from "../../core/config/user-file.ts";
import { dataFolder } from "../../core/database.ts";
import { fastForward, fetchDefaultBranch, lockedGit, originHead, originHeadOf, originHeadRef, setHeadCommand } from "./default-branch.ts";

/** The folder of the tab of an agent: a new worktree on the branch `lander/<name>`, or a new worktree at `origin/HEAD` with no branch. */
export type Place = { readonly kind: "branch"; readonly name: string } | { readonly kind: "detached"; readonly name: string };

/** The new branch of a worktree on a branch. */
export function branchName(place: Extract<Place, { kind: "branch" }>): string {
  return `lander/${place.name}`;
}

/** The folder of the worktrees of the agents in the data folder: `<repo>/<place>` for each worktree, and `<repo>.lock` for each Repo. */
export function worktreesFolder(home: string): string {
  return join(dataFolder(home), "worktrees");
}

/**
 * The worktree of an agent in the data folder. The start fetches the default branch from `origin`, tries to fast-forward the local default
 * branch, and then makes the worktree from `origin/HEAD`, so it starts from the default branch on GitHub now, whatever the HEAD of the Repo.
 * A failed fetch stops the start with the error of git, before the worktree and its branch exist. A fast-forward that would lose work, or
 * that git refuses, stops nothing. The new branch tracks no branch, so a push of the agent goes to a branch of its own name.
 *
 * `git worktree add` reads the folder of each other worktree of the repo, and it fails when another add writes one at the same time, and
 * two fetches in one repo fail on the lock of a ref. So each git command of a start that changes the repo holds the lock of its Repo,
 * also when the board, `lander start`, and `lander review` start agents at the same time. Git refuses each move that is not safe by
 * itself, so no lock spans two commands.
 */
export async function addWorktree(home: string, repo: RepoEntry, place: Place): Promise<AbsolutePath> {
  const worktrees = worktreesFolder(home);
  const folder = join(worktrees, repo.name, place.name) as AbsolutePath;
  // A start that failed after this step left the worktree, so the next start of the same Issue or request uses it again.
  if (existsSync(folder)) return folder;
  await mkdir(worktrees, { recursive: true });
  const lockFile = join(worktrees, `${repo.name}.lock`);
  const head = await originHeadOf(repo.path);
  if (head?.kind !== "set") throw new Error(`The Repo ${repo.name} has no ${originHead}. Repair: ${setHeadCommand(repo.path)}`);
  await fetchDefaultBranch(repo.path, head.branch, lockFile);
  await fastForward(repo.path, head.branch, lockFile);
  const options = place.kind === "branch" ? ["--no-track", "-b", branchName(place)] : ["--detach"];
  const made = await Bun.$`${lockedGit(lockFile)} -C ${repo.path} worktree add -q ${options} ${folder} ${originHeadRef}`.nothrow().quiet();
  if (made.exitCode !== 0) throw new Error(`git could not make the worktree ${folder}: ${made.stderr.toString().trim()}`);
  return folder;
}

async function folderNames(folder: string): Promise<string[]> {
  return (await readdir(folder, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map(({ name }) => name);
}

/** The count of the worktrees of the agents: each folder `<repo>/<place>` in the worktrees folder, or 0 before the first start. */
export async function worktreeCount(home: string): Promise<number> {
  const worktrees = worktreesFolder(home);
  if (!existsSync(worktrees)) return 0;
  const counts = await Promise.all((await folderNames(worktrees)).map(async (repo) => (await folderNames(join(worktrees, repo))).length));
  return counts.reduce((sum, count) => sum + count, 0);
}

/** The count of the branches `lander/*` of the repo at the path, with the git that the PATH finds, or none when that git cannot read the repo. */
export async function landerBranchCount(path: string, PATH: string): Promise<number | undefined> {
  const git = Bun.which("git", { PATH });
  if (git === null) return undefined;
  const run = Bun.spawn([git, "-C", path, "for-each-ref", "--format=%(refname)", "refs/heads/lander/"], { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
  const [refs, code] = await Promise.all([run.stdout.text(), run.exited]);
  return code === 0 ? refs.split("\n").filter((ref) => ref !== "").length : undefined;
}
