import type { Database } from "bun:sqlite";
import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { z } from "zod";
import { checkConfig } from "../../../src/core/config/load.ts";
import { openDatabase } from "../../../src/core/database.ts";
import { forgetAgent } from "../../../src/core/agent.ts";
import { readWork } from "../../../src/core/work.ts";
import { pollIssues } from "../../../src/telemetry/tracker/issues.ts";
import { githubBefore, githubEdited, linearBefore } from "./before.ts";
import type { FailedRead } from "../../../src/telemetry/process/background.ts";
import { failureOf, fakeGitHub, githubComments, recording } from "../fake-github.ts";
import { fakeLinear, linearComments, noLinear } from "./fake-linear.ts";
import { scratchFolder } from "../../scratch.ts";
import { withProjects } from "./fake-projects.ts";

const signals = (db: Database) => db.query<{ fact: string }, []>("SELECT fact FROM signal ORDER BY id").all().map((s) => s.fact);
const totalChanges = (db: Database) => db.query<{ n: number }, []>("SELECT total_changes() AS n").get()?.n;
/** The URL of each Issue with the label, in the order of its row. */
const labeled = (db: Database, label: string) =>
  db.query<{ url: string }, [string]>("SELECT url FROM issue WHERE EXISTS (SELECT 1 FROM json_each(issue.labels) WHERE value = ?) ORDER BY id").all(label).map(({ url }) => url);
/** The config of the Repos lander and data, whose `.lander.toml` has no rungs. Its folder lasts until the test ends. */
async function configOf() {
  const root = scratchFolder("lander-issues-");
  for (const name of ["lander", "data"]) await Bun.write(join(root, name, ".lander.toml"), "rungs = []\n");
  return checkConfig(join(root, "config.toml"), ["lander", "data"].map((name) => `[[repos]]\npath = "${join(root, name)}"\n`).join("\n"));
}
/** The stage of each Issue on the board, by its key, from the rows that the board reads. */
async function stages(db: Database) {
  return Object.fromEntries(readWork(db, await configOf()).issues.map((issue) => [issue.key, `${issue.stage.kind} · ${issue.stage.reason}`]));
}

/** Gives the Issue a work row in a new agent of its Repo. */
function startAgent(db: Database, key: string): void {
  db.run("INSERT INTO agent (repo_id, harness) SELECT repo_id, 'fake' FROM issue WHERE key = ?", [key]);
  db.run("INSERT INTO work (agent_id, issue_id) SELECT last_insert_rowid(), id FROM issue WHERE key = ?", [key]);
}


