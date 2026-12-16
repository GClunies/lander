import type { Database } from "bun:sqlite";
import { afterAll, describe, expect, test } from "bun:test";
import { checkConfig } from "../../../src/core/config/load.ts";
import { openDatabase } from "../../../src/core/database.ts";
import { autoQueue, forgetMission } from "../../../src/core/mission.ts";
import { readWork } from "../../../src/core/work.ts";
import { pollIssues } from "../../../src/telemetry/tracker/issues.ts";
import { githubBefore, githubLabeled, linearBefore } from "./before.ts";
import { fakeGitHub, recording } from "../fake-github.ts";
import { fakeLinear, noLinear } from "./fake-linear.ts";

const signals = (db: Database) => db.query<{ fact: string }, []>("SELECT fact FROM signal ORDER BY id").all().map((s) => s.fact);
const totalChanges = (db: Database) => db.query<{ n: number }, []>("SELECT total_changes() AS n").get()?.n;
/** The stage of each Issue on the board, by its key, from the rows that the board reads. */
/** The default config, with no Repo and no auto missions. */
const noAutoMissions = await checkConfig("config.toml", "");
const stages = (db: Database) => Object.fromEntries(readWork(db, noAutoMissions).issues.map((issue) => [issue.key, `${issue.stage.kind} · ${issue.stage.reason}`]));

/** Gives the Issue a payload in a new mission of its Repo. */
function startMission(db: Database, key: string): void {
  db.run("INSERT INTO mission (repo_id, harness) SELECT repo_id, 'fake' FROM issue WHERE key = ?", [key]);
  db.run("INSERT INTO payload (mission_id, issue_id) SELECT last_insert_rowid(), id FROM issue WHERE key = ?", [key]);
}


describe("a poll of the Issues of GClunies/lander", async () => {
  const responses = await recording("github-GClunies-lander-issues");
  const views = { before: githubBefore(responses), labeled: githubLabeled(responses, 15, "lander") };
  let view: "before" | "now" | "labeled" = "before";
  const github = fakeGitHub((request) => (request.startsWith('POST /graphql {"owner":') && view !== "now" ? views[view] : responses[request]));
  const db = openDatabase(":memory:");
  let now = 1;
  const poll = () => pollIssues(db, { github: github.github, linear: noLinear }, [{ name: "lander", github: ["GClunies/lander"], linear: [] }], (message) => github.warnings.push(message), () => now);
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
    expect(db.query("SELECT count(*) AS n FROM issue WHERE project_id IS NOT NULL").get()).toEqual({ n: 17 });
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

  test("the board shows an Issue with no mission as planned, blocked by the ID of each open blocker", () => {
    expect(stages(db)).toMatchObject({ "#11": "planned · blocked by #7", "#14": "planned · blocked by #7, #9", "#12": "planned · no mission yet" });
  });

  test("a second poll that sees no change writes nothing", async () => {
    const changes = totalChanges(db);
    await poll();
    expect(totalChanges(db)).toBe(changes);
  });

  test("the PR that closes an Issue with a payload becomes a change PR of the payload, and an Issue with no payload gets no PR row", async () => {
    startMission(db, "#14");
    now = 2;
    await poll();
    expect(db.query("SELECT github_repo, number, role, payload_id, state FROM pull_request").all()).toEqual([
      { github_repo: "GClunies/lander", number: 50, role: "change", payload_id: 1, state: "merged" },
    ]);
    expect(signals(db).at(-1)).toMatch(/^PR 50 merged as [0-9a-f]{7}$/);
    const changes = totalChanges(db);
    await poll();
    expect(totalChanges(db)).toBe(changes);
    expect(github.warnings).toEqual([]);
  });

  test("when the blockers close, the next poll reads them again, and the board shows each Issue that they blocked as planned", async () => {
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
    expect(stages(db)).toMatchObject({ "#15": "planned · no mission yet", "#20": "planned · blocked by #16" });
    expect(github.warnings).toEqual([]);
  });

  test("a label that the user gives an Issue reaches its row on the next poll, so the Issue is in the queue of auto missions", async () => {
    expect(autoQueue(db, "lander").ready).toEqual([]);
    view = "labeled";
    now = 4;
    await poll();
    expect(autoQueue(db, "lander").ready.map(({ url }) => url)).toEqual(["https://github.com/GClunies/lander/issues/15"]);
    expect(signals(db).at(-1)).toBe("#15 changed");
    const changes = totalChanges(db);
    await poll();
    expect(totalChanges(db)).toBe(changes);
    expect(github.warnings).toEqual([]);
  });
});

