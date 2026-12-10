import { expect, test } from "bun:test";
import { openDatabase } from "../../src/core/database.ts";
import { readIssueDetail, readWork } from "../../src/core/work.ts";

/** One Repo with one Project. Issue 1 has a payload with two PRs. Issue 2 has no mission, and issue 1 blocks it. */
function seeded() {
  const db = openDatabase(":memory:");
  db.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'lander');
    INSERT INTO project (id, tracker, source_id, title, url) VALUES (1, 'github', 'p1', 'Board', 'https://github.com/users/GClunies/projects/2');
    INSERT INTO issue (id, repo_id, project_id, tracker, source_id, key, title, body, url, state) VALUES
      (1, 1, 1, 'github', 'i1', '#9', 'Board: the repo view', 'The board shows each Repo.', 'https://github.com/GClunies/lander/issues/9', 'open'),
      (2, 1, NULL, 'github', 'i2', '#15', 'Board chat input', '', 'https://github.com/GClunies/lander/issues/15', 'open');
    INSERT INTO blocked_by (issue_id, blocker_id) VALUES (2, 1);
    INSERT INTO mission (id, repo_id, harness) VALUES (1, 1, 'fake');
    INSERT INTO payload (id, mission_id, issue_id) VALUES (1, 1, 1);
    INSERT INTO pull_request (id, github_repo, number, role, payload_id, opened_at, head_sha, head_committed_at, state, merge_sha) VALUES
      (1, 'GClunies/lander', 12, 'change', 1, 10, 'h1', 10, 'closed', NULL),
      (2, 'GClunies/lander', 13, 'fix', 1, 20, 'h2', 20, 'open', NULL);
    INSERT INTO check_run (pull_request_id, commit_sha, name, state) VALUES (2, 'h2', 'test', 'running');
    INSERT INTO signal (source_id, observed_at, pull_request_id, issue_id, fact, url) VALUES
      ('s1', 100, NULL, 1, 'Issue #9 opened', 'https://github.com/GClunies/lander/issues/9'),
      ('s2', 300, 2, NULL, 'check \`test\` started on PR 13', 'https://github.com/GClunies/lander/pull/13'),
      ('s3', 200, 1, NULL, 'PR 12 closed', 'https://github.com/GClunies/lander/pull/12'),
      ('s4', 900, NULL, 2, 'Issue #15 opened', 'https://github.com/GClunies/lander/issues/15');
  `);
  return db;
}

test("the work has each Repo, Project, and Issue, the stage of each Issue, the time of its newest signal, and the blocked-by links", () => {
  expect(readWork(seeded())).toEqual({
    repos: [{ id: 1, name: "lander" }],
    projects: [{ id: 1, title: "Board", url: "https://github.com/users/GClunies/projects/2" }],
    issues: [
      {
        id: 1,
        repo_id: 1,
        project_id: 1,
        key: "#9",
        title: "Board: the repo view",
        body: "The board shows each Repo.",
        url: "https://github.com/GClunies/lander/issues/9",
        stage: { kind: "ci", reason: "waiting for CI: check `test` is running" },
        changed_at: 300,
      },
      {
        id: 2,
        repo_id: 1,
        project_id: null,
        key: "#15",
        title: "Board chat input",
        body: "",
        url: "https://github.com/GClunies/lander/issues/15",
        stage: { kind: "planned", reason: "blocked by #9" },
        changed_at: 900,
      },
    ],
    blockedBy: [{ issue_id: 2, blocker_id: 1 }],
  });
});

test("an Issue with no signal has no time of change", () => {
  const db = seeded();
  db.run("DELETE FROM signal");
  expect(readWork(db).issues.map((issue) => issue.changed_at)).toEqual([null, null]);
});

test("the detail of an Issue has its PRs and its signals, newest first, and no signal of another Issue", () => {
  expect(readIssueDetail(seeded(), 1)).toEqual({
    pullRequests: [
      { number: 13, url: "https://github.com/GClunies/lander/pull/13", state: "open" },
      { number: 12, url: "https://github.com/GClunies/lander/pull/12", state: "closed" },
    ],
    signals: [
      { observed_at: 300, fact: "check `test` started on PR 13", url: "https://github.com/GClunies/lander/pull/13" },
      { observed_at: 200, fact: "PR 12 closed", url: "https://github.com/GClunies/lander/pull/12" },
      { observed_at: 100, fact: "Issue #9 opened", url: "https://github.com/GClunies/lander/issues/9" },
    ],
  });
});
