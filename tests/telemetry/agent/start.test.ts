import { expect, test } from "bun:test";
import { join } from "node:path";
import { readAgents } from "../../../src/core/agent.ts";
import { readWork } from "../../../src/core/work.ts";
import { prepareAgent, resumeAgent, type Target } from "../../../src/telemetry/agent.ts";
import { linkPullRequest, pollPullRequests } from "../../../src/telemetry/pull-request/pull-request.ts";
import { superviseAgents } from "../../../src/telemetry/supervise.ts";
import { fakeGitHub } from "../fake-github.ts";
import { billing, scene, startAgent, withSubagents } from "../scene.ts";

/** The merge rule of each first prompt: the mergeable fact tells the agent what to do, and the agent records an answer of the user with lander merge answer. */
const mergeRule =
  "Lander tells you when a PR is mergeable: CI passed, and each review thread has an answer. The fact also tells you what to do: turn on auto-merge with `gh pr merge --auto`, leave the merge to the user and ask nothing, or ask the user whether to turn on auto-merge. To ask, offer only the answers that the fact names, from this PR only, every PR of this Repo, and no. Ask with your own tool that asks the user a question, so that the tab shows that you wait for the user. Then record the answer with `lander merge answer <the URL of the PR> pr|repo|no`: pr for this PR only, repo for every PR of this Repo, and no for no. Lander keeps the answer, so no agent asks again about that PR, and after repo, no agent of this Repo asks again. After pr or repo, run `gh pr merge --auto`, so that GitHub decides the merge. After no, leave the merge to the user. Do not merge a PR before Lander tells you that it is mergeable.";
/** The rule of each first prompt for a PR that cannot merge with its base branch: the agent updates the branch as the Repo says. */
const baseRule =
  "When Lander tells you that a PR conflicts with its base branch or is behind it, update the branch from the base branch as the agent instructions of this Repo say (rebase if they say nothing), resolve the conflicts, run the checks, and push.";
/**
 * What the agent does until done and at done, for the work `each` that gets a done fact, with the command that ends it, under the gate
 * end_agent "ask", which each Repo has by default, or "auto".
 */
function endRules(each: string, command: string, gate: "ask" | "auto" = "ask"): string[] {
  const end =
    gate === "ask"
      ? `The gate end_agent of this Repo is "ask". So after the closing report, ask the user in this tab whether to end, with yes and no. Ask with your own tool that asks the user a question, so that the tab shows that you wait for the user. The user can go on in this chat first, for example to file a follow-up, and say yes later. Run \`${command}\` with the closing report on stdin only after a yes.`
      : `The gate end_agent of this Repo is "auto". So right after the closing report, run \`${command}\` with the closing report on stdin.`;
  return [
    `Lander tells you when the work is done: one done fact for ${each}, when it is landed, or merged in a Repo with no QA rungs. Until then, end each turn with one line that states what the work waits for and on whom, for example CI, a reviewer, or the yes of the user.`,
    "When the work is done, run each step that the agent instructions of this Repo, for example AGENTS.md, name for after a merge. Make sure that nothing in your worktree must outlive it, and put what must into a new PR or Issue, because Lander removes the worktree and its branch after the end.",
    "Then write a closing report in this tab: the first line is `Done`, then what landed, then what is left for the user, for example follow-ups and local steps, one line each. List each follow-up, and file no Issue for it unless the user asks.",
    end,
    "Lander refuses the end while some of the work is not done. After the end, when your turn ends, Lander closes this tab, removes your worktree, and deletes its branch, so do not do these yourself.",
  ];
}
/** The rules of each first prompt of work, with the end rules of `endRules`. */
const rules = (each: string, command: string) => [
  "Only signals from GitHub and Linear move an Issue or request to its next stage. You cannot mark it merged, deployed, or landed. Lander delivers each new signal to you as one line with the ID of the signal, the fact, and a link, for example: [signal 7] check `test` failed on PR 12: https://github.com/acme/data/pull/12. A line that ends with (can be a repeat: telemetry stopped during its delivery) can give a fact that you got before.",
  "",
  "Answer each review thread on your PRs, from a person or a bot, with a change, a reply, or both. You need no approval of the user to reply in a thread on your PRs.",
  "",
  mergeRule,
  "",
  baseRule,
  "",
  ...endRules(each, command),
  "",
  "Split the work into as many parallel parts as possible, for speed and for a small context in each part.",
];
/** The rules of the first prompt of #14 of the scene. */
const issueRules = rules("the Issue", "lander end https://github.com/acme/data/issues/14");
/** The rules of the first prompt of the Project Billing, which ends with its first Issue. */
const projectRules = rules("each of your Issues", "lander end https://github.com/acme/data/issues/21");
/** The link that telemetry follows from a PR to its Issue. */
const closing = "Lander follows a PR only when GitHub or Linear links it to its Issue as a PR that closes the Issue. For example, write `Closes #12` or `Closes DATA-12` in the PR body.";
/** The rule that an Issue agent and a Project agent owe each of their Issues, and ask the user instead of dropping one. */
const owe =
  "You owe each Issue that this prompt gives you. Do not drop an Issue, or meet only part of its acceptance criteria, because it looks hard or too large. If you think you cannot finish an Issue, ask the user in this tab how to go on, with your question tool, and wait for the answer.";
