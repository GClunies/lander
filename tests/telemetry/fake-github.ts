import type { Database } from "bun:sqlite";
import { z } from "zod";
import { openDatabase } from "../../src/core/database.ts";
import type { RungName } from "../../src/core/rows.ts";
import { connectGitHub } from "../../src/telemetry/github.ts";
import type { FailedRead } from "../../src/telemetry/process/background.ts";
import { pollPullRequests } from "../../src/telemetry/pull-request/pull-request.ts";
import * as shapes from "../../src/telemetry/shapes.ts";

/** The responses that `bun run record:github` recorded for one PR, by request. */
export type Recording = Record<string, unknown>;

export async function recording(name: string): Promise<Recording> {
  return Bun.file(`${import.meta.dir}/recordings/${name}.json`).json();
}

/** The responses of the recordings as GitHub gives them to the signed-in user `viewer`. The recordings were made as GClunies. */
export function signedIn(viewer: string, recordings: Recording): (request: string) => unknown {
  return (request) => {
    const body = recordings[request];
    return body === undefined ? undefined : JSON.parse(JSON.stringify(body).replaceAll('"viewer":{"login":"GClunies"}', `"viewer":{"login":"${viewer}"}`));
  };
}

/** The IDs of the Issues of a read of comments, from its request, or undefined for another request. */
export function commentsAsked(request: string): string[] | undefined {
  if (!request.startsWith('POST /graphql {"issues":')) return undefined;
  return z.object({ issues: z.array(z.string()) }).parse(JSON.parse(request.slice("POST /graphql ".length))).issues;
}

/** The answer of GitHub to a read of the comments of Issues: the comments of each Issue by its ID, and none for another Issue. Another request gets undefined. */
export function githubComments(request: string, comments: Record<string, unknown[]> = {}): { data: { nodes: { comments: { nodes: unknown[] } }[] } } | undefined {
  const ids = commentsAsked(request);
  return ids === undefined ? undefined : { data: { nodes: ids.map((id) => ({ comments: { nodes: comments[id] ?? [] } })) } };
}

/** The issue statuses of a repository, in its order, as GitHub gave them for GClunies/lander on 2027-01-01. */
export const planningStatuses = [
  { id: "IS_kgAA", name: "Draft", category: { key: "backlog" } },
  { id: "IS_kgAC", name: "Backlog", category: { key: "backlog" } },
  { id: "IS_kgAD", name: "Todo", category: { key: "planned" } },
  { id: "IS_kgAE", name: "In progress", category: { key: "started" } },
  { id: "IS_kgAI", name: "In review", category: { key: "started" } },
  { id: "IS_kgAF", name: "Done", category: { key: "completed" } },
  { id: "IS_kgAG", name: "Not planned", category: { key: "not_planned" } },
  { id: "IS_kgAH", name: "Duplicate", category: { key: "duplicate" } },
] as const;

/** The issue status with the name, as GitHub gives it with an Issue. */
export const planningStatus = (name: (typeof planningStatuses)[number]["name"]) => planningStatuses.find((status) => status.name === name);

/** The repository of an Issue, as GitHub gives it with the Issue: its name, and the IDs of its issue statuses in order. */
export const issueRepository = (nameWithOwner: string) => ({ nameWithOwner, planningStatuses: { nodes: planningStatuses.map(({ id }) => ({ id })) } });

/** A database with one request of a Repo with the given rungs, and one change PR of that request. */
export function seed(githubRepo: string, number: number, rungs: RungName[] = []): Database {
  const db = openDatabase(":memory:");
  db.run("INSERT INTO repo (id, name) VALUES (1, 'test')");
  for (const name of rungs) db.run("INSERT INTO rung (repo_id, name) VALUES (1, ?)", [name]);
  db.run("INSERT INTO agent (id, repo_id, harness) VALUES (1, 1, 'fake')");
  db.run("INSERT INTO work (id, agent_id, request) VALUES (1, 1, 'test')");
  db.run(
    "INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state) VALUES (1, ?, ?, 'change', 1, 0, '', 0, 'open')",
    [githubRepo, number],
  );
  return db;
}

