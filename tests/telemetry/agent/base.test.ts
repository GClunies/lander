import { expect, test } from "bun:test";
import { appendFileSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dataFolder } from "../../../src/core/database.ts";
import { commitOnOrigin, gitAuthor, madeIn, scene, startAgent } from "../scene.ts";

// Each worktree of an agent starts from the default branch as it is on GitHub now, `origin/HEAD` after a fetch, and not from the HEAD
// of the Repo. The fast-forward of the local default branch never stops a start.

const issue14 = { kind: "issue", reference: "#14" } as const;

/**
 * The scene after `prepare`, with one commit on `main` of its remote that the Repo did not fetch yet, as after a merge on GitHub, which
 * writes `files`. `merged` is the hash of that commit, `first` is the HEAD of the Repo, `at` gives the commit of a ref, and `folder` is
 * the worktree of #14.
 */
async function behind(prepare: (repo: string) => Promise<unknown> = async () => undefined, files: Readonly<Record<string, string>> = {}) {
  const world = await scene();
  await prepare(world.repo);
  const merged = await commitOnOrigin(world.origin, "Merge PR 12", files);
  const at = async (ref: string, folder = world.repo) => (await Bun.$`git -C ${folder} rev-parse ${ref}`.text()).trim();
  const folder = join(dataFolder(world.home), "worktrees", "data", "14");
  return { ...world, merged, folder, at, first: await at("HEAD") };
}

/** The file of the Repo that a test changes, ignores, or leaves untracked. */
const notes = (repo: string) => join(repo, "notes.md");

/** Commits `notes.md` with the text on `main` of the Repo and of its remote. */
async function trackNotes(repo: string, text: string): Promise<void> {
  writeFileSync(notes(repo), text);
  await Bun.$`git -C ${repo} add notes.md && git -C ${repo} ${gitAuthor} commit -q -m notes && git -C ${repo} push -q origin main`;
}

test("a start makes its branch at the commit of main on the remote, with no upstream, and moves main of a clean checkout there too, with its files", async () => {
  const { repo, control, merged, folder, at, first } = await behind((repo) => trackNotes(repo, "one\n"), { "notes.md": "merged\n" });
  expect(first).not.toBe(merged);
  await startAgent(control, issue14);
  expect({ branch: await at("lander/14"), worktree: await at("HEAD", folder), main: await at("main") }).toEqual({ branch: merged, worktree: merged, main: merged });
  expect(readFileSync(notes(repo), "utf8")).toBe("merged\n");
  expect((await Bun.$`git -C ${repo} config --get branch.lander/14.merge`.nothrow().quiet()).exitCode).toBe(1);
});

test("a start leaves main where it is when its checkout has an untracked file", async () => {
  const { control, merged, at, first } = await behind(async (repo) => writeFileSync(notes(repo), "draft\n"));
  await startAgent(control, issue14);
  expect({ main: await at("main"), branch: await at("lander/14") }).toEqual({ main: first, branch: merged });
});

test("a start never overwrites an ignored file of the checkout that the commit of the remote adds", async () => {
  const { repo, control, merged, at } = await behind(async (repo) => {
    appendFileSync(join(repo, ".git", "info", "exclude"), "notes.md\n");
    writeFileSync(notes(repo), "local\n");
  }, { "notes.md": "merged\n" });
  await startAgent(control, issue14);
  expect({ notes: readFileSync(notes(repo), "utf8"), branch: await at("lander/14") }).toEqual({ notes: "local\n", branch: merged });
});

test("a start with main at the commit of the remote changes nothing in the checkout, so ORIG_HEAD stays", async () => {
  const { repo, control } = await scene();
  const orphan = (await Bun.$`git -C ${repo} ${gitAuthor} commit-tree ${"HEAD^{tree}"} -m orphan`.text()).trim();
  await Bun.$`git -C ${repo} update-ref ORIG_HEAD ${orphan}`;
  await startAgent(control, issue14);
  expect((await Bun.$`git -C ${repo} rev-parse ORIG_HEAD`.text()).trim()).toBe(orphan);
});

test("a start whose fetch fails stops with the error of git, before any branch, worktree, tab, or row exists", async () => {
  const { repo, origin, db, starts, openTabs, control } = await scene();
  renameSync(origin, `${origin}.moved`);
  const failed = await startAgent(control, issue14).then(
    () => "started",
    (error: Error) => error.message,
  );
  expect(failed).toStartWith(`git could not fetch main from origin in ${repo}: fatal: '${origin}' does not appear to be a git repository`);
  expect({ starts, tabs: openTabs(), made: await madeIn(repo), agents: db.query("SELECT id FROM agent").all(), work: db.query("SELECT id FROM work").all() }).toEqual({
    starts: [],
    tabs: [],
    made: { worktrees: 0, branches: [] },
    agents: [],
    work: [],
  });
});

test("a start moves main that no worktree has checked out to the commit of the remote, and leaves the HEAD of the Repo", async () => {
  const { control, merged, at, first } = await behind((repo) => Bun.$`git -C ${repo} checkout -q --detach`);
  await startAgent(control, issue14);
  expect({ main: await at("main"), head: await at("HEAD"), branch: await at("lander/14") }).toEqual({ main: merged, head: first, branch: merged });
});

test("a start leaves main where it is when its checkout has a change to a tracked file, and keeps the change", async () => {
  const { repo, control, merged, at, first } = await behind(async (repo) => {
    await trackNotes(repo, "one\n");
    writeFileSync(notes(repo), "two\n");
  });
  await startAgent(control, issue14);
  expect({ main: await at("main"), branch: await at("lander/14"), notes: readFileSync(notes(repo), "utf8") }).toEqual({ main: first, branch: merged, notes: "two\n" });
});

test("a start leaves main where it is when main has a commit that is not on the remote", async () => {
  const { control, merged, at, first } = await behind((repo) => Bun.$`git -C ${repo} ${gitAuthor} commit -q --allow-empty -m ${"Local work"}`);
  await startAgent(control, issue14);
  expect({ main: await at("main"), branch: await at("lander/14") }).toEqual({ main: first, branch: merged });
});

test("a start leaves main where it is while a rebase of main is in progress", async () => {
  // The rebase stops at its first exec, so main stays in the rebase.
  const { control, merged, at, first } = await behind((repo) => Bun.$`git -C ${repo} ${gitAuthor} rebase -q --root --exec false`.nothrow().quiet());
  const before = await at("main");
  await startAgent(control, issue14);
  expect({ main: await at("main"), branch: await at("lander/14"), head: await at("HEAD") }).toEqual({ main: before, branch: merged, head: first });
});