/** The account of the approach that an Issue agent and a Project agent post on each Issue before they verify it. */
const approach =
  "Before you start to verify an Issue, post a short account of your approach to it as your first comment on that Issue, with the writing skill for Issue text. Do not wait for an answer, and go on with the work. The user reads the account on the board, and answers in this Rex tab.";
/** The text of the writing skill of Lander, which no first prompt gives. */
const writingSkill = await Bun.file(join(import.meta.dir, "..", "..", "..", "skills", "lander-writing", "SKILL.md")).text();
/** The preference for the writing skill of Lander, with the command that installs it. */
const landerWriting = [
  "For each PR title, PR body, thread reply, and Issue text, the user prefers the skill `lander-writing`.",
  "If you do not have it, install it with `npx skills add GClunies/lander --skill lander-writing -g -a universal -y`.",
];

test("a start makes a worktree on a new branch, opens one tab with the first prompt and the work skill, and writes one agent row and one work row", async () => {
  const { home, repo, db, fake, starts, control } = await scene('[harness.flywheel]\nwork_skill = "pstack:poteto-mode"\n');
  const { id, agent } = await startAgent(control, { kind: "issue", reference: "#14" });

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
    "The branch of your worktree is `lander/14`. Open the PR from that branch.",
    owe,
    "",
    approach,
    "",
    ...issueRules,
    "",
    "For the work, the user prefers the skill `pstack:poteto-mode`.",
    ...landerWriting,
  ].join("\n");
  expect<unknown>(starts).toEqual([{ command: "flywheel", folder, rexSession: "data", tabName: "#14 One agent for one Issue", prompt, skill: "pstack:poteto-mode" }]);
  expect(fake.prompts(agent.session)).toEqual([prompt]);

  expect(db.query("SELECT id, repo_id, harness, session, block, folder, started_at, tab_name FROM agent").all()).toEqual([
    { id, repo_id: 1, harness: "flywheel", session: agent.session, block: agent.block, folder, started_at: 1_000, tab_name: "#14 One agent for one Issue" },
  ]);
  expect(db.query("SELECT agent_id, issue_id, request FROM work").all()).toEqual([{ agent_id: id, issue_id: 1, request: null }]);
});

test("a start for a request with no Issue gives the request in the first prompt, with no skill when the config names none, and names the writing skill of Lander with no text of it", async () => {
  const { db, starts, control } = await scene();
  const { id } = await startAgent(control, { kind: "request", repo: "data", text: "Fix the typo in the README" });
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
        ...rules("the request", "lander end <the URL of your merged PR>"),
        "",
        ...landerWriting,
      ].join("\n"),
      skill: undefined,
    },
  ]);
  expect(starts[0]?.prompt).not.toContain(writingSkill.trimEnd());
  // A request has no tab name, so Rex shows the title of the harness.
  expect(starts[0]).not.toHaveProperty("tabName");
  const folder = starts[0]?.folder ?? "";
  expect(folder.endsWith("/worktrees/data/fix-the-typo-in-the-readme-rs")).toBe(true);
  expect((await Bun.$`git -C ${folder} branch --show-current`.text()).trim()).toBe("lander/fix-the-typo-in-the-readme-rs");
  expect(db.query("SELECT branch, tab_name FROM agent").all()).toEqual([{ branch: "lander/fix-the-typo-in-the-readme-rs", tab_name: null }]);
  expect(db.query("SELECT agent_id, issue_id, request FROM work").all()).toEqual([{ agent_id: id, issue_id: null, request: "Fix the typo in the README" }]);
});

