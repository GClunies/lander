import { expect, test } from "bun:test";
import { join } from "node:path";
import { dataFolder } from "../../src/core/database.ts";
import { readAgents } from "../../src/core/agent.ts";
import { readWork } from "../../src/core/work.ts";
import type { Notification } from "../../src/telemetry/notify.ts";
import { type PlanTarget, startPlan } from "../../src/telemetry/plan.ts";
import { superviseAgents } from "../../src/telemetry/supervise.ts";
import { scene, settled, startAgent } from "../telemetry/scene.ts";

const parallelRule = "Split the work into as many parallel parts as possible, for speed and for a small context in each part.";

/** Whether the folder is a worktree at the HEAD of the Repo with no branch. */
async function detachedAtHead(folder: string, repo: string): Promise<boolean> {
  const branch = (await Bun.$`git -C ${folder} branch --show-current`.text()).trim();
  const head = async (path: string) => (await Bun.$`git -C ${path} rev-parse HEAD`.text()).trim();
  return branch === "" && (await head(folder)) === (await head(repo));
}

/** The Project Billing, with the Issues #15 and #16 in the Repo data, and the Issue #30 in the Repo web, which is not in the config. */
const billing = `
  INSERT INTO repo (id, name) VALUES (2, 'web');
  INSERT INTO project (id, tracker, source_id, title, url) VALUES (1, 'github', 'p3', 'Billing', 'https://github.com/users/acme/projects/3');
  INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES
    (2, 1, 'github', 'acme/data', 'i15', '#15', 'Invoices', '', 'https://github.com/acme/data/issues/15', 'open'),
    (3, 1, 'github', 'acme/data', 'i16', '#16', 'Refunds', '', 'https://github.com/acme/data/issues/16', 'open'),
    (4, 2, 'github', 'acme/web', 'i30', '#30', 'Billing page', '', 'https://github.com/acme/web/issues/30', 'open');
  INSERT INTO issue_project (issue_id, project_id, position) VALUES (2, 1, 0), (3, 1, 0), (4, 1, 0);
`;

test("a plan start opens one tab in a new worktree of the Repo at its HEAD with no branch, with the plan skill, and writes one agent row, one plan row, and no work row", async () => {
  const { home, repo, db, fake, starts, control } = await scene('[harness.flywheel]\nplan_skill = "grilling"\n');
  const { id, agent } = await settled(startPlan(control, { reference: "#14" }));

  const prompt = [
    "Plan the Issue #14 of the Repo data: One agent for one Issue",
    "https://github.com/acme/data/issues/14",
    "",
    "## Acceptance criteria",
    "",
    "- [ ] A start writes one agent row.",
    "",
    "The plan is done when the Issue, and each new Issue that the work needs, has a goal and acceptance criteria in GitHub.",
    "",
    "The agent changes no code and opens no PR.",
    "",
    parallelRule,
  ].join("\n");
  const folder = join(dataFolder(home), "worktrees", "data", "plan-data-issue-1");
  expect<unknown>(starts).toEqual([{ command: "flywheel", folder, rexSession: "data", tabName: "#14 One agent for one Issue", prompt, skill: "grilling" }]);
  expect(fake.prompts(agent.session)).toEqual([prompt]);
  expect(await detachedAtHead(folder, repo)).toBe(true);

  expect(db.query("SELECT id, repo_id, harness, start, session, block, folder, branch, started_at FROM agent").all()).toEqual([
    { id, repo_id: 1, harness: "flywheel", start: "manual", session: agent.session, block: agent.block, folder, branch: null, started_at: 1_000 },
  ]);
  expect(db.query("SELECT agent_id, issue_id, project_id FROM plan").all()).toEqual([{ agent_id: id, issue_id: 1, project_id: null }]);
  expect(db.query("SELECT id FROM work").all()).toEqual([]);
});

test("the plan of a Project gives its Issues in the Repo and states the blocked-by links in a worktree of its own, with no skill when the config names none", async () => {
  const { home, repo, db, starts, control } = await scene();
  db.exec(billing);
  await startPlan(control, { reference: "Billing", repo: "data" });
  const folder = join(dataFolder(home), "worktrees", "data", "plan-data-project-1");
  expect<unknown>(starts.map((start) => ({ folder: start.folder, tabName: start.tabName, prompt: start.prompt, skill: start.skill }))).toEqual([
    {
      folder,
      tabName: "PROJ: Billing",
      prompt: [
        "Plan the Project Billing of the Repo data:",
        "https://github.com/users/acme/projects/3",
        "",
        "The Project has these Issues in the Repo:",
        "- #15 Invoices: https://github.com/acme/data/issues/15",
        "- #16 Refunds: https://github.com/acme/data/issues/16",
        "",
        "The plan is done when each Issue of the Project, and each new Issue that the work needs, has a goal and acceptance criteria in GitHub, and when each dependency between the Issues is a blocked-by link in GitHub.",
        "",
        "The agent changes no code and opens no PR.",
        "",
        parallelRule,
      ].join("\n"),
      skill: undefined,
    },
  ]);
  expect(await detachedAtHead(folder, repo)).toBe(true);
  expect(db.query("SELECT folder, branch FROM agent").all()).toEqual([{ folder, branch: null }]);
  expect(db.query("SELECT agent_id, issue_id, project_id FROM plan").all()).toEqual([{ agent_id: 1, issue_id: null, project_id: 1 }]);
});

