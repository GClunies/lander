import { expect, test } from "bun:test";
import { GitHubError } from "../../../src/telemetry/github.ts";
import { pollWarnings } from "../../../src/telemetry/process/background.ts";
import { followReleases, latestIfNewer, type Release } from "../../../src/telemetry/process/release.ts";
import { fakeGitHub } from "../fake-github.ts";
import { latestAnswer } from "./fake-release.ts";

const latest = "GET /repos/GClunies/lander/releases/latest";
const binary = "https://github.com/GClunies/lander/releases/download/v0.3.0/lander-darwin-arm64";
const checksum = `${binary}.sha256`;
const v030 = latestAnswer({ version: "0.3.0", binary, checksum });

/** A GitHub whose latest release of Lander is `answer`. */
const latestIs = (answer: unknown) => fakeGitHub((request) => (request === latest ? answer : undefined)).github;

test("a newer latest release gives its version and the URLs of its binary and checksum, and a bad tag or a missing asset is a refused read", async () => {
  expect(await latestIfNewer(latestIs(v030), "0.2.1")).toEqual({ version: "0.3.0", binary, checksum });
  const refused = async (answer: unknown) => {
    const error = await latestIfNewer(latestIs(answer), "0.2.1").catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(GitHubError);
    return { kind: (error as GitHubError).kind, problem: (error as GitHubError).problem };
  };
  expect(await refused({ ...v030, tag_name: "nightly" })).toEqual({ kind: "refused", problem: "the tag nightly of the latest release is not of the form v1.2.3." });
  expect(await refused({ ...v030, tag_name: "v0.3" })).toEqual({ kind: "refused", problem: "the tag v0.3 of the latest release is not of the form v1.2.3." });
  expect(await refused({ ...v030, assets: v030.assets.slice(0, 1) })).toEqual({ kind: "refused", problem: "the release v0.3.0 lacks the asset lander-darwin-arm64 or lander-darwin-arm64.sha256." });
});

test.each([
  ["0.3.0", "0.2.1", true],
  ["0.2.10", "0.2.9", true],
  ["1.0.0", "0.99.99", true],
  ["0.2.1", "0.2.1", false],
  ["0.2.0", "0.2.1", false],
  ["0.10.0", "1.0.0", false],
])("the latest release %s is newer than %s: %p, so only a newer one counts and Lander offers no downgrade", async (version, current, newer) => {
  expect(await latestIfNewer(latestIs(latestAnswer({ version, binary, checksum })), current)).toEqual(newer ? { version, binary, checksum } : null);
});

/** The warnings of a check whose warnings the test does not read. */
const unread = { warn: () => undefined, worked: () => undefined };

/** A check whose sleeps the test ends: the check stops at the sleep after `checks` reads, with each wait in `waits`. */
function checks(count: number) {
  const waits: number[] = [];
  const sleep = async (ms: number) => {
    waits.push(ms);
    if (waits.length >= count) throw new Error("the test ends the check");
  };
  return { waits, sleep };
}

const base = Date.parse("2026-12-20T00:00:00Z");
const at = (minutes: number) => new Date(base + minutes * 60_000).toISOString();
const shas = Array.from({ length: 150 }, (_, index) => `c${index}`);

/** The latest release v0.3.0, the compare of v0.2.1 and v0.3.0 in two pages of commits, and the closed PRs of main in pages of 100, as GitHub gives them. */
function releaseRepo(pulls: readonly (readonly object[])[]) {
  return fakeGitHub((request) => {
    if (request === latest) return v030;
    const compare = /^GET \/repos\/GClunies\/lander\/compare\/v0\.2\.1\.\.\.v0\.3\.0\?per_page=100&page=(\d+)$/.exec(request);
    if (compare !== null) {
      const page = Number(compare[1]);
      return { total_commits: shas.length, base_commit: { commit: { committer: { date: at(0) } } }, commits: shas.slice((page - 1) * 100, page * 100).map((sha) => ({ sha })) };
    }
    const listed = /^GET \/repos\/GClunies\/lander\/pulls\?state=closed&base=main&sort=updated&direction=desc&per_page=100&page=(\d+)$/.exec(request);
    return listed === null ? undefined : (pulls[Number(listed[1]) - 1] ?? []);
  });
}

const pull = (merge_commit_sha: string | null, updated: number, merged = true) => ({ merged_at: merged ? at(updated) : null, updated_at: at(updated), merge_commit_sha });

