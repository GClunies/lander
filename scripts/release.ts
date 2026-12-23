import { binarySources } from "./binary-sources.ts";
import { parseTitle } from "./commit-title.ts";

/** The version of a release, as its tag `v<major>.<minor>.<patch>` names it. */
export type Version = [major: number, minor: number, patch: number];

/** One commit as git gives it: its whole message, and the path of each file that it changed. */
export type Commit = { message: string; paths: string[] };

const sources = binarySources.map((pattern) => new Bun.Glob(pattern));
const tag = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

/**
 * The bump that one commit gives the next release, or undefined when the commit changes no file that the binary comes from. A breaking
 * change gives major: a `!` in the title, or a body line that starts with `BREAKING CHANGE:` or `BREAKING-CHANGE:`. A `feat` gives minor.
 * Each other commit gives patch, also a commit with a title of another form.
 */
export function bumpOf({ message, paths }: Commit): "major" | "minor" | "patch" | undefined {
  if (!paths.some((path) => sources.some((glob) => glob.match(path)))) return undefined;
  const [title = "", ...body] = message.split("\n");
  const parsed = parseTitle(title);
  if (parsed?.breaking || body.some((line) => /^BREAKING[ -]CHANGE:/.test(line))) return "major";
  return parsed?.type === "feat" ? "minor" : "patch";
}

/**
 * The release after `base` that the commits since it give: the largest bump of the commits, or undefined when no commit changes the binary.
 * With no base, the first release is 0.1.0.
 */
export function nextVersion(base: Version | undefined, commits: Commit[]): Version | undefined {
  const bumps = commits.map(bumpOf);
  if (bumps.every((bump) => bump === undefined)) return undefined;
  if (base === undefined) return [0, 1, 0];
  const [major, minor, patch] = base;
  if (bumps.includes("major")) return [major + 1, 0, 0];
  if (bumps.includes("minor")) return [major, minor + 1, 0];
  return [major, minor, patch + 1];
}

function git(...args: string[]): string {
  const run = Bun.spawnSync(["git", ...args]);
  if (run.exitCode === 0) return run.stdout.toString();
  console.error(`git ${args.join(" ")} failed. ${run.stderr.toString().trim()}`);
  process.exit(2);
}

function latestRelease(tags: string[]): Version | undefined {
  const versions = tags.flatMap((name): Version[] => {
    const match = tag.exec(name);
    return match === null ? [] : [[Number(match[1]), Number(match[2]), Number(match[3])]];
  });
  return versions.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]).at(-1);
}

// Prints the version of the next release of HEAD, or nothing when HEAD needs no release. A release tag that holds HEAD means that HEAD,
// or a commit after it, has its release already. The release workflow runs this script, so a rerun on the same commit releases nothing.
if (import.meta.main && latestRelease(git("tag", "--contains", "HEAD", "--list", "v*").split("\n")) === undefined) {
  const base = latestRelease(git("tag", "--merged", "HEAD", "--list", "v*").split("\n"));
  // With -z, git ends each message with a NUL and puts a newline before the paths of the commit, each of them ended by a NUL. With
  // --no-renames, a file moved out of the sources shows its old path too.
  const log = git("log", "-z", "--no-merges", "--no-renames", "--name-only", "--format=%x1e%B%x1f", base === undefined ? "HEAD" : `v${base.join(".")}..HEAD`);
  const commits = log
    .split("\x1e")
    .slice(1)
    .map((record): Commit => {
      const [message = "", paths = ""] = record.split("\x1f");
      return { message, paths: paths.slice(2).split("\0").filter((path) => path !== "") };
    });
  const next = nextVersion(base, commits);
  if (next !== undefined) console.log(next.join("."));
}