test("a plan agent runs until a later agent executes its Issue, or an Issue of its Project in its Repo", async () => {
  const { db, control } = await scene();
  db.exec(billing);
  const running = () => readAgents(db, control.config).map(({ id, label }) => ({ id, label }));
  const issues = () =>
    readWork(db, control.config).issues.map(({ key, stage, agent_id, plan_id }) => ({ key, stage: `${stage.kind} · ${stage.reason}`, agent_id, plan_id }));

  // An agent that started before the plan of the Project does not end it.
  await startAgent(control, { kind: "issue", reference: "#15" }, "manual");
  await startPlan(control, { reference: "#14" });
  await startPlan(control, { reference: "Billing", repo: "data" });
  expect(running()).toEqual([
    { id: 1, label: "#15 Invoices" },
    { id: 2, label: "Plan of #14 One agent for one Issue" },
    { id: 3, label: "Plan of the Project Billing" },
  ]);
  expect(issues()).toEqual([
    { key: "#14", stage: "planned · planning", agent_id: null, plan_id: 2 },
    { key: "#15", stage: "working · no PR yet", agent_id: 1, plan_id: null },
    { key: "#16", stage: "planned · no agent yet", agent_id: null, plan_id: null },
  ]);

  // A later agent for an Issue of the Project in another Repo does not end it.
  db.run("INSERT INTO agent (repo_id, harness, session, block, folder, started_at) VALUES (2, 'flywheel', 'web-session', 'web-block', '/web', 1000)");
  db.run("INSERT INTO work (agent_id, issue_id) VALUES (last_insert_rowid(), 4)");
  expect(readWork(db, control.config).plans).toEqual([
    { agent_id: 2, repo_id: 1, issue_id: 1, project_id: null },
    { agent_id: 3, repo_id: 1, issue_id: null, project_id: 1 },
  ]);

  await startAgent(control, { kind: "issue", reference: "#14" }, "manual");
  expect(running().map(({ id }) => id)).toEqual([1, 3, 4, 5]);
  expect(issues()[0]).toEqual({ key: "#14", stage: "working · no PR yet", agent_id: 5, plan_id: null });

  await startAgent(control, { kind: "issue", reference: "#16" }, "manual");
  expect(running().map(({ id }) => id)).toEqual([1, 4, 5, 6]);
  expect(readWork(db, control.config).plans).toEqual([]);
});

test("a plan start fails with the reason and opens no tab for work that has an agent or a plan agent, and for a reference that matches none or more than one in the Repos of the config", async () => {
  const { db, starts, control } = await scene();
  db.exec(billing);
  await startAgent(control, { kind: "issue", reference: "#15" }, "manual");
  await startPlan(control, { reference: "#14" });
  await startPlan(control, { reference: "https://github.com/users/acme/projects/3", repo: "data" });
  const withWeb = { ...control, config: { ...control.config, repos: control.config.repos.flatMap((repo) => [repo, { ...repo, name: "web" }]) } };
  const failure = (target: PlanTarget, using = control) => startPlan(using, target).then(() => "started", (error: Error) => error.message);
  expect(await failure({ reference: "#15" })).toBe("The Issue #15 has the agent 1 already.");
  expect(await failure({ reference: "https://github.com/acme/data/issues/14" })).toBe("The Issue #14 has the plan agent 2 already.");
  expect(await failure({ reference: "Billing", repo: "data" })).toBe("The Project Billing in the Repo data has the plan agent 3 already.");
  expect(await failure({ reference: "#99" })).toBe("No Issue has the key or the URL #99, and no Project has the URL or the title #99.");
  // The Repo web is not in the config, so its #30 is no Issue to plan, and Billing matches only the Project in the Repo data.
  expect(await failure({ reference: "#30" })).toBe("No Issue has the key or the URL #30, and no Project has the URL or the title #30.");
  expect(await failure({ reference: "Billing" })).toBe("The Project Billing in the Repo data has the plan agent 3 already.");
  expect(await failure({ reference: "Billing" }, withWeb)).toBe(
    "2 Issues or Projects match Billing: https://github.com/users/acme/projects/3 in data, https://github.com/users/acme/projects/3 in web. Give the URL of one, or start the plan agent on the board.",
  );
  expect(starts).toHaveLength(3);
});

test("a fault of the checks of lander doctor for the Repo stops the plan start before it opens a tab or writes a row", async () => {
  const { db, starts, control } = await scene();
  const faultsOf = async () => [{ fault: "Rex does not run.", repair: "rex server start" }];
  const failure = await startPlan({ ...control, faultsOf }, { reference: "#14" }).then(() => "started", (error: Error) => error.message);
  expect(failure).toBe("The agent did not start. Rex does not run. Repair: rex server start");
  expect(starts).toEqual([]);
  expect(db.query("SELECT agent_id FROM plan").all()).toEqual([]);
});

test("telemetry sends one notification when a plan agent needs the user, and the notification names what the agent plans", async () => {
  const { fake, control } = await scene();
  const { id, agent } = await settled(startPlan(control, { reference: "#14" }));
  const warnings: string[] = [];
  const notifications: Notification[] = [];
  const telemetry = superviseAgents(control, (message) => warnings.push(message), async (notification) => {
    notifications.push(notification);
  });
  telemetry.reconcile();
  await Bun.sleep(20);
  fake.report(agent, { kind: "needs_user", reason: "question" });
  for (const deadline = Date.now() + 5_000; notifications.length === 0 && Date.now() < deadline; ) await Bun.sleep(5);
  expect(notifications).toEqual([
    {
      title: `Lander: agent ${id} needs you`,
      message: `Plan of #14 One agent for one Issue. The harness reports: question. Press t on the board to go to its tab.`,
    },
  ]);
  expect(warnings).toEqual([]);
  telemetry.stop();
});