test("the merged PRs of a release are the closed PRs of main whose merge commit is in the compare of the two tags, and the pages stop at a PR updated before the base commit", async () => {
  const unmerged = Array.from({ length: 94 }, () => pull("c7", 50, false));
  const first = [
    pull("c10", 90), // squash merge
    pull("c120", 80), // merge commit, on the second page of the compare
    pull("c149", 70), // the last commit of a rebase merge
    pull("after", 60), // merged into main after the tag v0.3.0
    pull("c11", 55, false), // closed with no merge: GitHub still gives a test merge commit
    pull(null, 52, false),
    ...unmerged,
  ];
  // A full page, so only the PRs updated before the base commit stop the pages: the third page is never read.
  const second = [pull("c20", 30), pull("before", -5), ...Array.from({ length: 98 }, () => pull("older", -10))];
  const repo = releaseRepo([first, second, [pull("c30", -20)]]);
  const told: (Release | null)[] = [];
  await followReleases("0.2.1", repo.github, () => 5, (release) => told.push(release), unread, checks(1).sleep).catch(() => undefined);
  expect(told).toEqual([{ version: "0.3.0", pullRequests: 4, binary, checksum }]);
  expect(repo.requests.map(({ request }) => request.replace(/\?.*page=(\d+)$/, " page $1"))).toEqual([
    latest,
    "GET /repos/GClunies/lander/compare/v0.2.1...v0.3.0 page 1",
    "GET /repos/GClunies/lander/compare/v0.2.1...v0.3.0 page 2",
    "GET /repos/GClunies/lander/pulls page 1",
    "GET /repos/GClunies/lander/pulls page 2",
  ]);
});

test("a source build reads no release and tells none", async () => {
  const repo = fakeGitHub(() => v030);
  const told: (Release | null)[] = [];
  await followReleases("source", repo.github, () => 5, (release) => told.push(release), unread);
  expect({ requests: repo.requests, told }).toEqual({ requests: [], told: [] });
});

test("the check reads at its start and after each wait of the minutes of the setting at that time, counts the PRs of a version once, and tells null when the latest is not newer", async () => {
  const answers = [v030, v030, latestAnswer({ version: "0.4.0", binary, checksum }), latestAnswer({ version: "0.2.1", binary, checksum })];
  let read = 0;
  const repo = fakeGitHub((request) => {
    if (request === latest) return answers[Math.min(read++, answers.length - 1)];
    if (request.includes("/compare/")) return { total_commits: 1, base_commit: { commit: { committer: { date: at(0) } } }, commits: [{ sha: "c1" }] };
    if (request.includes("/pulls?")) return [pull("c1", 10)];
    return undefined;
  });
  const told: (Release | null)[] = [];
  const minutes = [5, 1, 30, 7];
  const { waits, sleep } = checks(4);
  const ended = await followReleases("0.2.1", repo.github, () => minutes[waits.length] ?? 0, (release) => told.push(release), unread, sleep).catch((error: Error) => error.message);
  expect(ended).toBe("the test ends the check");
  expect(waits).toEqual([5 * 60_000, 60_000, 30 * 60_000, 7 * 60_000]);
  expect(told).toEqual([
    { version: "0.3.0", pullRequests: 1, binary, checksum },
    { version: "0.3.0", pullRequests: 1, binary, checksum },
    { version: "0.4.0", pullRequests: 1, binary, checksum },
    null,
  ]);
  expect(repo.requests.filter(({ request }) => request.includes("/compare/")).map(({ request }) => request.split("?")[0])).toEqual([
    "GET /repos/GClunies/lander/compare/v0.2.1...v0.3.0",
    "GET /repos/GClunies/lander/compare/v0.2.1...v0.4.0",
  ]);
  expect(repo.requests.every(({ headers }) => headers.Authorization === "Bearer test-token")).toBe(true);
});

test("a read that fails keeps the last release, warns at its first failure, counts the repeats in one line when it reads again, and warns again at the next failure", async () => {
  const failure = () => Response.json({ message: "Server Error" }, { status: 502 });
  const answers: (object | Response)[] = [v030, failure(), failure(), failure(), v030, failure()];
  const repo = fakeGitHub((request) => {
    if (request === latest) return answers.shift();
    if (request.includes("/compare/")) return { total_commits: 0, base_commit: { commit: { committer: { date: at(0) } } }, commits: [] };
    return request.includes("/pulls?") ? [] : undefined;
  });
  const told: (Release | null)[] = [];
  const warnings: string[] = [];
  const { sleep } = checks(6);
  // The coalescer of telemetry, with no end of a poll in the reads, as while a GitHub rate limit stops the polls.
  const { check } = pollWarnings((line) => warnings.push(line), () => undefined, () => 0);
  await followReleases("0.2.1", repo.github, () => 5, (release) => told.push(release), check, sleep).catch(() => undefined);
  expect(told).toEqual([
    { version: "0.3.0", pullRequests: 0, binary, checksum },
    { version: "0.3.0", pullRequests: 0, binary, checksum },
  ]);
  const [first = ""] = warnings;
  expect(first).toStartWith(`${latest}: `);
  expect(warnings).toEqual([first, `stopped after 2 more reads: ${first}`, first]);
});
