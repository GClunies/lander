import { expect, setDefaultTimeout, test } from "bun:test";
import * as fc from "fast-check";
import { join } from "node:path";
import { bumpOf, nextVersion, type Commit, type Version } from "../../scripts/release.ts";
import { scratchFolder } from "../scratch.ts";

const script = `${import.meta.dir}/../../scripts/release.ts`;

// A test of a scratch repo runs git up to 15 times, which takes more than the default 5 seconds on a busy machine.
setDefaultTimeout(30_000);

const binaryPaths = ["src/core/stage.ts", "skills/lander/SKILL.md", "GLOSSARY.md", "bun.lock", "scripts/build.ts"];
const otherPaths = ["README.md", "docs/brief.md", "tests/core/stage.test.ts", ".github/workflows/ci.yml"];

const title = fc
  .tuple(fc.constantFrom("feat", "fix", "docs", "chore"), fc.boolean())
  .map(([type, breaking]) => `${type}(core)${breaking ? "!" : ""}: change the stage`);
const message = fc
  .tuple(fc.oneof(title, fc.constant("Scaffold the repo")), fc.constantFrom("", "\n\nKeep the stage pure.\n", "\n\nBREAKING CHANGE: the stage moves.\n"))
  .map(([head, body]) => head + body);
const commit = (paths: string[]): fc.Arbitrary<Commit> =>
  fc.record({ message, paths: fc.subarray(paths) });
const anyCommit = commit([...binaryPaths, ...otherPaths]);
const version: fc.Arbitrary<Version> = fc.tuple(fc.nat(20), fc.nat(20), fc.nat(20));
const base = fc.option(version, { nil: undefined });

const order = (a: Version, b: Version) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

test.each([
  ["feat(board): draw the board", "minor"],
  ["feat(board)!: draw the board", "major"],
  ["fix(board): draw the board\n\nBREAKING-CHANGE: the board moves.\n", "major"],
  ["Scaffold the repo", "patch"],
  ["Scaffold the repo\n\nBREAKING CHANGE: the board moves.\n", "major"],
  ["docs(board): tell how the board draws\n\nThe docs say BREAKING CHANGE: only at the start of a line.\n", "patch"],
] as const)("gives the commit %p the bump %p", (text, bump) => {
  expect(bumpOf({ message: text, paths: ["src/board/view.tsx"] })).toBe(bump);
});

test("gives no version when no commit changes a file that the binary comes from", () => {
  fc.assert(fc.property(base, fc.array(commit(otherPaths)), (from, commits) => expect(nextVersion(from, commits)).toBeUndefined()));
});

test("gives 0.1.0 as the first release", () => {
  fc.assert(
    fc.property(fc.array(anyCommit), (commits) => {
      fc.pre(commits.some((one) => bumpOf(one) !== undefined));
      expect(nextVersion(undefined, commits)).toEqual([0, 1, 0]);
    }),
  );
});

test("gives a version after the base, with the largest bump of the commits", () => {
  fc.assert(
    fc.property(version, fc.array(anyCommit), ([major, minor, patch], commits) => {
      const next = nextVersion([major, minor, patch], commits);
      const bumps = commits.map(bumpOf);
      if (next === undefined) return expect(bumps.every((bump) => bump === undefined)).toBe(true);
      expect(order(next, [major, minor, patch])).toBeGreaterThan(0);
      if (bumps.includes("major")) expect(next).toEqual([major + 1, 0, 0]);
      else if (bumps.includes("minor")) expect(next).toEqual([major, minor + 1, 0]);
      else expect(next).toEqual([major, minor, patch + 1]);
    }),
  );
});

test("gives the same version for the commits in any order", () => {
  fc.assert(
    fc.property(base, fc.array(anyCommit).chain((commits) => fc.tuple(fc.constant(commits), fc.shuffledSubarray(commits, { minLength: commits.length }))), (from, [commits, shuffled]) =>
      expect(nextVersion(from, shuffled)).toEqual(nextVersion(from, commits)),
    ),
  );
});

test("never gives a lower version for one more commit", () => {
  fc.assert(
    fc.property(version, fc.array(anyCommit), anyCommit, (from, commits, extra) => {
      const before = nextVersion(from, commits);
      const after = nextVersion(from, [...commits, extra]);
      if (before !== undefined) expect(after !== undefined && order(after, before) >= 0).toBe(true);
    }),
  );
});