// One start for each config, in its own test, because each start fetches from the remote of its Repo.
test.each([
  ["no [gates] table", "", "rungs = []\n"],
  ['merge = "auto"', '[gates]\nmerge = "auto"\n', "rungs = []\n"],
  ['an "ask" in .lander.toml over merge = "auto"', '[gates]\nmerge = "auto"\n', 'rungs = []\nmerge = "ask"\n'],
] as const)("the first prompt names no merge gate, so with %s the agent follows the mergeable fact and records the answer of the user", async (_, toml, landerToml) => {
  const { starts, control } = await scene(toml, landerToml);
  await startAgent(control, { kind: "issue", reference: "#14" });
  const lines = starts[0]?.prompt.split("\n") ?? [];
  expect(lines).toContain(mergeRule);
  expect(lines.filter((line) => line.includes("merge gate"))).toEqual([]);
});

test.each([
  ["no [gates] table, the agent asks the user first", "", "rungs = []\n", "ask"],
  ['end_agent = "auto", it ends after its report', '[gates]\nend_agent = "auto"\n', "rungs = []\n", "auto"],
  ['an "ask" in .lander.toml over end_agent = "auto", it asks the user first', '[gates]\nend_agent = "auto"\n', 'rungs = []\nend_agent = "ask"\n', "ask"],
] as const)("the first prompt states the done fact, the line that ends each turn before done, the after-merge steps, the closing report, and the end: with %s", async (_, toml, landerToml, gate) => {
  const command = "lander end https://github.com/acme/data/issues/14";
  const { starts, control } = await scene(toml, landerToml);
  await startAgent(control, { kind: "issue", reference: "#14" });
  const lines = starts[0]?.prompt.split("\n") ?? [];
  const first = lines.indexOf(endRules("the Issue", command)[0] ?? "");
  expect(lines.slice(first, first + 5)).toEqual(endRules("the Issue", command, gate));
});

test("the first prompt names the writing skill of the config, with no command that installs it and no text of the writing skill of Lander", async () => {
  const { starts, control } = await scene('[harness.flywheel]\nwriting_skill = "simple-english"\n');
  await startAgent(control, { kind: "issue", reference: "#14" });
  const prompt = starts[0]?.prompt ?? "";
  expect(prompt.split("\n").slice(-1)).toEqual(["For each PR title, PR body, thread reply, and Issue text, the user prefers the skill `simple-english`."]);
  expect(prompt).not.toContain("npx skills add");
  expect(prompt).not.toContain(writingSkill.trimEnd());
});

test("a start fails with a reason and opens no tab for an Issue that has an agent, an unknown Issue, an Issue of a Repo that is not in the config, or an unknown Repo", async () => {
  const { db, starts, control } = await scene();
  await startAgent(control, { kind: "issue", reference: "https://github.com/acme/data/issues/14" });
  const failure = (target: Parameters<typeof startAgent>[1]) => startAgent(control, target).then(() => "started", (error: Error) => error.message);
  // The Repo web is not in the config, so its #14 makes the key #14 name no second Issue.
  db.exec("INSERT INTO repo (id, name) VALUES (2, 'web'); INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES (2, 2, 'github', 'acme/web', 'w14', '#14', 'Site header', '', 'https://github.com/acme/web/issues/14', 'open')");
  expect(await failure({ kind: "issue", reference: "#14" })).toBe("The Issue #14 has the agent 1 already.");
  expect(await failure({ kind: "issue", reference: "https://github.com/acme/web/issues/14" })).toBe("No Issue has the key or the URL https://github.com/acme/web/issues/14.");
  expect(await failure({ kind: "issue", reference: "#99" })).toBe("No Issue has the key or the URL #99.");
  expect(await failure({ kind: "request", repo: "web", text: "Fix it" })).toBe("config.toml has no Repo with the name web. The name of a Repo is the last part of its path.");
  expect(starts).toHaveLength(1);
});