/** A failed read as a test asserts it: what it reads, where, and the warning that it writes to the log. */
export function failureOf({ error, ...read }: FailedRead): Omit<FailedRead, "error"> & { message: string } {
  return { ...read, message: error.message };
}

/** The answer of GitHub to a read of the required checks of a base branch that requires no check, or undefined for another request. */
function noRequiredCheck(request: string, query: string): z.output<typeof shapes.branchRules> | { data: z.output<typeof shapes.protection> } | undefined {
  if (/^GET \/repos\/[^/]+\/[^/]+\/rules\/branches\/[^/?]+\?per_page=100$/.test(request)) return [];
  return query === shapes.protectionQuery ? { data: { repository: { ref: { refUpdateRule: null } } } } : undefined;
}

/** The time of each poll of a fake GitHub, 60 seconds or more after each merge of the recordings. */
const pollAt = Date.parse("2027-01-01T00:00:00Z");

/**
 * A fake GitHub that answers each request with the response that `respond` gives, from the request and the GraphQL query of a
 * POST. It gives each body an ETag, and it answers 304 to a request whose If-None-Match is that ETag. A Response from `respond` goes
 * back as it is. A read of the required checks of a base branch with no response gets the answer for a branch that requires no check,
 * and each other request with no response gets 404.
 */
export function fakeGitHub(respond: (request: string, query: string) => unknown) {
  const requests: { request: string; headers: Record<string, string>; status: number }[] = [];
  const warnings: string[] = [];
  const failures: ReturnType<typeof failureOf>[] = [];
  /** Records a failed read: its warning in `warnings`, and the read with its warning in `failures`. */
  const failed = (failure: FailedRead) => {
    warnings.push(failure.error.message);
    failures.push(failureOf(failure));
  };
  const fetch = async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
    const { pathname, search } = new URL(url);
    const request = init.body === undefined ? `${init.method} ${pathname}${search}` : `${init.method} ${pathname} ${JSON.stringify(JSON.parse(init.body).variables)}`;
    const query = init.body === undefined ? "" : String(JSON.parse(init.body).query);
    const answer = respond(request, query) ?? noRequiredCheck(request, query);
    if (answer instanceof Response) {
      requests.push({ request, headers: init.headers, status: answer.status });
      return answer;
    }
    if (answer === undefined) {
      requests.push({ request, headers: init.headers, status: 404 });
      return Response.json({ message: "Not Found" }, { status: 404 });
    }
    const body = JSON.stringify(answer);
    const etag = `"${Bun.hash(body).toString(16)}"`;
    const status = init.headers["If-None-Match"] === etag ? 304 : 200;
    requests.push({ request, headers: init.headers, status });
    if (status === 304) return new Response(null, { status, headers: { etag } });
    return new Response(body, { headers: { etag, "content-type": "application/json" } });
  };
  const github = connectGitHub(async () => "test-token", fetch, () => 0);
  return { requests, warnings, failures, failed, github, poll: (db: Database, at = pollAt) => pollPullRequests(db, github, failed, () => at) };
}

/** The progress of a run as GitHub gives it: its conclusion when it completed, or its status before that. */
type Progress = "queued" | "in_progress" | "success" | "failure" | "skipped";
const progressOf = (progress: Progress) => (progress === "queued" || progress === "in_progress" ? { status: progress, conclusion: null } : { status: "completed", conclusion: progress });
/** A workflow run of a merge commit: its ID, its workflow file, the event that started it, its newest attempt, 1 when it is not given, and the progress of that attempt. */
export type MergeRun = { id: number; file: string; event: string; attempt?: number; progress: Progress };

/** PR 12 of acme/data, its head and merge commits, and the time of its merge. */
export const mergedPull = { head: "a".repeat(40), merge: "b".repeat(40), merged_at: Date.parse("2026-12-10T11:00:00Z") };

/**
 * GitHub after the merge of PR 12 of acme/data, with the workflow runs and the check runs of its merge commit as `world` gives them at each
 * request. As GitHub does, a read of the runs of a commit gives the newest 100 of all events, and with an event the newest 100 of that event,
 * each run with only its newest attempt.
 */
