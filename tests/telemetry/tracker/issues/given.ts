import type { Database } from "bun:sqlite";
import { z } from "zod";
import { issueRepository } from "../../fake-github.ts";

// What the tests of a poll of the Issues give and read: the answers of a fake GitHub, the work row of an agent, the signals, and the
// number of changes of the database.

export const signals = (db: Database) => db.query<{ fact: string }, []>("SELECT fact FROM signal ORDER BY id").all().map((s) => s.fact);
export const totalChanges = (db: Database) => db.query<{ n: number }, []>("SELECT total_changes() AS n").get()?.n;

/** Gives the Issue a work row in a new agent of its Repo. */
export function startAgent(db: Database, key: string): void {
  db.run("INSERT INTO agent (repo_id, harness) SELECT repo_id, 'fake' FROM issue WHERE key = ?", [key]);
  db.run("INSERT INTO work (agent_id, issue_id) SELECT last_insert_rowid(), id FROM issue WHERE key = ?", [key]);
}

/** The IDs of a read by ID, from the request. */
export const askedIds = (request: string) => z.object({ ids: z.array(z.string()) }).parse(JSON.parse(request.slice("POST /graphql ".length))).ids;

/** A GitHub Issue as GitHub gives it, with no status, label, assignee, milestone, Project, or PR. */
export function githubNode(repo: string, number: number, fields: Record<string, unknown> = {}) {
  return {
    id: `I_${repo.replace("/", "_")}_${number}`,
    number,
    title: `Issue ${number} of ${repo}`,
    body: "",
    url: `https://github.com/${repo}/issues/${number}`,
    state: "OPEN",
    status: null,
    updatedAt: "2026-12-17T00:00:00Z",
    repository: issueRepository(repo),
    labels: { nodes: [] },
    assignees: { nodes: [] },
    milestone: null,
    projectItems: { nodes: [] },
    blockedBy: { nodes: [] },
    parent: null,
    closedByPullRequestsReferences: { nodes: [] },
    ...fields,
  };
}

/** The answer of GitHub to the read of the open Issues of a repository, in one page. */
export const openRead = (nodes: unknown[]) => ({ data: { repository: { issues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes } } } });
