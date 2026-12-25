import type { RepoEntry } from "../../core/config/user-file.ts";
import { quote } from "../../harness/command.ts";
import { type DefaultBranchState, defaultBranchState, originHeadOf, setHeadCommand } from "../launch/default-branch.ts";
import type { Fault, Note } from "./doctor.ts";

/** The `origin/HEAD` of each Repo that the git of the PATH reads, with no fetch, with that git. A Repo that it cannot read has none. */
async function originHeads(repos: readonly RepoEntry[], PATH: string) {
  const git = Bun.which("git", { PATH });
  if (git === null) return [];
  const read = await Promise.all(repos.map(async (repo) => ({ repo, git, head: await originHeadOf(repo.path, git) })));
  return read.flatMap(({ head, ...rest }) => (head === undefined ? [] : [{ ...rest, head }]));
}

/** The fault of each Repo whose clone has no `origin/HEAD`, where each worktree of an agent starts. */
export async function originHeadFaults(repos: readonly RepoEntry[], PATH: string): Promise<Fault[]> {
  return (await originHeads(repos, PATH)).flatMap(({ repo, head }) =>
    head.kind === "unset" ? [{ fault: `The Repo ${repo.name} has no origin/HEAD, so Lander cannot tell where the worktree of an agent starts.`, repair: setHeadCommand(repo.path) }] : [],
  );
}

/** The note of a local default branch that is behind `origin/<branch>`, with the reason that Lander keeps it, or else that a start tries to fast-forward it. */
function behindNote(repo: RepoEntry, { branch, behind, worktree, keepReason }: DefaultBranchState): Note {
  const reason = keepReason === undefined ? "Lander tries to fast-forward it at the next start of an agent." : `Lander does not fast-forward it. ${keepReason}`;
  return {
    note: `The branch ${branch} of the Repo ${repo.name} is ${behind} ${behind === 1 ? "commit" : "commits"} behind origin/${branch}. ${reason}`,
    check: `git -C ${quote(repo.path)} log --oneline ${quote(`${branch}..origin/${branch}`)}`,
    repair:
      worktree === undefined ? `git -C ${quote(repo.path)} fetch origin ${quote(`${branch}:${branch}`)}` : `git -C ${quote(worktree)} pull --ff-only --no-rebase origin ${quote(branch)}`,
  };
}

/**
 * The note of each Repo whose local default branch is behind `origin/<branch>` as the last fetch left it, read with no fetch and no
 * change to the repo: the pull in the worktree that has the branch checked out, or else the fetch into the branch, repairs it. The note
 * is no fault, because a start begins at `origin/HEAD` all the same.
 */
export async function behindNotes(repos: readonly RepoEntry[], PATH: string): Promise<Note[]> {
  const heads = await originHeads(repos, PATH);
  const states = await Promise.all(heads.map(async ({ repo, git, head }) => ({ repo, state: head.kind === "set" ? await defaultBranchState(repo.path, head.branch, git) : undefined })));
  return states.flatMap(({ repo, state }) => (state === undefined || state.behind === 0 ? [] : [behindNote(repo, state)]));
}
