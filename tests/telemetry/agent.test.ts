import type { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { join } from "node:path";
import writingSkill from "../../skills/lander-writing/SKILL.md" with { type: "text" };
import type { AbsolutePath } from "../../src/core/config/user-file.ts";
import { dataFolder } from "../../src/core/database.ts";
import { forgetAgent, readAgents } from "../../src/core/agent.ts";
import { recordSignal } from "../../src/core/signal.ts";
import { readWork } from "../../src/core/work.ts";
import { type Contact, agentOf, prepareAgent, type Target, watchContact } from "../../src/telemetry/agent.ts";
import { linkPullRequest, pollPullRequests } from "../../src/telemetry/pull-request.ts";
import { superviseAgents } from "../../src/telemetry/supervise.ts";
import { fakeGitHub, recording } from "./fake-github.ts";
import { billing, scene, startAgent, withSubagents } from "./scene.ts";

const rules = [
  "Only signals from GitHub and Linear move an Issue or request to its next stage. You cannot mark it merged, deployed, or landed. Lander delivers each new signal to you as one line with the ID of the signal, the fact, and a link, for example: [signal 7] check `test` failed on PR 12: https://github.com/acme/data/pull/12. A line that ends with (can be a repeat: telemetry stopped during its delivery) can give a fact that you got before.",
  "",
  "Answer each review thread on your PRs, from a person or a bot, with a change, a reply, or both. You need no approval of the user to reply in a thread on your PRs.",
  "",
  "Lander tells you when a PR is mergeable: CI passed, and each review thread has an answer. Then turn on auto-merge with `gh pr merge --auto`, so that GitHub decides the merge. Do not merge a PR before Lander tells you that it is mergeable.",
  "",
  "Split the work into as many parallel parts as possible, for speed and for a small context in each part.",
];
/** The link that telemetry follows from a PR to its Issue. */
const closing = "Lander follows a PR only when GitHub or Linear links it to its Issue as a PR that closes the Issue. For example, write `Closes #12` or `Closes DATA-12` in the PR body.";
/** The preference for the writing skill of Lander, which follows it at the end of the prompt. */
const landerWriting = [
  "For each PR title, PR body, thread reply, and Issue text, the user prefers the writing skill of Lander, at the end of this prompt.",
  "",
  writingSkill.trimEnd(),
];

test("a start makes a worktree on a new branch, opens one tab with the first prompt and the work skill, and writes one agent row and one work row", async () => {
  const { home, repo, db, fake, starts, control } = await scene('[harness.flywheel]\nwork_skill = "pstack:poteto-mode"\n');
  const { id, agent } = await startAgent(control, { kind: "issue", reference: "#14" }, "manual");

  const folder = join(home, ".local", "share", "lander", "worktrees", "data", "14");
  expect<unknown>(agent.folder).toBe(folder);
  expect((await Bun.$`git -C ${folder} branch --show-current`.text()).trim()).toBe("lander/14");
  expect((await Bun.$`git -C ${repo} worktree list --porcelain`.text()).split("\n")).toContain(`worktree ${await Bun.$`realpath ${folder}`.text().then((t) => t.trim())}`);

  const prompt = [
    "Your Issue is #14 of the Repo data: One agent for one Issue",
    "https://github.com/acme/data/issues/14",
    "",
    "## Acceptance criteria",
    "",
    "- [ ] A start writes one agent row.",
    "",
    "The Issue is done when the change meets each of its acceptance criteria.",
    closing,
    "",
    ...rules,
    "",
    "For the work, the user prefers the skill `pstack:poteto-mode`.",
    ...landerWriting,
  ].join("\n");
  expect<unknown>(starts).toEqual([{ command: "flywheel", folder, rexSession: "data", prompt, skill: "pstack:poteto-mode" }]);
  expect(fake.prompts(agent.session)).toEqual([prompt]);

  expect(db.query("SELECT id, repo_id, harness, start, session, block, folder, started_at FROM agent").all()).toEqual([
    { id, repo_id: 1, harness: "flywheel", start: "manual", session: agent.session, block: agent.block, folder, started_at: 1_000 },
  ]);
  expect(db.query("SELECT agent_id, issue_id, request FROM work").all()).toEqual([{ agent_id: id, issue_id: 1, request: null }]);
});

test("a start for a request with no Issue gives the request in the first prompt, with no skill when the config names none", async () => {
  const { db, starts, control } = await scene();
  const { id } = await startAgent(control, { kind: "request", repo: "data", text: "Fix the typo in the README" }, "manual");
  expect(starts.map(({ prompt, skill }) => ({ prompt, skill }))).toEqual([
    {
      prompt: [
        "Your request in the Repo data:",
        "",
        "Fix the typo in the README",
        "",
        "The request is done when the change does what it asks.",
        "Lander follows a PR only when its head branch is `lander/fix-the-typo-in-the-readme-rs`, the branch of your worktree. Open each PR of the request from that branch.",
        "",
        ...rules,
        "",
        ...landerWriting,
      ].join("\n"),
      skill: undefined,
    },
  ]);
  const folder = starts[0]?.folder ?? "";
  expect(folder.endsWith("/worktrees/data/fix-the-typo-in-the-readme-rs")).toBe(true);
  expect((await Bun.$`git -C ${folder} branch --show-current`.text()).trim()).toBe("lander/fix-the-typo-in-the-readme-rs");
  expect(db.query("SELECT branch FROM agent").all()).toEqual([{ branch: "lander/fix-the-typo-in-the-readme-rs" }]);
  expect(db.query("SELECT agent_id, issue_id, request FROM work").all()).toEqual([{ agent_id: id, issue_id: null, request: "Fix the typo in the README" }]);
});

test("the first prompt names the writing skill of the config, and gives no text of the writing skill of Lander", async () => {
  const { starts, control } = await scene('[harness.flywheel]\nwriting_skill = "simple-english"\n');
  await startAgent(control, { kind: "issue", reference: "#14" }, "manual");
  const prompt = starts[0]?.prompt ?? "";
  expect(prompt.split("\n").slice(-1)).toEqual(["For each PR title, PR body, thread reply, and Issue text, the user prefers the skill `simple-english`."]);
  expect(prompt).not.toContain(writingSkill.trimEnd());
});

test("a start fails with a reason and opens no tab for an Issue that has an agent, an unknown Issue, an Issue of a Repo that is not in the config, or an unknown Repo", async () => {
  const { db, starts, control } = await scene();
  await startAgent(control, { kind: "issue", reference: "https://github.com/acme/data/issues/14" }, "manual");
  const failure = (target: Parameters<typeof startAgent>[1]) => startAgent(control, target, "manual").then(() => "started", (error: Error) => error.message);
  // The Repo web is not in the config, so its #14 makes the key #14 name no second Issue.
  db.exec("INSERT INTO repo (id, name) VALUES (2, 'web'); INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES (2, 2, 'github', 'acme/web', 'w14', '#14', 'Site header', '', 'https://github.com/acme/web/issues/14', 'open')");
  expect(await failure({ kind: "issue", reference: "#14" })).toBe("The Issue #14 has the agent 1 already.");
  expect(await failure({ kind: "issue", reference: "https://github.com/acme/web/issues/14" })).toBe("No Issue has the key or the URL https://github.com/acme/web/issues/14.");
  expect(await failure({ kind: "issue", reference: "#99" })).toBe("No Issue has the key or the URL #99.");
  expect(await failure({ kind: "request", repo: "web", text: "Fix it" })).toBe("config.toml has no Repo with the name web. The name of a Repo is the last part of its path.");
  expect(starts).toHaveLength(1);
});

test("a fault of the checks of lander doctor for the Repo stops the start before it makes a worktree, a tab, or a row", async () => {
  const { home, db, starts, control } = await scene();
  const faultsOf = async () => [
    { fault: "Rex does not run.", repair: "rex server start" },
    { fault: "Telemetry does not run.", repair: "lander" },
  ];
  const failure = await startAgent({ ...control, faultsOf }, { kind: "issue", reference: "#14" }, "manual").then(() => "started", (error: Error) => error.message);
  expect(failure).toBe("The agent did not start. Rex does not run. Repair: rex server start Telemetry does not run. Repair: lander");
  expect(starts).toEqual([]);
  expect(await Bun.file(join(home, ".local", "share", "lander", "worktrees", "data", "14")).exists()).toBe(false);
  expect(db.query("SELECT id FROM agent").all()).toEqual([]);
});

test("two starts in one Repo never run git worktree add at the same time", async () => {
  const { home, control } = await scene();
  // A git that logs the start and the end of each worktree add, and holds each add for 300 ms.
  const shims = join(home, "shims");
  const log = join(home, "adds.log");
  await Bun.write(
    join(shims, "git"),
    `#!/bin/sh\nif [ "$3" = worktree ] && [ "$4" = add ]; then echo start >> "${log}"; sleep 0.3; "${Bun.which("git")}" "$@"; code=$?; echo end >> "${log}"; exit $code; fi\nexec "${Bun.which("git")}" "$@"\n`,
  );
  await Bun.$`chmod +x ${join(shims, "git")}`;
  const path = process.env.PATH;
  process.env.PATH = `${shims}:${path}`;
  try {
    await Promise.all([startAgent(control, { kind: "issue", reference: "#14" }, "manual"), startAgent(control, { kind: "request", repo: "data", text: "Fix the typo" }, "manual")]);
  } finally {
    process.env.PATH = path;
  }
  expect((await Bun.file(log).text()).trim().split("\n")).toEqual(["start", "end", "start", "end"]);
});

const project: Target = { kind: "project", reference: "Billing", repo: undefined };

async function until(done: () => boolean): Promise<void> {
  for (const deadline = Date.now() + 5_000; !done(); await Bun.sleep(5)) {
    if (Date.now() > deadline) throw new Error("The condition did not hold in 5 seconds.");
  }
}

const head = "a".repeat(40);
const merge = "b".repeat(40);

/** GitHub with the PRs of acme/data, each merged as `merge`. Each other request gets 404, and the poll goes on with a warning. */
function mergedGitHub(numbers = [31]) {
  const pulls = numbers.map((number) => [
    `GET /repos/acme/data/pulls/${number}`,
    { html_url: `https://github.com/acme/data/pull/${number}`, created_at: "2026-12-10T10:00:00Z", title: `PR ${number}`, body: null, state: "closed", head: { sha: head, ref: `branch-${number}`, repo: { full_name: "acme/data" } }, merged: true, merge_commit_sha: merge },
  ]);
  const responses = Object.fromEntries([...pulls, [`GET /repos/acme/data/git/commits/${head}`, { committer: { date: "2026-12-10T10:00:00Z" } }]]);
  return fakeGitHub((request) => responses[request]).github;
}

test("a Project start writes one agent row and one work row for each open Issue of the Project that has no agent, and the first prompt gives the Issues, the ready Issues, and the two results", async () => {
  const { db, starts, control } = await billing();
  db.run("INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES (24, 1, 'github', 'acme/data', 'i24', '#24', 'Old invoices', '', 'u24', 'closed'); INSERT INTO issue_project (issue_id, project_id, position) VALUES (24, 1, 0)");
  const { id } = await startAgent(withSubagents(control), project, "manual");

  expect(starts.map(({ prompt }) => prompt)).toEqual([
    [
      "Your work is the 3 Issues of the Project Billing in the Repo data: https://github.com/orgs/acme/projects/1",
      "",
      "#21 Invoice table",
      "https://github.com/acme/data/issues/21",
      "",
      "Add the invoice table.",
      "",
      "#22 Invoice export",
      "https://github.com/acme/data/issues/22",
      "",
      "Export the invoices.",
      "",
      "#23 Invoice email",
      "https://github.com/acme/data/issues/23",
      "Blocked by #21.",
      "",
      "Mail each invoice.",
      "",
      "Each Issue is done when its change meets each of its acceptance criteria. Open one PR for each Issue.",
      closing,
      "",
      "An Issue is ready when no Issue blocks it. Ready now: #21, #22. Lander tells you when another Issue is ready.",
      "",
      ...rules,
      "Open no Rex tab for a subagent.",
      "",
      ...landerWriting,
    ].join("\n"),
  ]);
  expect(starts[0]?.folder.endsWith("/worktrees/data/billing-rs")).toBe(true);
  expect(db.query("SELECT id, start FROM agent").all()).toEqual([{ id, start: "manual" }]);
  expect(db.query("SELECT agent_id, issue_id, request FROM work ORDER BY issue_id").all()).toEqual([
    { agent_id: id, issue_id: 21, request: null },
    { agent_id: id, issue_id: 22, request: null },
    { agent_id: id, issue_id: 23, request: null },
  ]);
});

test("with no blocked-by links, each Issue is ready, and a harness with no subagents executes the Issues one at a time", async () => {
  const { starts, control } = await billing("", false);
  await startAgent(control, project, "manual");
  const prompt = starts[0]?.prompt ?? "";
  const preference = `\n\n${landerWriting.join("\n")}`;
  const tail = [
    "",
    "An Issue is ready when no Issue blocks it. Ready now: #21, #22, #23. Lander tells you when another Issue is ready.",
    "",
    ...rules,
    "The harness has no subagents, so execute the Issues one at a time.",
    "Open no Rex tab for a subagent.",
  ];
  expect(prompt.endsWith(preference)).toBe(true);
  expect(prompt.slice(0, -preference.length).split("\n").slice(-tail.length)).toEqual(tail);
});

test("a Project of three Issues with one dependency: two Issues start at once, and the third starts after the merge signal of its blocker", async () => {
  const { db, fake, control } = await billing();
  const supervised = withSubagents(control);
  const { id, agent } = await startAgent(supervised, project, "manual");
  const telemetry = superviseAgents(supervised, () => undefined, undefined);
  telemetry.reconcile();
  const stages = () => Object.fromEntries(readWork(db, control.config).issues.filter((issue) => issue.agent_id === id).map((issue) => [issue.key, issue.stage]));
  const facts = () => fake.prompts(agent.session).slice(1);

  expect(fake.prompts(agent.session)[0]).toContain("Ready now: #21, #22.");
  expect(stages()).toEqual({
    "#21": { kind: "working", reason: "no PR yet" },
    "#22": { kind: "working", reason: "no PR yet" },
    "#23": { kind: "planned", waits: "blockers", reason: "blocked by #21" },
  });

  // The agent opens PR 31 for #21, telemetry follows it, and GitHub merges it.
  db.run(
    "INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state) VALUES (1, 'acme/data', 31, 'change', (SELECT id FROM work WHERE issue_id = 21), 1500, ?, 1500, 'open')",
    [head],
  );
  await pollPullRequests(db, mergedGitHub(), () => undefined, () => 2_000);
  telemetry.reconcile();
  await until(() => facts().length === 1);
  expect(facts()).toEqual([
    ["[signal 1] PR 31 merged as bbbbbbb: https://github.com/acme/data/pull/31", "[signal 2] #23 is ready, because no Issue blocks it now: https://github.com/acme/data/issues/23"].join("\n"),
  ]);
  expect(stages()).toEqual({
    "#21": { kind: "no-qa-rungs", reason: "merged, and the Repo has no QA rungs" },
    "#22": { kind: "working", reason: "no PR yet" },
    "#23": { kind: "working", reason: "no PR yet" },
  });

  await pollPullRequests(db, mergedGitHub(), () => undefined, () => 3_000);
  telemetry.reconcile();
  await Bun.sleep(50);
  expect(facts()).toHaveLength(1);
  telemetry.stop();
});

test("a Project of five Issues runs in one agent tab, from the start to the merge of its last Issue, so Lander needs two tabs with the board", async () => {
  const { db, fake, control } = await billing();
  db.exec(`
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES
      (24, 1, 'github', 'acme/data', 'i24', '#24', 'Invoice archive', 'Archive the invoices.', 'https://github.com/acme/data/issues/24', 'open'),
      (25, 1, 'github', 'acme/data', 'i25', '#25', 'Invoice report', 'Report the invoices.', 'https://github.com/acme/data/issues/25', 'open');
    INSERT INTO issue_project (issue_id, project_id, position) VALUES (24, 1, 0), (25, 1, 0); INSERT INTO blocked_by (issue_id, blocker_id) VALUES (24, 22), (25, 23), (25, 24);
  `);
  // Lander opens a tab only with a start or a resume of the harness contract.
  const tabs: string[] = [];
  const counted = withSubagents({
    ...control,
    adapterFor: (harness) => {
      const adapter = control.adapterFor(harness);
      return {
        ...adapter,
        start: (request) => {
          tabs.push("start");
          return adapter.start(request);
        },
        resume: (session, launch) => {
          tabs.push("resume");
          return adapter.resume(session, launch);
        },
      };
    },
  });
  const { id, agent } = await startAgent(counted, project, "manual");
  const telemetry = superviseAgents(counted, () => undefined, undefined);
  telemetry.reconcile();
  const facts = () => fake.prompts(agent.session).slice(1).join("\n");

  // In each wave, the agent opens one PR for each ready Issue, and GitHub merges each PR.
  let number = 30;
  for (const [wave, ready] of [[[21, 22], "#24 is ready"], [[23, 24], "#25 is ready"], [[25], undefined]] as const) {
    const numbers = wave.map((issue) => {
      number += 1;
      db.run(
        "INSERT INTO pull_request (github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state) VALUES ('acme/data', ?, 'change', (SELECT id FROM work WHERE issue_id = ?), 1500, ?, 1500, 'open')",
        [number, issue, head],
      );
      return number;
    });
    await pollPullRequests(db, mergedGitHub(numbers), () => undefined, () => 2_000 + number);
    telemetry.reconcile();
    if (ready !== undefined) await until(() => facts().includes(ready));
  }

  expect(facts()).toContain("#23 is ready, because no Issue blocks it now");
  expect(readWork(db, control.config).issues.filter((issue) => issue.agent_id === id).map((issue) => [issue.key, issue.stage.kind])).toEqual([
    ["#21", "no-qa-rungs"],
    ["#22", "no-qa-rungs"],
    ["#23", "no-qa-rungs"],
    ["#24", "no-qa-rungs"],
    ["#25", "no-qa-rungs"],
  ]);
  expect(readAgents(db, control.config)).toEqual([]);
  expect(tabs).toEqual(["start"]);
  telemetry.stop();
});

test("a PR that telemetry links after its merge makes the Issues that it unblocks ready too", async () => {
  const { db, control } = await billing();
  await startAgent(control, project, "manual");
  await linkPullRequest(db, mergedGitHub(), () => 2_000, () => 1, { github_repo: "acme/data", number: 31 });
  expect(db.query("SELECT issue_id, fact FROM signal WHERE issue_id IS NOT NULL").all()).toEqual([{ issue_id: 23, fact: "#23 is ready, because no Issue blocks it now" }]);
});

test("a Project start asks for a yes that states the count of Issues when the gate start_project of the Repo is ask, and asks nothing with auto", async () => {
  const ask = await billing();
  const question = async (control: typeof ask.control, target: Target) => (await prepareAgent(control, target, "manual")).question;
  expect(await question(ask.control, project)).toBe("Start one agent for 3 Issues of Billing in data?");
  expect(await question(ask.control, { kind: "issue", reference: "#14" })).toBeUndefined();
  const auto = await billing('[gates]\nstart_project = "auto"\n');
  expect(await question(auto.control, project)).toBeUndefined();
});

test("an Issue start asks for a yes that names each open blocker, and asks nothing when each blocker is closed or has a merged PR", async () => {
  const { db, control } = await billing();
  const question = async (reference: string) => (await prepareAgent(control, { kind: "issue", reference }, "manual")).question;
  expect(await question("#22")).toBeUndefined();
  db.run("INSERT INTO blocked_by (issue_id, blocker_id) VALUES (23, 22)");
  expect(await question("#23")).toBe("#23 is blocked by #21, #22. Start an agent for #23 anyway?");

  db.run("UPDATE issue SET state = 'closed' WHERE id = 22");
  expect(await question("#23")).toBe("#23 is blocked by #21. Start an agent for #23 anyway?");

  const { id } = await startAgent(control, { kind: "issue", reference: "#21" }, "manual");
  db.run(
    "INSERT INTO pull_request (github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state, merge_sha) VALUES ('acme/data', 31, 'change', (SELECT id FROM work WHERE agent_id = ?), 1500, 'h1', 1500, 'merged', 'm1')",
    [id],
  );
  expect(await question("#23")).toBeUndefined();
});

test("the start of a Project starts the Issues that its question counted, also when a new Issue of the Project comes before the yes", async () => {
  const { db, control } = await billing();
  const prepared = await prepareAgent(control, project, "manual");
  expect(prepared.question).toBe("Start one agent for 3 Issues of Billing in data?");
  db.run("INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES (24, 1, 'github', 'acme/data', 'i24', '#24', 'Invoice archive', '', 'u24', 'open'); INSERT INTO issue_project (issue_id, project_id, position) VALUES (24, 1, 0)");
  const { id } = await prepared.start();
  expect(db.query("SELECT issue_id FROM work WHERE agent_id = ? ORDER BY issue_id").all(id)).toEqual([{ issue_id: 21 }, { issue_id: 22 }, { issue_id: 23 }]);
});

test("a Project start fails with the reason and opens no tab for an unknown Project, a title of two Projects, a Project with no open Issue that has no agent in the Repos of the config, and a Project in two Repos", async () => {
  const { db, starts, control } = await billing();
  const failure = (target: Target, using = control) => startAgent(using, target, "manual").then(() => "started", (error: Error) => error.message);
  expect(await failure({ kind: "project", reference: "Payments", repo: undefined })).toBe("No Project has the title or the URL Payments.");

  db.exec(`
    INSERT INTO repo (id, name) VALUES (2, 'web');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES (31, 2, 'github', 'acme/data', 'i31', '#31', 'Invoice page', '', 'u31', 'open'); INSERT INTO issue_project (issue_id, project_id, position) VALUES (31, 1, 0);
  `);
  const withWeb = { ...control, config: { ...control.config, repos: control.config.repos.flatMap((repo) => [repo, { ...repo, name: "web" }]) } };
  expect(await failure(project, withWeb)).toBe("The Project Billing has Issues in the Repos data, web. An agent works in one Repo, so start it from the line of the Project under one Repo on the board.");
  expect(await failure({ ...project, repo: "data" })).toBe("started");
  expect(await failure({ ...project, repo: "data" })).toBe("The Project Billing has no open Issue with no agent in the Repo data.");
  // The Repo web is not in the config, so its Issue #31 is no open Issue of the Project.
  expect(await failure(project)).toBe("The Project Billing has no open Issue with no agent.");

  // A second Project Billing with Issues only in the Repo web is no second Project of the title, until it has an Issue in the Repo data.
  db.run("INSERT INTO project (id, tracker, source_id, title, url) VALUES (2, 'linear', 'p2', 'Billing', 'https://linear.app/acme/project/billing')");
  db.run("INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES (32, 2, 'linear', 'WEB', 'i32', 'WEB-1', 'Refund page', '', 'u32', 'open'); INSERT INTO issue_project (issue_id, project_id, position) VALUES (32, 2, 0)");
  expect(await failure(project)).toBe("The Project Billing has no open Issue with no agent.");
  db.run("INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES (33, 1, 'linear', 'DATA', 'i33', 'DATA-1', 'Refunds', '', 'u33', 'closed'); INSERT INTO issue_project (issue_id, project_id, position) VALUES (33, 2, 0)");
  expect(await failure(project)).toBe("2 Projects have the title Billing. Give the URL of one: https://github.com/orgs/acme/projects/1, https://linear.app/acme/project/billing.");
  expect(starts).toHaveLength(1);
});

/** A scene whose harness asks the user first in the worktree of #14, as a trust dialog of a new folder does. */
async function asking() {
  const world = await scene();
  world.fake.distrust(join(dataFolder(world.home), "worktrees", "data", "14") as AbsolutePath);
  const warnings: string[] = [];
  const telemetry = superviseAgents(world.control, (message) => warnings.push(message), undefined);
  const rows = () => world.db.query("SELECT id, session, block FROM agent").all();
  const work = () => world.db.query("SELECT issue_id FROM work").all();
  return { ...world, warnings, telemetry, rows, work };
}

test("a start where the harness asks first writes the agent with its tab and no session, shows needs_user, holds each signal, and writes the session after the user answers", async () => {
  const { db, fake, control, telemetry, rows } = await asking();
  const { id, tab, session } = await (await prepareAgent(control, { kind: "issue", reference: "#14" }, "manual")).start();
  expect(rows()).toEqual([{ id, session: null, block: tab.block }]);

  const [row] = readAgents(db, control.config);
  if (row === undefined) throw new Error("No agent runs.");
  const contacts: Contact[] = [];
  const errors: Error[] = [];
  const stop = watchContact(fake, agentOf(row), (contact) => contacts.push(contact), (error) => errors.push(error));
  await until(() => contacts.length > 0);
  expect({ contacts, errors }).toEqual({ contacts: [{ kind: "needs_user", reason: "permission" }], errors: [] });
  stop();

  recordSignal(db, { source_id: "comment:1", observed_at: 2_000, pull_request_id: null, issue_id: 1, fact: "alice commented on #14", url: "https://github.com/acme/data/issues/14#issuecomment-1" });
  telemetry.reconcile();
  await Bun.sleep(20);
  expect(db.query("SELECT signal_id FROM delivery").all()).toEqual([]);

  fake.answer(tab);
  const given = await session;
  expect(rows()).toEqual([{ id, session: given, block: tab.block }]);
  expect(fake.prompts(given)).toHaveLength(1);
  telemetry.reconcile();
  await until(() => fake.prompts(given).length === 2);
  expect(fake.prompts(given)[1]).toBe("[signal 1] alice commented on #14: https://github.com/acme/data/issues/14#issuecomment-1");
  telemetry.stop();
});

test("a start whose tab closes before the harness gives a session fails, removes its rows, gets no resume, and the Issue can start again", async () => {
  const { fake, control, telemetry, warnings, rows, work } = await asking();
  const first = await (await prepareAgent(control, { kind: "issue", reference: "#14" }, "manual")).start();
  telemetry.reconcile();
  await Bun.sleep(20);
  fake.exit(first.tab);
  expect(await first.session.then(() => "a session", (error: Error) => error.message)).toBe(
    `Agent ${first.id} did not start, because its harness gave no session. Error: The program of the fake tab ${first.tab.block} exited before the user answered its question.`,
  );
  expect({ rows: rows(), work: work() }).toEqual({ rows: [], work: [] });
  telemetry.reconcile();
  await Bun.sleep(20);
  expect(warnings).toEqual([]);

  const again = await (await prepareAgent(control, { kind: "issue", reference: "#14" }, "manual")).start();
  fake.answer(again.tab);
  const session = await again.session;
  expect({ rows: rows(), work: work() }).toEqual({ rows: [{ id: again.id, session, block: again.tab.block }], work: [{ issue_id: 1 }] });
  telemetry.stop();
});

/** The tables that hold a row, by name. */
function filledTables(db: Database): string[] {
  const tables = db.query<{ name: string }, []>("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name").all();
  return tables.map(({ name }) => name).filter((name) => db.query(`SELECT 1 FROM ${name} LIMIT 1`).get() !== null);
}

test("a start whose session never comes removes its rows with the PR that telemetry linked to its work row and each row of that PR, a second removal changes nothing, and the Issue can start again", async () => {
  const { db, fake, control } = await asking();
  const responses = await recording("GClunies-lander-29");
  const github = fakeGitHub((request) => responses[request]);
  const link = (agent: number) =>
    linkPullRequest(db, github.github, () => 2_000, () => db.query<{ id: number }, [number]>("SELECT id FROM work WHERE agent_id = ?").get(agent)?.id, {
      github_repo: "GClunies/lander",
      number: 29,
    });
  expect(filledTables(db)).toEqual(["issue", "repo"]);

  // The PR closes #14 already, so telemetry links it to the new work row and reads its facts before the harness gives a session.
  const first = await (await prepareAgent(control, { kind: "issue", reference: "#14" }, "manual")).start();
  await link(first.id);
  await github.poll(db);
  expect(filledTables(db)).toEqual(["agent", "check_run", "comment", "issue", "pull_request", "repo", "signal", "work", "workflow_run"]);
  expect(db.query("SELECT count(*) AS n FROM comment WHERE agent_id = ?").get(first.id)).toEqual({ n: 2 });

  fake.exit(first.tab);
  expect(await first.session.then(() => "a session", (error: Error) => error.message)).toBe(
    `Agent ${first.id} did not start, because its harness gave no session. Error: The program of the fake tab ${first.tab.block} exited before the user answered its question.`,
  );
  // A workflow run is a fact of a commit, not of the PR, so it stays.
  expect(filledTables(db)).toEqual(["issue", "repo", "workflow_run"]);
  forgetAgent(db, first.id);
  expect(filledTables(db)).toEqual(["issue", "repo", "workflow_run"]);

  const again = await (await prepareAgent(control, { kind: "issue", reference: "#14" }, "manual")).start();
  fake.answer(again.tab);
  await again.session;
  await link(again.id);
  expect(db.query("SELECT pull_request.number, work.agent_id FROM pull_request JOIN work ON work.id = pull_request.work_id").all()).toEqual([{ number: 29, agent_id: again.id }]);
});
