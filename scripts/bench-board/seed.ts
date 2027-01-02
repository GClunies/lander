import type { Database } from "bun:sqlite";
import { join } from "node:path";
import { openUserDatabase } from "../../src/core/database.ts";
import type { ScaleName, SeedCounts } from "./types.ts";

const scales: Record<ScaleName, SeedCounts> = {
  small: { repos: 2, projects: 2, issues: 10, pullRequests: 4, checkRuns: 8, comments: 20, agents: 2, signals: 16, reviewCandidates: 3, backgroundCommits: false },
  heavy: { repos: 4, projects: 8, issues: 200, pullRequests: 50, checkRuns: 150, comments: 500, agents: 20, signals: 400, reviewCandidates: 15, backgroundCommits: false },
  // One signal per agent leaves time between full reads for the board to handle keys under one-second writes.
  stress: { repos: 6, projects: 16, issues: 1000, pullRequests: 200, checkRuns: 600, comments: 2000, agents: 50, signals: 50, reviewCandidates: 30, backgroundCommits: true },
};

const epoch = Date.UTC(2026, 0, 1);
const rungs = ["dev", "prod"];

function mulberry32(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let value = Math.imul(seed ^ (seed >>> 15), seed | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 2 ** 32;
  };
}

function repo(id: number) {
  const name = `app${id}`;
  return { id, name, github: `acme/${name}`, linear: name.toUpperCase() };
}

// Each PR shares its ID with its Issue, work and thread. Cycle through agents first so each agent stays in one Repo.
function assignment(id: number, counts: SeedCounts) {
  const agentId = (id - 1) % counts.agents + 1;
  const entry = repo((agentId - 1) % counts.repos + 1);
  return { agentId, entry, number: counts.issues + id, merged: id % 4 === 0 };
}

function issueBody(title: string): string {
  const cases = ["a new account", "an existing account", "a shared workspace", "a slow connection", "a page refresh", "a second tab"];
  return [
    `## ${title}`,
    "",
    "Customers sometimes see the previous account's data after they switch workspaces.",
    "Use the active account when requesting data and discard responses from older requests.",
    "",
    "## Acceptance checks",
    ...cases.flatMap((example) => [
      "",
      `### With ${example}`,
      "- Switch workspaces while the first request is in flight.",
      "- Confirm that the visible data belongs to the selected workspace.",
    ]),
  ].join("\n");
}

const started = { id: "started", name: "In progress" };
const planned = { id: "planned", name: "Todo" };

function seedRepos(db: Database, counts: SeedCounts) {
  const addRepo = db.query("INSERT INTO repo (id, name) VALUES (?, ?)");
  const rung = db.query("INSERT INTO rung (repo_id, name) VALUES (?, ?)");
  const option = db.query("INSERT INTO option (tracker, source, kind, source_id, name) VALUES (?, ?, ?, ?, ?)");
  for (let id = 1; id <= counts.repos; id++) {
    const entry = repo(id);
    addRepo.run(id, entry.name);
    for (const name of rungs) rung.run(id, name);
    for (const tracker of ["github", "linear"] as const) {
      for (const status of [started, planned]) option.run(tracker, entry[tracker], "status", status.id, status.name);
      option.run(tracker, entry[tracker], "label", "bug", "bug");
      option.run(tracker, entry[tracker], "person", "sam", "Sam");
    }
    for (let estimate = 1; estimate <= 5; estimate++) option.run("linear", entry.linear, "estimate", String(estimate), String(estimate));
  }
  const project = db.query("INSERT INTO project (id, tracker, source_id, title, url) VALUES (?, ?, ?, ?, ?)");
  for (let id = 1; id <= counts.projects; id++) {
    const url = id % 2 ? `https://linear.app/acme/project/${id}` : `https://github.com/orgs/acme/projects/${id}`;
    project.run(id, id % 2 ? "linear" : "github", `project-${id}`, `Release ${String(id).padStart(2, "0")}`, url);
  }
}

