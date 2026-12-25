import { z } from "zod";
import { type GitHub, GitHubError, RateLimited } from "../github.ts";

/** The public GitHub repository of Lander, which publishes each release. */
const repository = "GClunies/lander";

/** The page of the latest release of Lander, with its merged PRs. */
export const latestReleasePage = `https://github.com/${repository}/releases/latest`;

/** The assets of a release, as `PROD-RELEASE-003` names them: the binary, and its SHA-256 checksum. */
const binaryAsset = "lander-darwin-arm64";
const checksumAsset = `${binaryAsset}.sha256`;

/** A release of Lander: its version, for example `0.3.0`, and the download URLs of its binary and of the checksum of the binary. */
const published = z.strictObject({ version: z.string(), binary: z.string(), checksum: z.string() });

export type Published = z.output<typeof published>;

/** A release that is newer than this binary, with the number of merged PRs that it holds and the release of this binary does not. */
export const newerRelease = published.extend({ pullRequests: z.number().int().nonnegative() });

export type Release = z.output<typeof newerRelease>;

// The fields come from https://docs.github.com/en/rest/releases/releases#get-the-latest-release,
// https://docs.github.com/en/rest/commits/commits#compare-two-commits, and https://docs.github.com/en/rest/pulls/pulls#list-pull-requests.
const latestShape = z.object({ tag_name: z.string(), assets: z.array(z.object({ name: z.string(), browser_download_url: z.string() })) });
const compareShape = z.object({
  total_commits: z.number(),
  base_commit: z.object({ commit: z.object({ committer: z.object({ date: z.string() }) }) }),
  commits: z.array(z.object({ sha: z.string() })),
});
const pullsShape = z.array(z.object({ merged_at: z.string().nullable(), updated_at: z.string(), merge_commit_sha: z.string().nullable() }));

/** The most items of a page that GitHub gives. */
const perPage = 100;

/**
 * The latest release of Lander. A release whose tag is not `v<major>.<minor>.<patch>`, or that lacks the binary or its checksum, is a
 * read that fails with the kind `refused`.
 */
async function latestRelease(github: GitHub): Promise<Published> {
  const path = `/repos/${repository}/releases/latest`;
  const { tag_name, assets } = await github.get(path, latestShape);
  const version = /^v(\d+\.\d+\.\d+)$/.exec(tag_name)?.[1];
  if (version === undefined) throw new GitHubError(`GET ${path}`, `the tag ${tag_name} of the latest release is not of the form v1.2.3.`, "refused");
  const url = (name: string) => assets.find((asset) => asset.name === name)?.browser_download_url;
  const [binary, checksum] = [url(binaryAsset), url(checksumAsset)];
  if (binary === undefined || checksum === undefined) throw new GitHubError(`GET ${path}`, `the release ${tag_name} lacks the asset ${binaryAsset} or ${checksumAsset}.`, "refused");
  return { version, binary, checksum };
}

/** Whether the version `latest` is newer than the version `current`, each of the form `<major>.<minor>.<patch>`. No release is newer than a source build. */
export function isNewer(latest: string, current: string): boolean {
  if (current === "source") return false;
  const ours = current.split(".").map(Number);
  for (const [index, part] of latest.split(".").map(Number).entries()) {
    const other = ours[index] ?? 0;
    if (part !== other) return part > other;
  }
  return false;
}

/**
 * The latest release of Lander when its version is newer than `current`, by major, minor, and patch, or null, so Lander never offers a
 * downgrade. A read that fails throws its GitHubError, or RateLimited.
 */
export async function latestIfNewer(github: GitHub, current: string): Promise<Published | null> {
  const latest = await latestRelease(github);
  return isNewer(latest.version, current) ? latest : null;
}

/**
 * The number of merged PRs of the release `to` that the release `from` does not hold: each closed PR of `main` whose merge commit is a
 * commit of the compare of the two tags. The merge commit of a PR is its squash commit, its merge commit, or its last rebased commit, so
 * each one is in the compare. The PRs come newest update first, and they stop at a page with a PR updated before the base commit of the
 * compare, because a PR that merged after the base commit was updated at its merge or later.
 */
async function mergedPullRequests(github: GitHub, from: string, to: string): Promise<number> {
  const commits = new Set<string>();
  let base = 0;
  for (let page = 1; ; page += 1) {
    const compared = await github.get(`/repos/${repository}/compare/v${from}...v${to}?per_page=${perPage}&page=${page}`, compareShape);
    base = Date.parse(compared.base_commit.commit.committer.date);
    for (const { sha } of compared.commits) commits.add(sha);
    if (compared.commits.length < perPage || commits.size >= compared.total_commits) break;
  }
  let count = 0;
  for (let page = 1; ; page += 1) {
    const pulls = await github.get(`/repos/${repository}/pulls?state=closed&base=main&sort=updated&direction=desc&per_page=${perPage}&page=${page}`, pullsShape);
    count += pulls.filter(({ merged_at, merge_commit_sha }) => merged_at !== null && merge_commit_sha !== null && commits.has(merge_commit_sha)).length;
    if (pulls.length < perPage || pulls.some(({ updated_at }) => Date.parse(updated_at) < base)) return count;
  }
}

/** The release as the board and `lander doctor` tell it, for example "Lander 0.3.0 is out, with 4 merged PRs." */
export function releaseText({ version, pullRequests }: Release): string {
  return `Lander ${version} is out, with ${pullRequests} merged ${pullRequests === 1 ? "PR" : "PRs"}.`;
}

/**
 * The check of telemetry for a newer release. It tells the release of Lander that is newer than `current`, the version of this binary,
 * or null when none is: at its start, and then after a wait of `minutes()` minutes, which it reads before each wait, so a change of the
 * setting changes the next wait. It counts the merged PRs of a release one time, and again only when the latest version changes. A
 * source build reads nothing. A GitHub rate limit warns, waits until its end, and then the check reads again. A read that fails keeps
 * the release that the check told last and warns with its message, and each read that works tells `warnings` that the check works, so
 * the coalescer of the warnings ends the run of failures. The promise of a check that reads never ends.
 */
export async function followReleases(
  current: string,
  github: GitHub,
  minutes: () => number,
  tell: (release: Release | null) => void,
  warnings: { readonly warn: (message: string) => void; readonly worked: () => void },
  sleep: (ms: number) => Promise<unknown> = Bun.sleep,
): Promise<void> {
  if (current === "source") return;
  let counted: Release | undefined;
  for (;;) {
    try {
      const latest = await latestIfNewer(github, current);
      if (latest === null) tell(null);
      else {
        if (counted?.version !== latest.version) counted = { ...latest, pullRequests: await mergedPullRequests(github, current, latest.version) };
        tell(counted);
      }
      warnings.worked();
    } catch (error) {
      if (!(error instanceof RateLimited || error instanceof GitHubError)) throw error;
      warnings.warn(error.message);
      if (error instanceof RateLimited) {
        await sleep(error.until - Date.now());
        continue;
      }
    }
    await sleep(minutes() * 60_000);
  }
}