export function afterMerge(world: { runs: MergeRun[]; checks?: { id: number; name: string; progress: Progress }[]; refusesPushRuns?: boolean }) {
  const repo = "/repos/acme/data";
  const { head, merge, merged_at } = mergedPull;
  const page = (runs: MergeRun[]) => ({
    workflow_runs: runs
      .toSorted((a, b) => b.id - a.id)
      .slice(0, 100)
      .map(({ id, file, event, attempt = 1, progress }) => ({ id, path: `.github/workflows/${file}`, event, head_branch: "main", head_sha: merge, ...progressOf(progress), run_attempt: attempt, html_url: `https://github.com/acme/data/actions/runs/${id}` })),
  });
  return fakeGitHub((request) => {
    const answers: Record<string, () => unknown> = {
      [`GET ${repo}/pulls/12`]: () => ({ html_url: "https://github.com/acme/data/pull/12", created_at: "2026-12-10T10:00:00Z", title: "Add the export", body: null, state: "closed", base: { ref: "main" }, head: { sha: head, ref: "lander/14", repo: { full_name: "acme/data" } }, mergeable: null, mergeable_state: "unknown", merged: true, merge_commit_sha: merge, merged_at: new Date(merged_at).toISOString() }),
      [`GET ${repo}/git/commits/${head}`]: () => ({ committer: { date: "2026-12-10T10:00:00Z" } }),
      [`GET ${repo}/commits/${head}/check-runs?per_page=100`]: () => ({ check_runs: [] }),
      [`GET ${repo}/commits/${merge}/check-runs?per_page=100`]: () => ({ check_runs: (world.checks ?? []).map(({ id, name, progress }) => ({ id, name, ...progressOf(progress), html_url: `https://github.com/acme/data/runs/${id}` })) }),
      [`GET ${repo}/pulls/12/reviews?per_page=100`]: () => [],
      'POST /graphql {"owner":"acme","name":"data","number":12}': () => ({
        data: { repository: { pullRequest: { id: "pr12", body: "", createdAt: "2026-12-10T10:00:00Z", viewerDidAuthor: false, author: { login: "alice", __typename: "User" }, comments: { nodes: [] }, reviewThreads: { nodes: [] } } } },
      }),
      [`GET ${repo}/actions/runs?head_sha=${head}&per_page=100`]: () => page([]),
      [`GET ${repo}/actions/runs?head_sha=${merge}&per_page=100`]: () => page(world.runs),
      [`GET ${repo}/actions/runs?head_sha=${merge}&event=push&per_page=100`]: () => (world.refusesPushRuns === true ? new Response("Bad Gateway", { status: 502 }) : page(world.runs.filter(({ event }) => event === "push"))),
      [`GET ${repo}/deployments?sha=${head}&per_page=100`]: () => [],
      [`GET ${repo}/deployments?sha=${merge}&per_page=100`]: () => [],
    };
    return answers[request]?.();
  });
}

/** The policy of the default branch of a GitHub repository: whether the login is an admin, the types of its active rules, and its classic protection, or none for the 404 of GitHub. */
type BranchPolicy = { readonly admin?: boolean; readonly rules?: readonly string[]; readonly classic?: unknown };

/**
 * The answers of GitHub to the reads of the pull request requirement of the default branch of a GitHub repository, in the shapes that
 * GitHub gave for GClunies/lander and cli/cli on 2026-12-23. Another request gets undefined.
 */
export function branchPolicy(source: string, branch: string, { admin = true, rules = [], classic }: BranchPolicy): (request: string) => unknown {
  const segment = encodeURIComponent(branch);
  const answers: Record<string, unknown> = {
    [`GET /repos/${source}`]: { full_name: source, default_branch: branch, permissions: { admin, maintain: admin, push: true, triage: true, pull: true } },
    [`GET /repos/${source}/rules/branches/${segment}`]: rules.map((type, index) => ({ type, ruleset_source_type: "Repository", ruleset_source: source, ruleset_id: index + 1 })),
    [`GET /repos/${source}/branches/${segment}/protection`]: classic,
  };
  return (request) => answers[request];
}