describe("a poll of the Issues of GClunies/lander", async () => {
  const responses = await recording("github-GClunies-lander-issues");
  const views = { before: githubBefore(responses), labeled: githubEdited(responses, 15, { labels: { nodes: [{ id: "LA_lander", name: "lander" }] } }) };
  let view: "before" | "now" | "labeled" = "before";
  const github = fakeGitHub(withProjects((request) => (request.startsWith('POST /graphql {"owner":') && view !== "now" ? views[view] : responses[request])));
  const db = openDatabase(":memory:");
  let now = 1;
  const poll = () => pollIssues(db, { github: github.github, linear: noLinear }, [{ name: "lander", github: ["GClunies/lander"], linear: [] }], ({ error }) => github.warnings.push(error.message), () => now);
  await poll();

  test("writes each Issue, its Project, and its native blocked-by links", () => {
    expect(db.query("SELECT name FROM repo").all()).toEqual([{ name: "lander" }]);
    expect(db.query("SELECT tracker, title, url FROM project").all()).toEqual([{ tracker: "github", title: "Lander", url: "https://github.com/users/GClunies/projects/2" }]);
    expect(db.query("SELECT key, title, url, state FROM issue WHERE key = '#11'").get()).toEqual({
      key: "#11",
      title: "Telemetry for Issues, Projects, and dependencies in GitHub and Linear",
      url: "https://github.com/GClunies/lander/issues/11",
      state: "open",
    });
    expect(db.query("SELECT count(DISTINCT issue_id) AS n FROM issue_project").get()).toEqual({ n: 17 });
    const blockersOf = (key: string) =>
      db
        .query<{ key: string }, [string]>("SELECT blocker.key FROM blocked_by JOIN issue ON issue.id = blocked_by.issue_id JOIN issue AS blocker ON blocker.id = blocked_by.blocker_id WHERE issue.key = ? ORDER BY blocker.key")
        .all(key)
        .map((row) => row.key);
    expect(blockersOf("#14")).toEqual(["#7", "#9"]);
    expect(db.query("SELECT count(*) AS n FROM blocked_by").get()).toEqual({ n: 28 });
  });

  test("writes one signal for each Issue, each Project, and each blocked-by link", () => {
    expect(signals(db)).toHaveLength(17 + 1 + 28);
    expect(signals(db)).toContain("found the Project Lander");
    expect(signals(db)).toContain("#11 is open");
    expect(signals(db)).toContain("#7 blocks #11");
    expect(github.warnings).toEqual([]);
  });

  test("the board shows an Issue with no agent as blocked by the ID of each open blocker, or as ready with none", async () => {
    expect(await stages(db)).toMatchObject({ "#11": "blocked · blocked by #7", "#14": "blocked · blocked by #7, #9", "#12": "ready · no agent yet" });
  });

  test("a second poll that sees no change writes nothing", async () => {
    const changes = totalChanges(db);
    await poll();
    expect(totalChanges(db)).toBe(changes);
  });

  test("the PR that closes an Issue that has an agent becomes a change PR of the Issue, and an Issue with no agent gets no PR row", async () => {
    startAgent(db, "#14");
    now = 2;
    await poll();
    expect(db.query("SELECT github_repo, number, role, work_id, state FROM pull_request").all()).toEqual([
      { github_repo: "GClunies/lander", number: 50, role: "change", work_id: 1, state: "merged" },
    ]);
    expect(signals(db).at(-1)).toMatch(/^PR 50 merged as [0-9a-f]{7}$/);
    const changes = totalChanges(db);
    await poll();
    expect(totalChanges(db)).toBe(changes);
    expect(github.warnings).toEqual([]);
  });

  test("when the blockers close, the next poll reads them again, and the board shows each Issue that they blocked as ready, or blocked by its next open blocker", async () => {
    view = "now";
    now = 3;
    await poll();
    expect(db.query<{ fact: string }, []>("SELECT fact FROM signal WHERE observed_at = 3 ORDER BY id").all().map((s) => s.fact)).toEqual([
      "#4 is closed",
      "#7 is closed",
      "#9 is closed",
      "#11 is closed",
      "#12 is closed",
      "#13 is closed",
      "#14 is closed",
      "#24 is closed",
    ]);
    expect(await stages(db)).toMatchObject({ "#15": "ready · no agent yet", "#20": "blocked · blocked by #16" });
    expect(github.warnings).toEqual([]);
  });

  test("a label that the user gives an Issue reaches its row on the next poll", async () => {
    expect(labeled(db, "lander")).toEqual([]);
    view = "labeled";
    now = 4;
    await poll();
    expect(labeled(db, "lander")).toEqual(["https://github.com/GClunies/lander/issues/15"]);
    expect(signals(db).at(-1)).toBe("#15 changed");
    const changes = totalChanges(db);
    await poll();
    expect(totalChanges(db)).toBe(changes);
    expect(github.warnings).toEqual([]);
  });
});

test("a PR whose work row the cleanup of a failed start removes while telemetry reads the PR gets no row, and the poll goes on", async () => {
  const responses = await recording("github-GClunies-lander-issues");
  const before = githubBefore(responses);
  const db = openDatabase(":memory:");
  const github = fakeGitHub(withProjects((request) => {
    // The start of the agent of #14 failed, and its cleanup removes the agent with its work row while telemetry reads the PR of #14.
    if (request === "GET /repos/GClunies/lander/pulls/50") forgetAgent(db, 1);
    return request.startsWith('POST /graphql {"owner":') ? before : responses[request];
  }));
  const poll = () => pollIssues(db, { github: github.github, linear: noLinear }, [{ name: "lander", github: ["GClunies/lander"], linear: [] }], ({ error }) => github.warnings.push(error.message), () => 1);
  await poll();
  startAgent(db, "#14");
  await poll();
  expect(db.query("SELECT count(*) AS n FROM pull_request").get()).toEqual({ n: 0 });
  expect(github.warnings).toEqual([]);
});

