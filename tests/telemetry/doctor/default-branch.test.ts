import { expect, test } from "bun:test";
import { readFileSync, realpathSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { loadUserConfig, userConfigFile } from "../../../src/core/config/load.ts";
import { agentFaults, doctorFindings } from "../../../src/telemetry/doctor/doctor.ts";
import { commitOnOrigin, gitAuthor, repoWithOrigin } from "../scene.ts";
import { fakeMac } from "../fake-mac.ts";

type Mac = ReturnType<typeof fakeMac>;

/**
 * Gives the fake Mac telemetry and the git of this Mac on its PATH, and makes its Repo a clone with `origin/HEAD` whose `main` tracks
 * `origin/main` and holds the `.lander.toml` of the Repo, as a clone of GitHub has. Gives the path of the remote.
 */
async function cloneOn(mac: Mac): Promise<string> {
  mac.telemetry();
  mac.program("git", `exec '${Bun.which("git")}' "$@"`);
  const origin = await repoWithOrigin(mac.repo);
  await Bun.$`git -C ${mac.repo} add .lander.toml`;
  await Bun.$`git -C ${mac.repo} ${gitAuthor} commit -q -m config`;
  await Bun.$`git -C ${mac.repo} push -q -u origin main`;
  return origin;
}

/** The note of the worktrees of the fake Mac with git on its PATH and no worktree. */
function worktreeNote(mac: Mac) {
  return { note: `The folder ${mac.worktrees} holds 0 worktrees and the Repo repo has 0 lander/* branches.`, check: mac.noWorktreeNote.check };
}

/** The note of `main` of the Repo of the fake Mac, `count` commits behind `origin/main`, with the reason and the repair. */
function behind(mac: Mac, count: string, reason: string, repair: string) {
  return { note: `The branch main of the Repo repo is ${count} behind origin/main. ${reason}`, check: `git -C '${mac.repo}' log --oneline 'main..origin/main'`, repair };
}

test("a Repo whose clone has no origin/HEAD is a fault of lander doctor and of an agent start, and its repair sets origin/HEAD", async () => {
  using mac = fakeMac();
  await cloneOn(mac);
  await Bun.$`git -C ${mac.repo} remote set-head origin -d`;
  const noOriginHead = {
    fault: "The Repo repo has no origin/HEAD, so Lander cannot tell where the worktree of an agent starts.",
    repair: `git -C '${mac.repo}' remote set-head origin --auto`,
  };
  const config = await loadUserConfig(userConfigFile(mac.home));
  expect(await doctorFindings(mac.env)).toEqual({ faults: [noOriginHead], notes: [worktreeNote(mac)] });
  expect(await agentFaults(config, config.repos[0]!, mac.env)).toEqual([noOriginHead]);

  await Bun.$`sh -c ${noOriginHead.repair}`.quiet();
  expect(await doctorFindings(mac.env)).toEqual({ faults: [], notes: [worktreeNote(mac)] });
  expect(await agentFaults(config, config.repos[0]!, mac.env)).toEqual([]);
});

test("lander doctor notes a main that is behind origin/main in a worktree with a change, with no fetch and no fault, and the pull of its repair moves main to origin/main", async () => {
  using mac = fakeMac();
  const origin = await cloneOn(mac);
  // main tracks another branch of origin, so only the remote and the branch that the repair names pull origin/main.
  await Bun.$`git -C ${origin} branch other main`;
  await commitOnOrigin(origin, "one");
  await commitOnOrigin(origin, "two");
  // The doctor reads origin/main as the last fetch left it.
  expect(await doctorFindings(mac.env)).toEqual({ faults: [], notes: [worktreeNote(mac)] });
  await Bun.$`git -C ${mac.repo} fetch -q origin && git -C ${mac.repo} branch -q -u origin/other main`;
  mac.write(join(mac.repo, ".lander.toml"), "rungs = []\n\n");
  const worktree = realpathSync(mac.repo);
  const note = behind(mac, "2 commits", `Lander does not fast-forward it. The worktree ${worktree}, which has main checked out, has a change.`, `git -C '${worktree}' pull --ff-only --no-rebase origin 'main'`);
  expect(await doctorFindings(mac.env)).toEqual({ faults: [], notes: [note, worktreeNote(mac)] });

  await Bun.$`sh -c ${note.repair}`.quiet();
  const at = async (ref: string) => (await Bun.$`git -C ${mac.repo} rev-parse ${ref}`.text()).trim();
  expect(await at("main")).toBe(await at("origin/main"));
  expect(await doctorFindings(mac.env)).toEqual({ faults: [], notes: [worktreeNote(mac)] });
});

test("lander doctor notes a main of a clean checkout that is behind origin/main and that Lander tries to fast-forward at the next start, and its read writes no index", async () => {
  using mac = fakeMac();
  const origin = await cloneOn(mac);
  await commitOnOrigin(origin, "one");
  await Bun.$`git -C ${mac.repo} fetch -q origin`;
  // A new time of a tracked file makes a status of git write the index, unless the status takes no optional lock.
  const later = new Date(Date.now() + 60_000);
  utimesSync(join(mac.repo, ".lander.toml"), later, later);
  const index = () => readFileSync(join(mac.repo, ".git", "index"));
  const before = index();
  const worktree = realpathSync(mac.repo);
  expect(await doctorFindings(mac.env)).toEqual({
    faults: [],
    notes: [behind(mac, "1 commit", "Lander tries to fast-forward it at the next start of an agent.", `git -C '${worktree}' pull --ff-only --no-rebase origin 'main'`), worktreeNote(mac)],
  });
  expect(index().equals(before)).toBe(true);
});

test("lander doctor notes a main that is behind origin/main and has a commit that is not on origin/main", async () => {
  using mac = fakeMac();
  const origin = await cloneOn(mac);
  await Bun.$`git -C ${mac.repo} ${gitAuthor} commit -q --allow-empty -m local`;
  await commitOnOrigin(origin, "one");
  await Bun.$`git -C ${mac.repo} fetch -q origin`;
  const worktree = realpathSync(mac.repo);
  expect(await doctorFindings(mac.env)).toEqual({
    faults: [],
    notes: [behind(mac, "1 commit", "Lander does not fast-forward it. main has 1 commit that is not on origin/main.", `git -C '${worktree}' pull --ff-only --no-rebase origin 'main'`), worktreeNote(mac)],
  });
});

test("lander doctor notes a main that no worktree has checked out and that Lander tries to fast-forward at the next start, and the fetch of its repair ends the note", async () => {
  using mac = fakeMac();
  const origin = await cloneOn(mac);
  await Bun.$`git -C ${mac.repo} switch -q -c work`;
  await commitOnOrigin(origin, "one");
  await Bun.$`git -C ${mac.repo} fetch -q origin`;
  const note = behind(mac, "1 commit", "Lander tries to fast-forward it at the next start of an agent.", `git -C '${mac.repo}' fetch origin 'main:main'`);
  expect(await doctorFindings(mac.env)).toEqual({ faults: [], notes: [note, worktreeNote(mac)] });

  await Bun.$`sh -c ${note.repair}`.quiet();
  expect(await doctorFindings(mac.env)).toEqual({ faults: [], notes: [worktreeNote(mac)] });
});