function seedIssues(db: Database, counts: SeedCounts) {
  const random = mulberry32(0x5eed0325);
  const issue = db.query(`INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state, status, status_position, phase, labels, assignees, priority, estimate, due_date)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, 1, ?, '["bug"]', '[{"id":"sam","name":"Sam"}]', ?, ?, ?)`);
  const membership = db.query("INSERT INTO issue_project (issue_id, project_id, position) VALUES (?, ?, 0)");
  const blocked = db.query("INSERT INTO blocked_by (issue_id, blocker_id) VALUES (?, ?)");
  const previous = new Map<string, number>();
  const topics = ["invoice", "export", "retry", "login"];
  for (let index = 0; index < counts.issues; index++) {
    const id = index + 1;
    const { entry } = assignment(id, counts);
    const project = index % counts.projects + 1;
    const linear = project % 2 === 1;
    const tracker = linear ? "linear" : "github";
    const source = entry[tracker];
    const key = linear ? `${source}-${id}` : `#${id}`;
    const url = linear ? `https://linear.app/acme/issue/${key}` : `https://github.com/${source}/issues/${id}`;
    const title = `Fix ${topics[index % topics.length]} data after switching accounts`;
    const status = id <= counts.pullRequests ? started : planned;
    issue.run(id, entry.id, tracker, source, `issue-${id}`, key, title, issueBody(title), url, JSON.stringify(status), status.id,
      linear ? Math.floor(random() * 5) : null, linear ? Math.floor(random() * 5) + 1 : null, linear ? "2026-02-01" : null);
    membership.run(id, project);
    const blocker = previous.get(source);
    if (blocker && id > counts.pullRequests && random() < 0.35) blocked.run(id, blocker);
    previous.set(source, id);
  }
}

function seedChanges(db: Database, counts: SeedCounts) {
  const agent = db.query(`INSERT INTO agent (id, repo_id, harness, started_at, block, folder, session) VALUES (?, ?, 'bench', ?, ?, ?, ?)`);
  const work = db.query("INSERT INTO work (id, agent_id, issue_id) VALUES (?, ?, ?)");
  const pr = db.query(`INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state, merge_sha, push_runs_read)
    VALUES (?, ?, ?, 'change', ?, ?, ?, ?, ?, ?, ?)`);
  const check = db.query("INSERT INTO check_run (pull_request_id, commit_sha, name, state) VALUES (?, ?, ?, ?)");
  const review = db.query(`INSERT INTO review (source_id, pull_request_id, author, author_kind, state, submitted_at) VALUES (?, ?, 'mira', 'person', ?, ?)`);
  const thread = db.query("INSERT INTO thread (id, source_id, pull_request_id, resolved) VALUES (?, ?, ?, ?)");
  const deploy = db.query("INSERT INTO deployment (rung_id, commit_sha) SELECT id, ? FROM rung WHERE repo_id = ?");
  const qa = db.query("INSERT INTO qa_run (work_id, rung_id, commit_sha, result, reported_at) SELECT ?, id, ?, 'pass', ? FROM rung WHERE repo_id = ?");
  const states = ["running", "failed", "queued", "passed"];
  for (let index = 0; index < counts.pullRequests; index++) {
    const id = index + 1;
    const { agentId, entry, number, merged } = assignment(id, counts);
    if (id === agentId) agent.run(id, entry.id, epoch, `block-${id}`, `/bench/${id}`, `session-${id}`);
    work.run(id, agentId, id);
    const head = `head-${id}`;
    const merge = merged ? `merge-${id}` : null;
    const opened = epoch + id * 1000;
    pr.run(id, entry.github, number, id, opened, head, opened, merged ? "merged" : "open", merge, Number(merged));
    for (let n = 0; index + n * counts.pullRequests < counts.checkRuns; n++) {
      check.run(id, head, `test-${n}`, n === 0 ? states[index % states.length]! : "passed");
    }
    review.run(`review-${id}`, id, merged ? "approved" : "commented", opened + 100);
    thread.run(id, `thread-${id}`, id, Number(merged));
    if (merged) {
      deploy.run(merge, entry.id);
      qa.run(id, merge, opened + 500, entry.id);
    }
  }
}