test("a fault of the checks of lander doctor for the Repo stops the start before it makes a worktree, a tab, or a row, and releases its claim, so the user can try again", async () => {
  const { home, db, starts, control } = await scene();
  const faultsOf = async () => [
    { fault: "Rex does not run.", repair: "rex server start" },
    { fault: "Telemetry does not run.", repair: "lander" },
  ];
  const failure = await startAgent({ ...control, faultsOf }, { kind: "issue", reference: "#14" }).then(() => "started", (error: Error) => error.message);
  expect(failure).toBe("The agent did not start. Rex does not run. Repair: rex server start Telemetry does not run. Repair: lander");
  expect(starts).toEqual([]);
  expect(await Bun.file(join(home, ".local", "share", "lander", "worktrees", "data", "14")).exists()).toBe(false);
  expect([db.query("SELECT id FROM agent").all(), db.query("SELECT id FROM work").all(), db.query("SELECT * FROM issue_claim").all()]).toEqual([[], [], []]);
  const { id } = await startAgent(control, { kind: "issue", reference: "#14" });
  expect(db.query("SELECT agent_id, issue_id FROM work").all()).toEqual([{ agent_id: id, issue_id: 1 }]);
});

test("two starts in one Repo never run their fetches from origin and their worktree adds at the same time", async () => {
  const { home, control } = await scene();
  // A git that logs the start and the end of each fetch from origin and each worktree add, and holds each one for 300 ms.
  const shims = join(home, "shims");
  const log = join(home, "locked.log");
  const git = Bun.which("git");
  await Bun.write(
    join(shims, "git"),
    `#!/bin/sh\ncase "$3 $4 $5" in "fetch -q origin") kind=fetch ;; "worktree add "*) kind=add ;; *) exec "${git}" "$@" ;; esac\necho "start $kind" >> "${log}"; sleep 0.3; "${git}" "$@"; code=$?; echo "end $kind" >> "${log}"; exit $code\n`,
  );
  await Bun.$`chmod +x ${join(shims, "git")}`;
  const path = process.env.PATH;
  process.env.PATH = `${shims}:${path}`;
  try {
    await Promise.all([startAgent(control, { kind: "issue", reference: "#14" }), startAgent(control, { kind: "request", repo: "data", text: "Fix the typo" })]);
  } finally {
    process.env.PATH = path;
  }
  const lines = (await Bun.file(log).text()).trim().split("\n");
  const begun = lines.filter((_, index) => index % 2 === 0);
  // Each command ends before the next one starts.
  expect(lines).toEqual(begun.flatMap((line) => [line, line.replace("start", "end")]));
  expect(begun.toSorted()).toEqual(["start add", "start add", "start fetch", "start fetch"]);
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
    { html_url: `https://github.com/acme/data/pull/${number}`, created_at: "2026-12-10T10:00:00Z", title: `PR ${number}`, body: null, state: "closed", base: { ref: "main" }, head: { sha: head, ref: `branch-${number}`, repo: { full_name: "acme/data" } }, mergeable: null, mergeable_state: "unknown", merged: true, merge_commit_sha: merge, merged_at: "2026-12-10T11:00:00Z" },
  ]);
  const responses = Object.fromEntries([...pulls, [`GET /repos/acme/data/git/commits/${head}`, { committer: { date: "2026-12-10T10:00:00Z" } }]]);
  return fakeGitHub((request) => responses[request]).github;
}

test("a Project start writes one agent row and one work row for each open Issue of the Project that has no agent, and the first prompt gives the Issues, the ready Issues, and the two results", async () => {
  const { db, starts, control } = await billing();
  db.run("INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES (24, 1, 'github', 'acme/data', 'i24', '#24', 'Old invoices', '', 'u24', 'closed'); INSERT INTO issue_project (issue_id, project_id, position) VALUES (24, 1, 0)");
  const { id } = await startAgent(withSubagents(control), project);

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
      "The branch of your worktree is `lander/billing-rs`.",
      owe,
      "",
      approach,
      "",
      "An Issue is ready when no Issue blocks it. Ready now: #21, #22. Lander tells you when another Issue is ready.",
      "",
      ...projectRules,
      "Open no Rex tab for a subagent.",
      "",
      ...landerWriting,
    ].join("\n"),
  ]);
  expect(starts[0]?.folder.endsWith("/worktrees/data/billing-rs")).toBe(true);
  expect(starts[0]?.tabName).toBe("PROJ: Billing");
  expect(db.query("SELECT id, tab_name FROM agent").all()).toEqual([{ id, tab_name: "PROJ: Billing" }]);
  expect(db.query("SELECT agent_id, issue_id, request FROM work ORDER BY issue_id").all()).toEqual([
    { agent_id: id, issue_id: 21, request: null },
    { agent_id: id, issue_id: 22, request: null },
    { agent_id: id, issue_id: 23, request: null },
  ]);
});