/** A git repo in a scratch folder. Each commit writes its files and commits them with its message. */
function repo() {
  const root = scratchFolder("lander-release-");
  const git = (...args: string[]) => {
    const run = Bun.spawnSync(["git", "-c", "user.name=Lander", "-c", "user.email=lander@example.com", "-c", "commit.gpgsign=false", ...args], { cwd: root });
    if (run.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed. ${run.stderr.toString()}`);
  };
  git("init", "-q");
  return {
    git,
    async commit(text: string, files: Record<string, string>) {
      await Promise.all(Object.entries(files).map(([path, content]) => Bun.write(join(root, path), content)));
      git("add", "-A");
      git("commit", "-q", "-m", text);
    },
    release() {
      const run = Bun.spawnSync([process.execPath, script], { cwd: root });
      return { exitCode: run.exitCode, version: run.stdout.toString() };
    },
  };
}

test("releases 0.1.0 from a repo with no release tag", async () => {
  const git = repo();
  await git.commit("feat(board): draw the board", { "src/board/view.tsx": "1" });
  expect(git.release()).toEqual({ exitCode: 0, version: "0.1.0\n" });
});

test.each([
  ["feat(board): draw the empty board", "0.2.0\n"],
  ["fix(board): draw the empty board", "0.1.1\n"],
  ["feat(board)!: draw the empty board", "1.0.0\n"],
  ["fix(board): draw the empty board\n\nBREAKING CHANGE: the board moves.", "1.0.0\n"],
])("releases the commit %p after v0.1.0 as %p", async (text, version) => {
  const git = repo();
  await git.commit("feat(board): draw the board", { "src/board/view.tsx": "1" });
  git.git("tag", "v0.1.0");
  await git.commit(text, { "src/board/view.tsx": "2" });
  expect(git.release()).toEqual({ exitCode: 0, version });
});

test("releases nothing after a commit that changes no file that the binary comes from", async () => {
  const git = repo();
  await git.commit("feat(board): draw the board", { "src/board/view.tsx": "1" });
  git.git("tag", "v0.1.0");
  await git.commit("feat(docs): tell how the board draws", { "README.md": "1" });
  expect(git.release()).toEqual({ exitCode: 0, version: "" });
});

test("releases a commit that moves a file out of the sources", async () => {
  const git = repo();
  await git.commit("feat(board): draw the board", { "src/board/view.tsx": "1" });
  git.git("tag", "v0.1.0");
  git.git("mv", "src/board/view.tsx", "view.tsx");
  git.git("commit", "-q", "-m", "fix(board): move the view");
  expect(git.release()).toEqual({ exitCode: 0, version: "0.1.1\n" });
});

test("bumps the highest release tag and skips each tag of another form", async () => {
  const git = repo();
  await git.commit("feat(board): draw the board", { "src/board/view.tsx": "1" });
  git.git("tag", "v0.9.0");
  await git.commit("feat(board): draw the empty board", { "src/board/view.tsx": "2" });
  git.git("tag", "v0.10.0");
  git.git("tag", "v2.0.0-rc.1");
  git.git("tag", "vnext");
  await git.commit("fix(board): draw the empty board", { "src/board/view.tsx": "3" });
  expect(git.release()).toEqual({ exitCode: 0, version: "0.10.1\n" });
});

test("releases nothing when a release tag holds HEAD", async () => {
  const git = repo();
  await git.commit("feat(board): draw the board", { "src/board/view.tsx": "1" });
  git.git("tag", "v0.1.0");
  expect(git.release()).toEqual({ exitCode: 0, version: "" });
});

test("releases HEAD when only a tag of another form holds it", async () => {
  const git = repo();
  await git.commit("feat(board): draw the board", { "src/board/view.tsx": "1" });
  git.git("tag", "v0.1.0");
  await git.commit("feat(board): draw the empty board", { "src/board/view.tsx": "2" });
  git.git("tag", "vnext");
  expect(git.release()).toEqual({ exitCode: 0, version: "0.2.0\n" });
});

test("releases nothing for a commit after which a later commit has a release", async () => {
  const git = repo();
  await git.commit("feat(board): draw the board", { "src/board/view.tsx": "1" });
  await git.commit("feat(board): draw the empty board", { "src/board/view.tsx": "2" });
  git.git("tag", "v0.1.0");
  git.git("checkout", "-q", "HEAD~1");
  expect(git.release()).toEqual({ exitCode: 0, version: "" });
});
