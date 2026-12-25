import { expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { loadUserConfig, userConfigFile } from "../../../src/core/config/load.ts";
import { openDatabase } from "../../../src/core/database.ts";
import { agentFaults, doctorFindings } from "../../../src/telemetry/doctor/doctor.ts";
import { branchPolicy, fakeGitHub } from "../fake-github.ts";
import { fakeMac, scripts, snapshot } from "../fake-mac.ts";

/** The requests of the check of the pull request requirement of the branch, in their order: with the read of the classic protection when the rules require no pull request. */
function policyRequests(source: string, branch: string, classic = true): string[] {
  const segment = encodeURIComponent(branch);
  return [`GET /repos/${source}`, `GET /repos/${source}/rules/branches/${segment}`, ...(classic ? [`GET /repos/${source}/branches/${segment}/protection`] : [])];
}

/** The classic protection of a branch that requires a pull request, as GitHub gives it to an admin. */
const reviewsRequired = { url: "https://api.github.com/repos/acme/web/branches/main/protection", required_pull_request_reviews: { dismiss_stale_reviews: false, require_code_owner_reviews: false, required_approving_review_count: 1 } };

/** The note of a default branch that requires no pull request. */
const noPullRequest = (source: string, branch: string) => ({
  note: `The default branch ${branch} of ${source} requires no pull request.`,
  check: `gh api 'repos/${source}/rules/branches/${encodeURIComponent(branch)}'`,
  repair: `open 'https://github.com/${source}/settings/branches'`,
});

test.each([
  { name: "an active rule of the type pull_request", source: "GClunies/lander", branch: "main", policy: { rules: ["required_status_checks", "pull_request"] }, classic: false },
  { name: "a classic protection that requires reviews, on a default branch other than main", source: "acme/web", branch: "trunk", policy: { rules: ["required_status_checks"], classic: reviewsRequired }, classic: true },
  { name: "a classic protection that requires reviews, on a default branch with a slash", source: "acme/web", branch: "release/2026", policy: { admin: false, classic: reviewsRequired }, classic: true },
])("lander doctor gives no note for a default branch that requires a pull request through $name", async ({ source, branch, policy, classic }) => {
  using mac = fakeMac();
  mac.telemetry();
  mac.write(userConfigFile(mac.home), `[[repos]]\npath = "${mac.repo}"\ngithub = ["${source}"]\n`);
  const github = fakeGitHub(branchPolicy(source, branch, policy));
  expect(await doctorFindings(mac.env, undefined, github.github)).toEqual({ faults: [], notes: [mac.noWorktreeNote] });
  expect(github.requests.map(({ request }) => request)).toEqual(policyRequests(source, branch, classic));
});

test.each([
  { name: "only a rule of required status checks and no classic protection, to an admin", policy: { rules: ["required_status_checks"] } },
  { name: "a classic protection that requires no reviews", policy: { admin: false, classic: { url: "https://api.github.com/repos/GClunies/lander/branches/main/protection", enforce_admins: { enabled: false } } } },
])("lander doctor gives one note and no fault for a default branch with $name, and changes nothing", async ({ policy }) => {
  using mac = fakeMac();
  mac.telemetry();
  mac.write(userConfigFile(mac.home), `[[repos]]\npath = "${mac.repo}"\ngithub = ["GClunies/lander"]\n`);
  mkdirSync(dirname(mac.database), { recursive: true });
  openDatabase(mac.database).close();
  const before = snapshot(mac.root, mac.database);
  const github = fakeGitHub(branchPolicy("GClunies/lander", "main", policy));
  expect(await doctorFindings(mac.env, undefined, github.github)).toEqual({ faults: [], notes: [noPullRequest("GClunies/lander", "main"), mac.noWorktreeNote] });
  // The check only reads, so it changes no setting of GitHub.
  expect(github.requests.map(({ request }) => request)).toEqual(policyRequests("GClunies/lander", "main"));
  expect(snapshot(mac.root, mac.database)).toEqual(before);
});

/** An answer of GitHub that gives the response to each request whose path ends with `path`, and else the policy of GClunies/lander with no rule and no classic protection. */
const failing = (path: string, response: () => Response) => (request: string) => (request.endsWith(path) ? response() : branchPolicy("GClunies/lander", "main", {})(request));
const couldNotCheck = "Lander could not check whether the default branch main of GClunies/lander requires a pull request.";
const mainRules = "gh api 'repos/GClunies/lander/rules/branches/main'";

test.each([
  { name: "a 404 of the classic protection to a login that is not an admin", answer: branchPolicy("GClunies/lander", "main", { admin: false, rules: ["copilot_code_review"] }), note: `${couldNotCheck} GitHub shows the classic branch protection only to an admin of the repository.`, check: mainRules },
  { name: "a 403 of the rules", answer: failing("/rules/branches/main", () => new Response(null, { status: 403 })), note: `${couldNotCheck} GET /repos/GClunies/lander/rules/branches/main: GitHub answered 403.`, check: mainRules },
  { name: "a rate limit", answer: failing("/rules/branches/main", () => new Response(null, { status: 403, headers: { "retry-after": "60" } })), note: `${couldNotCheck} GitHub accepts no request before 1970-01-01T00:01:00.000Z.`, check: mainRules },
  { name: "a 500 of the classic protection", answer: failing("/protection", () => new Response("Server Error", { status: 500 })), note: `${couldNotCheck} GET /repos/GClunies/lander/branches/main/protection: GitHub answered 500.`, check: mainRules },
  { name: "a 502 of the repository, which names no branch", answer: () => new Response("Bad Gateway", { status: 502 }), note: "Lander could not check whether the default branch of GClunies/lander requires a pull request. GET /repos/GClunies/lander: GitHub answered 502.", check: "gh api 'repos/GClunies/lander'" },
])("lander doctor gives a note that it could not check the pull request requirement after $name, and no fault", async ({ answer, note, check }) => {
  using mac = fakeMac();
  mac.telemetry();
  mac.write(userConfigFile(mac.home), `[[repos]]\npath = "${mac.repo}"\ngithub = ["GClunies/lander"]\n`);
  const github = fakeGitHub(answer);
  expect(await doctorFindings(mac.env, undefined, github.github)).toEqual({ faults: [], notes: [{ note, check, repair: "open 'https://github.com/GClunies/lander/settings/branches'" }, mac.noWorktreeNote] });
});

test("lander doctor reads no branch policy when gh is not signed in, so the sign-in is the one finding", async () => {
  using mac = fakeMac();
  mac.telemetry();
  mac.program("gh", scripts.fails);
  mac.write(userConfigFile(mac.home), `[[repos]]\npath = "${mac.repo}"\ngithub = ["GClunies/lander"]\n`);
  const github = fakeGitHub(branchPolicy("GClunies/lander", "main", { rules: ["required_status_checks"] }));
  expect(await doctorFindings(mac.env, undefined, github.github)).toEqual({ faults: [{ fault: "gh is not signed in to github.com.", repair: "gh auth login" }], notes: [mac.noWorktreeNote] });
  expect(github.requests).toEqual([]);
});

test("lander doctor checks each GitHub repository of a Repo that also has a Linear team, reads nothing for a Repo with no GitHub repository, and an agent start does not stop on the note", async () => {
  using mac = fakeMac();
  mac.telemetry();
  mac.program("linear", scripts.linearSignedIn);
  const other = join(mac.root, "other");
  mac.write(join(other, ".lander.toml"), "rungs = []\n");
  mac.write(userConfigFile(mac.home), `[[repos]]\npath = "${mac.repo}"\ngithub = ["GClunies/lander", "acme/web"]\nlinear = ["DATA"]\n[[repos]]\npath = "${other}"\nlinear = ["OPS"]\n`);
  const lander = branchPolicy("GClunies/lander", "main", { rules: ["required_status_checks"] });
  const web = branchPolicy("acme/web", "main", { rules: ["pull_request"] });
  const github = fakeGitHub((request) => lander(request) ?? web(request));
  expect(await doctorFindings(mac.env, undefined, github.github)).toEqual({ faults: [], notes: [noPullRequest("GClunies/lander", "main"), mac.noWorktreeNote] });
  // The two GitHub repositories are checked at the same time, so their requests interleave.
  expect(github.requests.map(({ request }) => request).toSorted()).toEqual([...policyRequests("GClunies/lander", "main"), ...policyRequests("acme/web", "main", false)].toSorted());
  const config = await loadUserConfig(userConfigFile(mac.home));
  expect(await Promise.all(config.repos.map((repo) => agentFaults(config, repo, mac.env)))).toEqual([[], []]);
});
