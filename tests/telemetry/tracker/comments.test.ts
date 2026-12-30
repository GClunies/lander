import type { Database } from "bun:sqlite";
import { afterAll, describe, expect, test } from "bun:test";
import { forgetAgent } from "../../../src/core/agent.ts";
import { openDatabase } from "../../../src/core/database.ts";
import { readAgentTexts, readIssueDetail } from "../../../src/core/work.ts";
import { pollIssues, sourceMarks } from "../../../src/telemetry/tracker/issues.ts";
import { githubBefore, linearBefore } from "./before.ts";
import { fakeGitHub, githubComments, recording } from "../fake-github.ts";
import { fakeLinear, linearComments, noLinear } from "./fake-linear.ts";
import { withProjects } from "./fake-projects.ts";

const at = (time: string) => Date.parse(`2026-12-20T${time}:00Z`);
const totalChanges = (db: Database) => db.query<{ n: number }, []>("SELECT total_changes() AS n").get()?.n;
const signalCount = (db: Database) => db.query<{ n: number }, []>("SELECT count(*) AS n FROM signal").get()?.n;
const comments = (db: Database) =>
  db.query("SELECT comment.source_id, issue.key, comment.agent_id, comment.author, comment.author_kind, comment.body FROM comment JOIN issue ON issue.id = comment.issue_id ORDER BY issue.key, comment.posted_at").all();
const sourceIdOf = (db: Database, key: string) => String(db.query<{ source_id: string }, [string]>("SELECT source_id FROM issue WHERE key = ?").get(key)?.source_id);
const issueIdOf = (db: Database, key: string) => Number(db.query<{ id: number }, [string]>("SELECT id FROM issue WHERE key = ?").get(key)?.id);

/** Starts the agent `id` at the time with a tab and one work row for each Issue, as a start writes them. */
function startAgent(db: Database, id: number, startedAt: number, keys: string[]): void {
  db.run("INSERT INTO agent (id, repo_id, harness, block, folder, started_at) VALUES (?, 1, 'fake', ?, '/tmp/agent', ?)", [id, `block-${id}`, startedAt]);
  for (const key of keys) db.run("INSERT INTO work (agent_id, issue_id) SELECT ?, id FROM issue WHERE key = ?", [id, key]);
}

/** A comment as GitHub gives it, by the signed-in user unless another author is given. A deleted account is the author null. */
function githubComment(id: string, body: string, time: string, author?: { login: string; __typename: string } | null) {
  return { id, body, createdAt: new Date(at(time)).toISOString(), viewerDidAuthor: author === undefined, author: author === undefined ? { login: "GClunies", __typename: "User" } : author };
}

