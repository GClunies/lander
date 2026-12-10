import type { Database } from "bun:sqlite";
import { afterAll, describe, expect, test } from "bun:test";
import type { Config } from "../../src/core/config/load.ts";
import { openDatabase } from "../../src/core/database.ts";
import { readWork } from "../../src/core/work.ts";
import { pollIssues } from "../../src/telemetry/tracker/issues.ts";
import { githubBefore, linearBefore } from "./before.ts";
import { fakeGitHub, recording } from "./fake-github.ts";
import { fakeLinear, noLinear } from "./fake-linear.ts";

const signals = (db: Database) => db.query<{ fact: string }, []>("SELECT fact FROM signal ORDER BY id").all().map((s) => s.fact);
const totalChanges = (db: Database) => db.query<{ n: number }, []>("SELECT total_changes() AS n").get()?.n;
/** The stage of each Issue on the board, by its key, from the rows that the board reads. */
const noAutoMissions: Config["mission"] = { harness: "flywheel", auto_resume: true, auto_start_label: undefined, max_auto_missions: undefined };
const stages = (db: Database) => Object.fromEntries(readWork(db, noAutoMissions).issues.map((issue) => [issue.key, `${issue.stage.kind} · ${issue.stage.reason}`]));

/** Gives the Issue a payload in a new mission of its Repo. */
function startMission(db: Database, key: string): void {
  db.run("INSERT INTO mission (repo_id, harness) SELECT repo_id, 'fake' FROM issue WHERE key = ?", [key]);
  db.run("INSERT INTO payload (mission_id, issue_id) SELECT last_insert_rowid(), id FROM issue WHERE key = ?", [key]);
}


describe("a poll of the Issues of GClunies/lander", async () => {
  const responses = await recording("github-GClunies-lander-issues");
  const before = githubBefore(responses);
  let view: "before" | "now" = "before";
  const github = fakeGitHub((request) => (request.startsWith('POST /graphql {"owner":') && view === "before" ? before : responses[request]));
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
    expect(db.query("SELECT count(*) AS n FROM issue WHERE project_id IS NOT NULL").get()).toEqual({ n: 21 });
    const blockersOf = (key: string) =>
      db
        .query<{ key: string }, [string]>("SELECT blocker.key FROM blocked_by JOIN issue ON issue.id = blocked_by.issue_id JOIN issue AS blocker ON blocker.id = blocked_by.blocker_id WHERE issue.key = ? ORDER BY blocker.key")
        .all(key)
        .map((row) => row.key);
    expect(blockersOf("#14")).toEqual(["#33", "#5", "#7", "#8", "#9"]);
    expect(db.query("SELECT count(*) AS n FROM blocked_by").get()).toEqual({ n: 36 });
  });

  test("writes one signal for each Issue, each Project, and each blocked-by link", () => {
    expect(signals(db)).toHaveLength(21 + 1 + 36);
    expect(signals(db)).toContain("found the Project Lander");
    expect(signals(db)).toContain("#11 is open");
    expect(signals(db)).toContain("#7 blocks #11");
    expect(github.warnings).toEqual([]);
  });

  test("the board shows an Issue with no mission as planned, blocked by the ID of each open blocker", () => {
    expect(stages(db)).toMatchObject({ "#11": "planned · blocked by #7", "#14": "planned · blocked by #33, #5, #7, #8, #9", "#33": "planned · no mission yet" });
  });

  test("a second poll that sees no change writes nothing", async () => {
    const changes = totalChanges(db);
    await poll();
    expect(totalChanges(db)).toBe(changes);
  });

  test("when the blockers close, the next poll reads them again, and the board shows each Issue that they blocked as planned", async () => {
    view = "now";
    now = 2;
    await poll();
    expect(db.query<{ fact: string }, []>("SELECT fact FROM signal WHERE observed_at = 2 ORDER BY id").all().map((s) => s.fact)).toEqual([
      "#4 is closed",
      "#5 is closed",
      "#7 is closed",
      "#8 is closed",
      "#9 is closed",
      "#24 is closed",
    ]);
    expect(stages(db)).toMatchObject({ "#11": "planned · no mission yet", "#14": "planned · blocked by #33", "#34": "planned · blocked by #33" });
    expect(github.warnings).toEqual([]);
  });

  test("the PR that closes an Issue with a payload becomes a change PR of the payload, and an Issue with no payload gets no PR row", async () => {
    startMission(db, "#33");
    now = 3;
    await poll();
    expect(db.query("SELECT github_repo, number, role, payload_id, state FROM pull_request").all()).toEqual([
      { github_repo: "GClunies/lander", number: 41, role: "change", payload_id: 1, state: "open" },
    ]);
    expect(signals(db).at(-1)).toMatch(/^PR 41 is open, with the head commit [0-9a-f]{7}$/);
    const changes = totalChanges(db);
    await poll();
    expect(totalChanges(db)).toBe(changes);
    expect(github.warnings).toEqual([]);
  });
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
          state: "open",
          head: { sha: "1033000000000000000000000000000000000000" },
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