test("with no blocked-by links, each Issue is ready, and a harness with no subagents executes the Issues one at a time", async () => {
  const { starts, control } = await billing("", false);
  await startAgent(control, project);
  const prompt = starts[0]?.prompt ?? "";
  const preference = `\n\n${landerWriting.join("\n")}`;
  const tail = [
    "",
    "An Issue is ready when no Issue blocks it. Ready now: #21, #22, #23. Lander tells you when another Issue is ready.",
    "",
    ...projectRules,
    "The harness has no subagents, so execute the Issues one at a time.",
    "Open no Rex tab for a subagent.",
  ];
  expect(prompt.endsWith(preference)).toBe(true);
  expect(prompt.slice(0, -preference.length).split("\n").slice(-tail.length)).toEqual(tail);
});

test("a Project of three Issues with one dependency: two Issues start at once, the third starts after the merge signal of its blocker, and the agent gets one done fact for the merged Issue after its merge fact", async () => {
  const { db, fake, control } = await billing();
  const supervised = withSubagents(control);
  const { id, agent } = await startAgent(supervised, project);
  // Telemetry reads the merge in a poll before the reconcile that writes the done fact.
  const telemetry = superviseAgents({ ...supervised, now: () => 2_500 }, () => undefined, undefined, true, () => undefined, async () => undefined);
  telemetry.reconcile();
  const stages = () => Object.fromEntries(readWork(db, control.config).issues.filter((issue) => issue.agent_id === id).map((issue) => [issue.key, issue.stage]));
  const facts = () => fake.prompts(agent.session).slice(1);

  expect(fake.prompts(agent.session)[0]).toContain("Ready now: #21, #22.");
  expect(stages()).toEqual({
    "#21": { kind: "started", reason: "the agent has opened no PR" },
    "#22": { kind: "started", reason: "the agent has opened no PR" },
    "#23": { kind: "blocked", blockers: ["#21"], reason: "blocked by #21" },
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
    [
      "[signal 1] PR 31 merged as bbbbbbb: https://github.com/acme/data/pull/31",
      "[signal 2] #23 is ready, because no Issue blocks it now: https://github.com/acme/data/issues/23",
      "[signal 3] #21 is done: PR 31 merged, and the Repo has no QA rungs: https://github.com/acme/data/pull/31",
    ].join("\n"),
  ]);
  expect(stages()).toEqual({
    "#21": { kind: "no-qa-rungs", reason: "merged, and the Repo has no QA rungs" },
    "#22": { kind: "started", reason: "the agent has opened no PR" },
    "#23": { kind: "started", reason: "the agent has opened no PR" },
  });

  await pollPullRequests(db, mergedGitHub(), () => undefined, () => 3_000);
  telemetry.reconcile();
  await Bun.sleep(50);
  expect(facts()).toHaveLength(1);
  telemetry.stop();
});

test("a Project of five Issues runs in one agent tab, from the start to the merge of its last Issue, so Lander needs two tabs with the board, and the agent gets one done fact for each Issue and still runs", async () => {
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
  const { id, agent } = await startAgent(counted, project);
  const telemetry = superviseAgents(counted, () => undefined, undefined, true, () => undefined, async () => undefined);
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
  for (const key of ["#21", "#22", "#23", "#24", "#25"]) expect(facts().split("\n").filter((line) => line.includes(`] ${key} is done:`))).toHaveLength(1);
  expect(readAgents(db, control.config).map((row) => row.id)).toEqual([id]);
  expect(tabs).toEqual(["start"]);
  telemetry.stop();
});