describe("the comments of the Issues of an agent of GClunies/lander", async () => {
  const responses = await recording("github-GClunies-lander-issues");
  const before = githubBefore(responses);
  const given: Record<string, ReturnType<typeof githubComment>[]> = {};
  let duringRead = () => {};
  const github = fakeGitHub(
    withProjects((request) => {
      if (request.startsWith('POST /graphql {"owner":')) return before;
      const read = githubComments(request, given);
      if (read !== undefined) duringRead();
      return read ?? responses[request];
    }),
  );
  const db = openDatabase(":memory:");
  const poll = () => pollIssues(db, { github: github.github, linear: noLinear }, [{ name: "lander", github: ["GClunies/lander"], linear: [] }], sourceMarks(), github.failed, () => 1);
  await poll();
  // One Project agent with the Issues #15 and #16. Its first poll reads no comment yet.
  startAgent(db, 1, at("10:00"), ["#15", "#16"]);
  await poll();
  const [i15, i16] = [sourceIdOf(db, "#15"), sourceIdOf(db, "#16")];

  test("each comment of an Issue of a running agent is a comment row of the Issue, with no signal, and only a comment of the signed-in user at or after the start of the agent is a text of the agent", async () => {
    given[i15] = [
      githubComment("IC_early", "A note from before the start", "09:00"),
      githubComment("IC_plan15", "Plan for #15: retry only the failed batch.", "11:00"),
      githubComment("IC_note15", "The batch size stays 100.", "11:10"),
      githubComment("IC_carol", "Why not the whole export?", "12:00", { login: "carol", __typename: "User" }),
      githubComment("IC_bot", "Coverage report", "12:30", { login: "codecov", __typename: "Bot" }),
      githubComment("IC_ghost", "From a deleted account.", "12:40", null),
      githubComment("IC_import", "Imported from the old tracker.", "12:50", { login: "importer", __typename: "Mannequin" }),
    ];
    given[i16] = [githubComment("IC_plan16", "Plan for #16: one read for both Trackers.", "10:00")];
    const count = signalCount(db);
    await poll();
    expect(comments(db)).toEqual([
      { source_id: "IC_early", key: "#15", agent_id: null, author: "GClunies", author_kind: "person", body: "A note from before the start" },
      { source_id: "IC_plan15", key: "#15", agent_id: 1, author: "GClunies", author_kind: "person", body: "Plan for #15: retry only the failed batch." },
      { source_id: "IC_note15", key: "#15", agent_id: 1, author: "GClunies", author_kind: "person", body: "The batch size stays 100." },
      { source_id: "IC_carol", key: "#15", agent_id: null, author: "carol", author_kind: "person", body: "Why not the whole export?" },
      { source_id: "IC_bot", key: "#15", agent_id: null, author: "codecov[bot]", author_kind: "bot", body: "Coverage report" },
      { source_id: "IC_ghost", key: "#15", agent_id: null, author: "ghost", author_kind: "person", body: "From a deleted account." },
      { source_id: "IC_import", key: "#15", agent_id: null, author: "importer", author_kind: "person", body: "Imported from the old tracker." },
      { source_id: "IC_plan16", key: "#16", agent_id: 1, author: "GClunies", author_kind: "person", body: "Plan for #16: one read for both Trackers." },
    ]);
    expect(signalCount(db)).toBe(count);
    // Each Issue of the Project agent shows its own approach, the oldest text of the agent on the Issue.
    expect(readIssueDetail(db, issueIdOf(db, "#15")).approach).toEqual({ posted_at: at("11:00"), body: "Plan for #15: retry only the failed batch." });
    expect(readIssueDetail(db, issueIdOf(db, "#16")).approach).toEqual({ posted_at: at("10:00"), body: "Plan for #16: one read for both Trackers." });
    expect(readAgentTexts(db, 1).map(({ place, body }) => ({ place, body }))).toEqual([
      { place: "Issue #15", body: "The batch size stays 100." },
      { place: "Issue #15", body: "Plan for #15: retry only the failed batch." },
      { place: "Issue #16", body: "Plan for #16: one read for both Trackers." },
    ]);
    expect(github.warnings).toEqual([]);
  });

  test("an edit of a comment changes the body of its row, and a poll with no change writes nothing", async () => {
    given[i15] = given[i15]?.map((comment) => (comment.id === "IC_plan15" ? { ...comment, body: "Plan for #15: retry each failed batch two times." } : comment)) ?? [];
    await poll();
    expect(db.query("SELECT agent_id, body FROM comment WHERE source_id = 'IC_plan15'").get()).toEqual({ agent_id: 1, body: "Plan for #15: retry each failed batch two times." });
    const changes = totalChanges(db);
    await poll();
    expect(totalChanges(db)).toBe(changes);
    expect(github.warnings).toEqual([]);
  });

  test("a comment that the signed-in user posted before the start of the newest agent of the Issue is no text of an agent, and the approach is the first text of that agent", async () => {
    forgetAgent(db, 1);
    startAgent(db, 2, at("11:15"), ["#15"]);
    given[i15] = [...(given[i15] ?? []), githubComment("IC_plan15b", "Plan for #15 again: retry the failed batch.", "13:00")];
    await poll();
    expect(db.query("SELECT source_id, agent_id FROM comment WHERE source_id IN ('IC_plan15', 'IC_plan15b') ORDER BY source_id").all()).toEqual([
      { source_id: "IC_plan15", agent_id: null },
      { source_id: "IC_plan15b", agent_id: 2 },
    ]);
    expect(readIssueDetail(db, issueIdOf(db, "#15")).approach).toEqual({ posted_at: at("13:00"), body: "Plan for #15 again: retry the failed batch." });
    expect(github.warnings).toEqual([]);
  });

  test("a response that does not fit its shape is a failed read of the comments of the repository, with a warning with no text of a comment, and writes no comment", async () => {
    const rows = comments(db);
    given[i15] = [{ ...githubComment("IC_secret", "SECRET plan of the agent", "14:00"), createdAt: "yesterday" }];
    await poll();
    expect(comments(db)).toEqual(rows);
    expect(github.failures).toMatchObject([{ tracker: "github", source: "GClunies/lander", read: "comments" }]);
    expect(github.warnings).toHaveLength(1);
    expect(github.warnings[0]).toStartWith('POST /graphql {"issues":');
    expect(github.warnings.join("\n")).not.toContain("SECRET");
  });

  test("a comment read while the cleanup of a failed start removes the work row of its Issue writes no comment", async () => {
    github.warnings.length = 0;
    github.failures.length = 0;
    startAgent(db, 3, at("14:00"), ["#16"]);
    given[i15] = [];
    given[i16] = [githubComment("IC_gone16", "Plan for #16 of an agent whose start failed.", "14:30")];
    duringRead = () => forgetAgent(db, 3);
    await poll();
    duringRead = () => {};
    expect(db.query("SELECT source_id FROM comment WHERE source_id = 'IC_gone16'").all()).toEqual([]);
    expect(github.failures).toEqual([]);
  });
});