test("a PR whose payload the cleanup of a failed start removes while telemetry reads the PR gets no row, and the poll goes on", async () => {
  const responses = await recording("github-GClunies-lander-issues");
  const before = githubBefore(responses);
  const db = openDatabase(":memory:");
  const github = fakeGitHub((request) => {
    // The start of the mission of #14 failed, and its cleanup removes the mission with its payload while telemetry reads the PR of #14.
    if (request === "GET /repos/GClunies/lander/pulls/50") forgetMission(db, 1);
    return request.startsWith('POST /graphql {"owner":') ? before : responses[request];
  });
  const poll = () => pollIssues(db, { github: github.github, linear: noLinear }, [{ name: "lander", github: ["GClunies/lander"], linear: [] }], (message) => github.warnings.push(message), () => 1);
  await poll();
  startMission(db, "#14");
  await poll();
  expect(db.query("SELECT count(*) AS n FROM pull_request").get()).toEqual({ n: 0 });
  expect(github.warnings).toEqual([]);
});

describe("a poll of the Issues of the Linear team DATA", async () => {
  const responses = await recording("linear-DATA-issues");
  const before = linearBefore(responses);
  let view: "before" | "now" = "before";
  const linear = fakeLinear((request) => (request.startsWith('POST /graphql {"team":') && view === "before" ? before : responses[request]));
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
          head: { sha: "1033000000000000000000000000000000000000", ref: "data-159", repo: { full_name: "acme/data" } },
          merged: false,
        },
        "GET /repos/acme/data/git/commits/1033000000000000000000000000000000000000": { committer: { date: "2026-12-09T18:00:00Z" } },
      })[request],
  );
  const db = openDatabase(":memory:");
  const warnings: string[] = [];
  let now = 1;
  const poll = () => pollIssues(db, { github: github.github, linear: linear.linear }, [{ name: "data", github: [], linear: ["DATA"] }], (message) => warnings.push(message), () => now);
  await poll();

  test("writes the same rows through the Linear SDK, with a blocked-by link for each blocking relation and none for another relation", () => {
    expect(db.query("SELECT count(*) AS n FROM issue WHERE tracker = 'linear'").get()).toEqual({ n: 63 });
    expect(db.query("SELECT count(*) AS n FROM project WHERE tracker = 'linear'").get()).toEqual({ n: 15 });
    expect(db.query("SELECT key, url, state FROM issue WHERE key = 'DATA-154'").get()).toEqual({ key: "DATA-154", url: "https://linear.app/acme/issue/DATA-154", state: "open" });
    expect(db.query("SELECT count(*) AS n FROM blocked_by").get()).toEqual({ n: 14 });
    expect(linear.requests).toHaveLength(1);
    expect(warnings).toEqual([]);
  });

  test("writes the labels of each Issue, so that each open Issue with the label of auto_start_label and no blocker is in the queue of auto missions", () => {
    expect(db.query("SELECT labels FROM issue WHERE key = 'DATA-132'").get()).toEqual({ labels: '["Label 1","Label 4","Label 3"]' });
    expect(autoQueue(db, "Label 7").ready.map(({ url }) => url)).toEqual([
      "https://linear.app/acme/issue/DATA-103",
      "https://linear.app/acme/issue/DATA-102",
      "https://linear.app/acme/issue/DATA-101",
    ]);
  });

  test("writes one signal for each Issue, each Project, and each blocked-by link", () => {
    expect(signals(db)).toHaveLength(63 + 15 + 14);
    expect(signals(db)).toContain("DATA-117 blocks DATA-154");
  });

  test("the board shows an Issue with no mission as planned, blocked by the ID of each open blocker", () => {
    expect(stages(db)).toMatchObject({ "DATA-154": "planned · blocked by DATA-117", "DATA-134": "planned · blocked by DATA-133" });
  });

  test("when the blockers close, the next poll reads them again by ID, and the board shows each Issue that they blocked as planned", async () => {
    view = "now";
    now = 2;
    await poll();
    expect(linear.requests.at(-1)).toStartWith('POST /graphql {"ids":');
    expect(signals(db).slice(63 + 15 + 14)).toEqual(["DATA-133 is closed", "DATA-127 is closed", "DATA-126 is closed", "DATA-125 is closed", "DATA-119 is closed", "DATA-118 is closed"]);
    expect(stages(db)).toMatchObject({ "DATA-134": "planned · no mission yet", "DATA-130": "planned · blocked by DATA-124" });
    expect(warnings).toEqual([]);
  });

  test("the PR that the attachment of an Issue with a payload closes becomes a change PR, and a PR that only contributes does not", async () => {
    startMission(db, "DATA-159");
    startMission(db, "DATA-154");
    now = 3;
    await poll();
    expect(db.query("SELECT github_repo, number, role, payload_id, state, opened_at FROM pull_request").all()).toEqual([
      { github_repo: "acme/data", number: 1033, role: "change", payload_id: 1, state: "open", opened_at: Date.parse("2026-12-09T18:00:00Z") },
    ]);
    expect(signals(db).at(-1)).toBe("PR 1033 is open, with the head commit 1033000");
    expect(warnings).toEqual([]);
  });
});