describe("a poll of the Issues of the Linear team DATA", async () => {
  const responses = await recording("linear-DATA-issues");
  const before = linearBefore(responses);
  let view: "before" | "now" = "before";
  const linear = fakeLinear(withProjects((request) => (request.startsWith('POST /graphql {"team":') && view === "before" ? before : (linearComments(request) ?? responses[request]))));
  afterAll(() => linear.stop());
  // The PR of DATA-159 is in a private repository, so this answer of GitHub stands in for the real one.
  const github = fakeGitHub(
    (request) =>
      ({
        "GET /repos/acme/data/pulls/1033": {
          html_url: "https://github.com/acme/data/pull/1033",
          created_at: "2026-12-09T18:00:00Z",
          title: "Export the invoices",
          body: "Closes DATA-159",
          state: "open",
          base: { ref: "main" },
          head: { sha: "1033000000000000000000000000000000000000", ref: "data-159", repo: { full_name: "acme/data" } },
          merged: false, mergeable: true, mergeable_state: "clean",
        },
        "GET /repos/acme/data/git/commits/1033000000000000000000000000000000000000": { committer: { date: "2026-12-09T18:00:00Z" } },
      })[request],
  );
  const db = openDatabase(":memory:");
  const warnings: string[] = [];
  let now = 1;
  const poll = () => pollIssues(db, { github: github.github, linear: linear.linear }, [{ name: "data", github: [], linear: ["DATA"] }], ({ error }) => warnings.push(error.message), () => now);
  await poll();

  test("writes the same rows through the Linear SDK, with a blocked-by link for each blocking relation and none for another relation", () => {
    expect(db.query("SELECT count(*) AS n FROM issue WHERE tracker = 'linear'").get()).toEqual({ n: 63 });
    expect(db.query("SELECT count(*) AS n FROM project WHERE tracker = 'linear'").get()).toEqual({ n: 15 });
    expect(db.query("SELECT key, url, state FROM issue WHERE key = 'DATA-154'").get()).toEqual({ key: "DATA-154", url: "https://linear.app/acme/issue/DATA-154", state: "open" });
    expect(db.query("SELECT count(*) AS n FROM blocked_by").get()).toEqual({ n: 14 });
    // One read of the open Issues of the team, and one read of their Projects by ID.
    expect(linear.requests).toHaveLength(2);
    expect(warnings).toEqual([]);
  });

  test("writes the labels of each Issue", () => {
    expect(db.query("SELECT labels FROM issue WHERE key = 'DATA-132'").get()).toEqual({ labels: '["Label 1","Label 4","Label 3"]' });
    expect(labeled(db, "Label 7")).toEqual([
      "https://linear.app/acme/issue/DATA-103",
      "https://linear.app/acme/issue/DATA-102",
      "https://linear.app/acme/issue/DATA-101",
    ]);
  });

  test("writes one signal for each Issue, each Project, and each blocked-by link", () => {
    expect(signals(db)).toHaveLength(63 + 15 + 14);
    expect(signals(db)).toContain("DATA-117 blocks DATA-154");
  });

  test("the board shows an Issue with no agent as blocked by the ID of each open blocker", async () => {
    expect(await stages(db)).toMatchObject({ "DATA-154": "blocked · blocked by DATA-117", "DATA-134": "blocked · blocked by DATA-133" });
  });

  test("when the blockers close, the next poll reads them again by ID, and the board shows each Issue that they blocked as ready, or blocked by its next open blocker", async () => {
    view = "now";
    now = 2;
    await poll();
    expect(linear.requests.at(-1)).toStartWith('POST /graphql {"ids":');
    expect(signals(db).slice(63 + 15 + 14)).toEqual(["DATA-133 is closed", "DATA-127 is closed", "DATA-126 is closed", "DATA-125 is closed", "DATA-119 is closed", "DATA-118 is closed"]);
    expect(await stages(db)).toMatchObject({ "DATA-134": "ready · no agent yet", "DATA-130": "blocked · blocked by DATA-124" });
    expect(warnings).toEqual([]);
  });

  test("the PR that the attachment of an Issue that has an agent closes becomes a change PR, and a PR that only contributes does not", async () => {
    startAgent(db, "DATA-159");
    startAgent(db, "DATA-154");
    now = 3;
    await poll();
    expect(db.query("SELECT github_repo, number, role, work_id, state, opened_at FROM pull_request").all()).toEqual([
      { github_repo: "acme/data", number: 1033, role: "change", work_id: 1, state: "open", opened_at: Date.parse("2026-12-09T18:00:00Z") },
    ]);
    expect(signals(db).at(-1)).toBe("PR 1033 is open, with the head commit 1033000");
    expect(warnings).toEqual([]);
  });
});