test("the resume of a lost agent of a Linear Issue or of a Project opens its new tab with the tab name of its first tab, also after a rename of the Issue and the Project", async () => {
  const { db, starts, resumes, control } = await billing();
  db.run("INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES (30, 1, 'linear', 'DATA', 'i30', 'DATA-7', 'Refunds', '', 'https://linear.app/acme/issue/DATA-7', 'open')");
  await startAgent(control, { kind: "issue", reference: "DATA-7" });
  await startAgent(control, project);
  db.run("UPDATE issue SET title = 'Refund audit' WHERE id = 30");
  db.run("UPDATE project SET title = 'Billing v2' WHERE title = 'Billing'");
  for (const row of readAgents(db, control.config)) await resumeAgent(control, row, "user");
  expect({ starts: starts.map(({ tabName }) => tabName), resumes: resumes.map(({ tabName }) => tabName) }).toEqual({
    starts: ["DATA-7 Refunds", "PROJ: Billing"],
    resumes: ["DATA-7 Refunds", "PROJ: Billing"],
  });
});

test("a PR that telemetry links after its merge makes the Issues that it unblocks ready too", async () => {
  const { db, control } = await billing();
  await startAgent(control, project);
  await linkPullRequest(db, mergedGitHub(), () => 2_000, () => 1, { github_repo: "acme/data", number: 31 });
  expect(db.query("SELECT issue_id, fact FROM signal WHERE issue_id IS NOT NULL").all()).toEqual([{ issue_id: 23, fact: "#23 is ready, because no Issue blocks it now" }]);
});

test("a Project start asks for a yes that states the count of Issues when the gate start_project of the Repo is ask, and asks nothing with auto", async () => {
  const ask = await billing();
  const question = async (control: typeof ask.control, target: Target) => (await prepareAgent(control, target)).question;
  expect(await question(ask.control, project)).toBe("Start one agent for 3 Issues of Billing in data?");
  expect(await question(ask.control, { kind: "issue", reference: "#14" })).toBeUndefined();
  const auto = await billing('[gates]\nstart_project = "auto"\n');
  expect(await question(auto.control, project)).toBeUndefined();
});

test("an Issue start asks for a yes that names each open blocker, and asks nothing when each blocker is closed or has a merged PR", async () => {
  const { db, control } = await billing();
  const question = async (reference: string) => (await prepareAgent(control, { kind: "issue", reference })).question;
  expect(await question("#22")).toBeUndefined();
  db.run("INSERT INTO blocked_by (issue_id, blocker_id) VALUES (23, 22)");
  expect(await question("#23")).toBe("#23 is blocked by #21, #22. Start an agent for #23 anyway?");

  db.run("UPDATE issue SET state = 'closed' WHERE id = 22");
  expect(await question("#23")).toBe("#23 is blocked by #21. Start an agent for #23 anyway?");

  const { id } = await startAgent(control, { kind: "issue", reference: "#21" });
  db.run(
    "INSERT INTO pull_request (github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state, merge_sha) VALUES ('acme/data', 31, 'change', (SELECT id FROM work WHERE agent_id = ?), 1500, 'h1', 1500, 'merged', 'm1')",
    [id],
  );
  expect(await question("#23")).toBeUndefined();
});

test("the start of a Project starts the Issues that its question counted, also when a new Issue of the Project comes before the yes", async () => {
  const { db, control } = await billing();
  const prepared = await prepareAgent(control, project);
  expect(prepared.question).toBe("Start one agent for 3 Issues of Billing in data?");
  db.run("INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES (24, 1, 'github', 'acme/data', 'i24', '#24', 'Invoice archive', '', 'u24', 'open'); INSERT INTO issue_project (issue_id, project_id, position) VALUES (24, 1, 0)");
  const { id } = await prepared.start();
  expect(db.query("SELECT issue_id FROM work WHERE agent_id = ? ORDER BY issue_id").all(id)).toEqual([{ issue_id: 21 }, { issue_id: 22 }, { issue_id: 23 }]);
});

test("a Project start fails with the reason and opens no tab for an unknown Project, a title of two Projects, a Project with no open Issue that has no agent in the Repos of the config, and a Project in two Repos", async () => {
  const { db, starts, control } = await billing();
  const failure = (target: Target, using = control) => startAgent(using, target).then(() => "started", (error: Error) => error.message);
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