function seedActivity(db: Database, counts: SeedCounts) {
  const comment = db.query(`INSERT INTO comment (source_id, pull_request_id, thread_id, issue_id, agent_id, author, author_kind, body, posted_at)
    VALUES (?, ?, ?, ?, ?, 'sam', 'person', ?, ?)`);
  for (let i = 0; i < counts.comments; i++) {
    const id = i % counts.pullRequests + 1;
    comment.run(`comment-${i}`, i % 3 === 0 ? id : null, i % 3 === 1 ? id : null, i % 3 === 2 ? id : null,
      assignment(id, counts).agentId, `Checked the account change in build ${i}.`, epoch + 500_000 + i);
  }
  const signal = db.query("INSERT INTO signal (id, source_id, step, observed_at, pull_request_id, origin, fact, url) VALUES (?, ?, ?, ?, ?, 'GitHub', ?, ?)");
  const delivery = db.query("INSERT INTO delivery (signal_id, agent_id) VALUES (?, ?)");
  const steps = ["opened", "ready", "pr", "ci", "review", "merged", "qa", "done"];
  for (let i = 0; i < counts.signals; i++) {
    const id = i % counts.pullRequests + 1;
    const { agentId, entry, number, merged } = assignment(id, counts);
    const step = steps[Math.floor(i / counts.pullRequests) % (merged ? steps.length : 5)]!;
    signal.run(i + 1, `signal-${i}`, step, epoch + 600_000 + i, id, `PR ${number}: ${step}`, `https://github.com/${entry.github}/pull/${number}`);
    delivery.run(i + 1, agentId);
  }
  const candidate = db.query(`INSERT INTO review_candidate (github_repo, number, title, author, url, opened_at, mine, requested, teams, paths)
    VALUES (?, ?, ?, 'alex', ?, ?, 0, 1, '[]', '["src/account.ts"]')`);
  for (let i = 0; i < counts.reviewCandidates; i++) {
    const { github } = repo(i % counts.repos + 1);
    const number = counts.issues + counts.pullRequests + i + 1;
    candidate.run(github, number, `Update account settings for release ${i + 1}`, `https://github.com/${github}/pull/${number}`, epoch + i);
  }
}

/** Populate an empty benchmark home and return the paths and first visible Issue. File and database errors reject the call. */
export async function seedScaleHome(home: string, scale: ScaleName) {
  const start = performance.now();
  const counts = scales[scale];
  const configFile = join(home, ".config/lander/config.toml");
  const config = ["[review_queue]\nenabled = true"];
  const repoConfig = rungs.map((name) => `[[rungs]]\nname = "${name}"\nlive = [{ kind = "branch", branch = "${name}" }]\npromote = { kind = "none" }\n`).join("\n");
  for (let id = 1; id <= counts.repos; id++) {
    const { name, github, linear } = repo(id);
    const path = join(home, "repos", name);
    await Bun.write(join(path, ".lander.toml"), repoConfig);
    config.push(`[[repos]]\npath = ${JSON.stringify(path)}\ngithub = ["${github}"]\nlinear = ["${linear}"]`);
  }
  await Bun.write(configFile, `${config.join("\n\n")}\n`);
  const db = openUserDatabase(home);
  try {
    db.transaction(() => {
      seedRepos(db, counts);
      seedIssues(db, counts);
      seedChanges(db, counts);
      seedActivity(db, counts);
    })();
    const first = db.query<{ id: number; key: string; title: string }, []>("SELECT id, key, title FROM issue WHERE id = 1").get()!;
    return { configFile, dbPath: db.filename, counts, firstIssueId: first.id, firstIssueKey: first.key, firstIssueTitle: first.title, setupMs: performance.now() - start };
  } finally {
    db.close();
  }
}