const githubNodes = z.object({ data: z.object({ nodes: z.array(z.record(z.string(), z.unknown())) }) });
/** The IDs of a read by ID, from the request. */
const askedIds = (request: string) => z.object({ ids: z.array(z.string()) }).parse(JSON.parse(request.slice("POST /graphql ".length))).ids;
const rowColumns = "SELECT issue.key, issue.title, issue.body, issue.url, issue.state, issue.labels, project.title AS project FROM issue LEFT JOIN issue_project ON issue_project.issue_id = issue.id AND issue_project.position = 0 LEFT JOIN project ON project.id = issue_project.project_id";
const givenNode = z.object({
  number: z.number(),
  title: z.string(),
  body: z.string(),
  url: z.string(),
  state: z.enum(["OPEN", "CLOSED"]),
  labels: z.object({ nodes: z.array(z.object({ name: z.string() })) }),
  projectItems: z.object({ nodes: z.array(z.object({ project: z.object({ title: z.string() }) })) }),
});
/** The columns of the row of a GitHub Issue as the node of GitHub gives them. */
function rowOfNode(node: unknown) {
  const given = givenNode.parse(node);
  return {
    key: `#${given.number}`,
    title: given.title,
    body: given.body,
    url: given.url,
    state: given.state === "OPEN" ? "open" : "closed",
    labels: JSON.stringify(given.labels.nodes.map(({ name }) => name)),
    project: given.projectItems.nodes[0]?.project.title ?? null,
  };
}