describe("the comments of an Issue of an agent of the Linear team DATA", async () => {
  const responses = await recording("linear-DATA-issues");
  const before = linearBefore(responses);
  const given: Record<string, unknown[]> = {};
  const linear = fakeLinear(withProjects((request) => (request.startsWith('POST /graphql {"team":') ? before : (linearComments(request, given) ?? responses[request]))));
  afterAll(() => linear.stop());
  const db = openDatabase(":memory:");
  const warnings: string[] = [];
  const poll = () => pollIssues(db, { github: fakeGitHub(() => undefined).github, linear: linear.linear }, [{ name: "data", github: [], linear: ["DATA"] }], sourceMarks(), ({ error }) => warnings.push(error.message), () => 1);
  await poll();
  startAgent(db, 1, at("10:00"), ["DATA-154"]);
  const comment = (id: string, body: string, time: string, by: { user?: { name: string; isMe: boolean } | null; botActor?: { name: string | null } | null }) => ({
    id,
    body,
    createdAt: new Date(at(time)).toISOString(),
    user: null,
    botActor: null,
    ...by,
  });
  given[sourceIdOf(db, "DATA-154")] = [
    comment("c-plan", "Plan: one table for the invoices.", "11:00", { user: { name: "Greg", isMe: true } }),
    comment("c-dana", "Looks good.", "11:30", { user: { name: "Dana", isMe: false } }),
    comment("c-bot", "Synced from GitHub.", "11:45", { botActor: { name: "GitHub" } }),
    comment("c-gone", "From a deleted account.", "11:50", {}),
  ];
  await poll();

  test("each comment is a comment row of the Issue, and only a comment of the signed-in user, `user.isMe`, is a text of the agent", () => {
    expect(comments(db)).toEqual([
      { source_id: "c-plan", key: "DATA-154", agent_id: 1, author: "Greg", author_kind: "person", body: "Plan: one table for the invoices." },
      { source_id: "c-dana", key: "DATA-154", agent_id: null, author: "Dana", author_kind: "person", body: "Looks good." },
      { source_id: "c-bot", key: "DATA-154", agent_id: null, author: "GitHub", author_kind: "bot", body: "Synced from GitHub." },
      { source_id: "c-gone", key: "DATA-154", agent_id: null, author: "", author_kind: "person", body: "From a deleted account." },
    ]);
    expect(readIssueDetail(db, issueIdOf(db, "DATA-154")).approach).toEqual({ posted_at: at("11:00"), body: "Plan: one table for the invoices." });
    expect(warnings).toEqual([]);
  });
});