/** A GitHub Issue as GitHub gives it, with no label, assignee, milestone, Project, or PR. */
function githubNode(repo: string, number: number, fields: Record<string, unknown> = {}) {
  return {
    id: `I_${repo.replace("/", "_")}_${number}`,
    number,
    title: `Issue ${number} of ${repo}`,
    body: "",
    url: `https://github.com/${repo}/issues/${number}`,
    state: "OPEN",
    updatedAt: "2026-12-17T00:00:00Z",
    repository: { nameWithOwner: repo },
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
const openRead = (nodes: unknown[]) => ({ data: { repository: { issues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes } } } });
const idReads = (github: ReturnType<typeof fakeGitHub>) => github.requests.filter(({ request }) => request.startsWith('POST /graphql {"ids":')).length;

describe("a read by ID of the GitHub Issues that left the open read of GClunies/lander", async () => {
  const responses = await recording("github-GClunies-lander-issues");
  const before = githubBefore(responses);
  const recorded = githubNodes.parse(Object.entries(responses).find(([request]) => request.startsWith('POST /graphql {"ids":'))?.[1]).data.nodes;
  const idOf = (number: number) => String(recorded.find((node) => node.number === number)?.id);
  const [deleted, transferred] = [idOf(4), idOf(7)];
  const answers = (request: string) => {
    const ids = askedIds(request);
    const nodes = ids.map((id) => {
      if (id === deleted) return null;
      const node = recorded.find((other) => other.id === id);
      return id === transferred ? { ...node, id: "I_kwDOAcmeOther12", number: 12, url: "https://github.com/acme/other/issues/12", repository: { nameWithOwner: "acme/other" } } : node;
    });
    // The answer of GitHub for a deleted Issue: null in its place, and an error of the type NOT_FOUND.
    return { data: { nodes }, errors: [{ type: "NOT_FOUND", path: ["nodes", ids.indexOf(deleted)], message: `Could not resolve to a node with the global id of '${deleted}'.` }] };
  };
  let view: "before" | "now" = "before";
  const github = fakeGitHub(withProjects((request) => {
    if (request.startsWith('POST /graphql {"owner":') && view === "before") return before;
    return request.startsWith('POST /graphql {"ids":') ? answers(request) : (githubComments(request) ?? responses[request]);
  }));
  const db = openDatabase(":memory:");
  let now = 1;
  const poll = () => pollIssues(db, { github: github.github, linear: noLinear }, [{ name: "lander", github: ["GClunies/lander"], linear: [] }], ({ error }) => github.warnings.push(error.message), () => now);
  await poll();
  startAgent(db, "#4");
  startAgent(db, "#7");
  const deletedRow = db.query(`${rowColumns} WHERE issue.key = '#4'`).get();
  view = "now";
  now = 2;
  await poll();

  test("a deleted Issue closes with a signal that says so, and each other Issue of the batch is written as GitHub gives it", () => {
    expect(db.query(`${rowColumns} WHERE issue.key = '#4'`).get()).toEqual({ ...Object(deletedRow), state: "closed" });
    const siblings = [9, 11, 12, 13, 14, 24];
    expect(db.query(`${rowColumns} WHERE issue.key IN (${siblings.map((n) => `'#${n}'`).join(", ")}) ORDER BY issue.id`).all()).toEqual(
      siblings.map((number) => rowOfNode(recorded.find((node) => node.number === number))),
    );
    expect(db.query<{ fact: string }, []>("SELECT fact FROM signal WHERE observed_at = 2 ORDER BY id").all().map((s) => s.fact)).toEqual([
      "#4 was deleted",
      "#7 moved to acme/other as #12",
      "#9 is closed",
      "#11 is closed",
      "#12 is closed",
      "#13 is closed",
      "#14 is closed",
      "#24 is closed",
    ]);
    expect(github.warnings).toEqual([]);
  });

  test("a transferred Issue closes its old row, and the Issue in a repository outside the config gets no row", () => {
    expect(db.query("SELECT key, state, url FROM issue WHERE source_id = ?").get(transferred)).toEqual({ key: "#7", state: "closed", url: "https://github.com/GClunies/lander/issues/7" });
    expect(db.query("SELECT count(*) AS n FROM issue WHERE source_id = 'I_kwDOAcmeOther12'").get()).toEqual({ n: 0 });
    expect(db.query("SELECT count(*) AS n FROM issue WHERE state = 'open'").get()).toEqual({ n: 9 });
  });

  test("the next poll reads the closed Issues that have work again, and writes nothing", async () => {
    const changes = totalChanges(db);
    const reads = github.requests.filter(({ request }) => request.startsWith('POST /graphql {"ids":')).length;
    now = 3;
    await poll();
    // One read of the Issues by ID, and one read of the Projects of the board by ID.
    expect(github.requests.filter(({ request }) => request.startsWith('POST /graphql {"ids":'))).toHaveLength(reads + 2);
    expect(totalChanges(db)).toBe(changes);
    expect(github.warnings).toEqual([]);
  });
});

test("when the read by ID fails, each Issue that left the open read closes, and the next poll writes nothing", async () => {
  const responses = await recording("github-GClunies-lander-issues");
  const before = githubBefore(responses);
  let view: "before" | "now" = "before";
  const github = fakeGitHub(withProjects((request) => {
    if (request.startsWith('POST /graphql {"ids":')) return undefined;
    return request.startsWith('POST /graphql {"owner":') && view === "before" ? before : responses[request];
  }));
  const db = openDatabase(":memory:");
  const failures: FailedRead[] = [];
  const poll = () => pollIssues(db, { github: github.github, linear: noLinear }, [{ name: "lander", github: ["GClunies/lander"], linear: [] }], (failure) => failures.push(failure), () => 2);
  await poll();
  const count = signals(db).length;
  view = "now";
  await poll();
  expect(signals(db).slice(count)).toEqual(["#4", "#7", "#9", "#11", "#12", "#13", "#14", "#24"].map((key) => `${key} is no longer open`));
  expect(failures.map(failureOf)).toMatchObject([{ tracker: "github", source: "GClunies/lander", read: "Issues" }]);
  expect(failures[0]?.error.message).toStartWith('POST /graphql {"ids":');
  const changes = totalChanges(db);
  await poll();
  expect(totalChanges(db)).toBe(changes);
});

test("in a Repo with two sources, a source whose open read fails changes none of its rows, and the Issues of the other source close", async () => {
  const responses = await recording("github-GClunies-lander-issues");
  const before = githubBefore(responses);
  const recorded = githubNodes.parse(Object.entries(responses).find(([request]) => request.startsWith('POST /graphql {"ids":'))?.[1]).data.nodes;
  const deleted = String(recorded.find((node) => node.number === 4)?.id);
  const [closed, reopened] = [githubNode("acme/other", 101), githubNode("acme/other", 102)];
  // acme/other gives #101 as closed and #102 as open again by ID, after its open read gave neither.
  const byId = [...recorded, { ...closed, state: "CLOSED", updatedAt: "2026-12-17T01:00:00Z" }, { ...reopened, updatedAt: "2026-12-17T01:00:00Z" }];
  let failed = false;
  const github = fakeGitHub(withProjects((request) => {
    if (request.startsWith('POST /graphql {"owner":"GClunies"')) return failed ? undefined : before;
    if (request.startsWith('POST /graphql {"owner":"acme"')) return openRead(failed ? [] : [closed, reopened]);
    if (!request.startsWith('POST /graphql {"ids":')) return responses[request];
    const ids = askedIds(request);
    const nodes = ids.map((id) => (id === deleted ? null : byId.find((node) => node.id === id)));
    return { data: { nodes }, errors: [{ type: "NOT_FOUND", path: ["nodes", ids.indexOf(deleted)], message: `Could not resolve to a node with the global id of '${deleted}'.` }] };
  }));
  const db = openDatabase(":memory:");
  const failures: FailedRead[] = [];
  const poll = () => pollIssues(db, { github: github.github, linear: noLinear }, [{ name: "lander", github: ["GClunies/lander", "acme/other"], linear: [] }], (failure) => failures.push(failure), () => 1);
  await poll();
  const landerRows = () => db.query("SELECT * FROM issue WHERE url LIKE 'https://github.com/GClunies/lander/%' ORDER BY id").all();
  const lander = landerRows();
  const count = signals(db).length;
  failed = true;
  await poll();
  expect(landerRows()).toEqual(lander);
  expect(signals(db).slice(count)).toEqual(["#101 is closed", "#102 is no longer open"]);
  expect(db.query("SELECT key, state FROM issue WHERE url LIKE 'https://github.com/acme/other/%' ORDER BY id").all()).toEqual([
    { key: "#101", state: "closed" },
    { key: "#102", state: "closed" },
  ]);
  expect(failures.map(failureOf)).toEqual([
    { tracker: "github", source: "GClunies/lander", read: "Issues", message: 'POST /graphql {"owner":"GClunies","name":"lander","after":null}: GitHub answered 404.' },
  ]);
  const changes = totalChanges(db);
  await poll();
  expect(totalChanges(db)).toBe(changes);
});

test("the open Issues of a GitHub repository that a Repo of the config no longer lists close, with a signal that says so", async () => {
  const old = githubNode("acme/old", 5);
  const github = fakeGitHub((request) => {
    if (request === 'POST /graphql {"owner":"acme","name":"old","after":null}') return openRead([old]);
    return request === `POST /graphql {"ids":["${old.id}"]}` ? { data: { nodes: [old] } } : undefined;
  });
  const db = openDatabase(":memory:");
  const poll = (sources: string[]) => pollIssues(db, { github: github.github, linear: noLinear }, [{ name: "lander", github: sources, linear: [] }], ({ error }) => github.warnings.push(error.message), () => 1);
  await poll(["acme/old"]);
  const count = signals(db).length;
  await poll([]);
  expect(signals(db).slice(count)).toEqual(["#5 is in acme/old, which the config does not name"]);
  expect(db.query("SELECT key, state FROM issue").all()).toEqual([{ key: "#5", state: "closed" }]);
  const [changes, requests] = [totalChanges(db), github.requests.length];
  await poll([]);
  expect(totalChanges(db)).toBe(changes);
  expect(github.requests).toHaveLength(requests);
  expect(github.warnings).toEqual([]);
});

test("an Issue of a Repo that the config no longer names blocks nothing, and the next poll removes its link with a signal", async () => {
  const blocker = githubNode("acme/b", 2);
  const blocked = githubNode("acme/a", 1, { blockedBy: { nodes: [{ id: blocker.id }] } });
  const github = fakeGitHub((request) => {
    if (request === 'POST /graphql {"owner":"acme","name":"a","after":null}') return openRead([blocked]);
    return request === 'POST /graphql {"owner":"acme","name":"b","after":null}' ? openRead([blocker]) : undefined;
  });
  const db = openDatabase(":memory:");
  const lander = { name: "lander", github: ["acme/a"], linear: [] };
  const poll = (repos: (typeof lander)[]) => pollIssues(db, { github: github.github, linear: noLinear }, repos, ({ error }) => github.warnings.push(error.message), () => 1);
  await poll([lander, { name: "other", github: ["acme/b"], linear: [] }]);
  expect(signals(db)).toContain("#2 blocks #1");
  const count = signals(db).length;
  await poll([lander]);
  expect(signals(db).slice(count)).toEqual(["#2 no longer blocks #1"]);
  expect(db.query("SELECT count(*) AS n FROM blocked_by").get()).toEqual({ n: 0 });
  const changes = totalChanges(db);
  await poll([lander]);
  expect(totalChanges(db)).toBe(changes);
  expect(idReads(github)).toBe(0);
  expect(github.warnings).toEqual([]);
});

describe("a read by ID of the Linear Issues that left the open read of the team DATA", async () => {
  const responses = await recording("linear-DATA-issues");
  const before = linearBefore(responses);
  const nodeOf = (key: string) => ({ ...before.data.issues.nodes.find((node) => node.identifier === key), trashed: null, archivedAt: null });
  const gone = ["DATA-160", "DATA-157", "DATA-155", "DATA-151"];
  const now = { data: { issues: { ...before.data.issues, nodes: before.data.issues.nodes.filter((node) => !gone.includes(String(node.identifier))) } } };
  // Each of these Issues is in a backlog state. Linear leaves out DATA-151, because it was purged.
  const answers = [
    { ...nodeOf("DATA-160"), trashed: true, archivedAt: "2026-12-16T00:59:45.783Z" },
    { ...nodeOf("DATA-157"), archivedAt: "2026-12-16T01:00:00.000Z", estimate: 8 },
    { ...nodeOf("DATA-155"), identifier: "OPS-12", url: "https://linear.app/acme/issue/OPS-12", team: { key: "OPS" } },
  ];
  let view = before;
  const linear = fakeLinear(withProjects((request) => {
    if (request.startsWith('POST /graphql {"team":')) return view;
    return request.startsWith('POST /graphql {"ids":') ? { data: { issues: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: answers } } } : undefined;
  }));
  afterAll(() => linear.stop());
  const db = openDatabase(":memory:");
  const warnings: string[] = [];
  let at = 1;
  const poll = () => pollIssues(db, { github: fakeGitHub(() => undefined).github, linear: linear.linear }, [{ name: "data", github: [], linear: ["DATA"] }], ({ error }) => warnings.push(error.message), () => at);
  await poll();
  view = now;
  at = 2;
  await poll();

  test("a trashed, an archived, a moved, and a purged Issue each close with one signal that says why, and the read by ID writes the estimate of an Issue that it gives", () => {
    expect(db.query<{ fact: string }, []>("SELECT fact FROM signal WHERE observed_at = 2 ORDER BY id").all().map((s) => s.fact)).toEqual([
      "DATA-155 moved to OPS as OPS-12",
      "DATA-151 was deleted",
      "DATA-160 was trashed",
      "DATA-157 was archived",
    ]);
    expect(db.query("SELECT key, state, estimate FROM issue WHERE key IN ('DATA-160', 'DATA-157', 'DATA-155', 'DATA-151') ORDER BY id").all()).toEqual(gone.map((key) => ({ key, state: "closed", estimate: key === "DATA-157" ? 8 : null })));
    expect(warnings).toEqual([]);
  });

  test("a second poll with the same answers writes nothing", async () => {
    const changes = totalChanges(db);
    at = 3;
    await poll();
    expect(totalChanges(db)).toBe(changes);
  });
});
