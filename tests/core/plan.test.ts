import { expect, test } from "bun:test";
import { readMissions } from "../../src/core/mission.ts";
import { readWork } from "../../src/core/work.ts";
import { startMission } from "../../src/telemetry/mission.ts";
import type { Notification } from "../../src/telemetry/notify.ts";
import { type PlanTarget, startPlan } from "../../src/telemetry/plan.ts";
import { superviseMissions } from "../../src/telemetry/supervise.ts";
import { scene } from "../telemetry/scene.ts";

const parallelRule = "Split the work into as many parallel parts as possible, for speed and for a small context in each part.";

/** The Project Billing, with the Issues #15 and #16 in the Repo data, and the Issue #30 in the Repo web, which is not in the config. */
const billing = `
  INSERT INTO repo (id, name) VALUES (2, 'web');
  INSERT INTO project (id, tracker, source_id, title, url) VALUES (1, 'github', 'p3', 'Billing', 'https://github.com/users/acme/projects/3');
  INSERT INTO issue (id, repo_id, project_id, tracker, source_id, key, title, body, url, state) VALUES
    (2, 1, 1, 'github', 'i15', '#15', 'Invoices', '', 'https://github.com/acme/data/issues/15', 'open'),
    (3, 1, 1, 'github', 'i16', '#16', 'Refunds', '', 'https://github.com/acme/data/issues/16', 'open'),
    (4, 2, 1, 'github', 'i30', '#30', 'Billing page', '', 'https://github.com/acme/web/issues/30', 'open');
`;

test("a plan start opens one tab in the main checkout of the Repo with the plan skill, and writes one mission row, one plan row, and no payload", async () => {
  const { repo, db, fake, starts, control } = await scene('[harness.flywheel]\nplan_skill = "grilling"\n');
  const { id, mission } = await startPlan(control, { reference: "#14" });

  const prompt = [
    "Your mission plans the Issue #14 of the Repo data: Mission for one payload",
    "https://github.com/acme/data/issues/14",
    "",
    "## Acceptance criteria",
    "",
    "- [ ] A start writes one mission row.",
    "",
    "The plan is done when the Issue, and each new Issue that the work needs, has a goal and acceptance criteria in GitHub.",
    "",
    "The mission changes no code and opens no PR.",
    "",
    parallelRule,
  ].join("\n");
  expect<unknown>(starts).toEqual([{ command: "flywheel", folder: repo, prompt, skill: "grilling" }]);
  expect(fake.prompts(mission.session)).toEqual([prompt]);
  expect((await Bun.$`git -C ${repo} worktree list --porcelain`.text()).match(/^worktree /gm)).toHaveLength(1);

  expect(db.query("SELECT id, repo_id, harness, start, session, block, folder, started_at FROM mission").all()).toEqual([
    { id, repo_id: 1, harness: "flywheel", start: "manual", session: mission.session, block: mission.block, folder: repo, started_at: 1_000 },
  ]);
  expect(db.query("SELECT mission_id, issue_id, project_id FROM plan").all()).toEqual([{ mission_id: id, issue_id: 1, project_id: null }]);
  expect(db.query("SELECT id FROM payload").all()).toEqual([]);
});

test("the plan of a Project gives its Issues in the Repo and states the blocked-by links, with no skill when the config names none", async () => {
  const { db, starts, control } = await scene();
  db.exec(billing);
  await startPlan(control, { reference: "Billing", repo: "data" });
  expect(starts.map(({ prompt, skill }) => ({ prompt, skill }))).toEqual([
    {
      prompt: [
        "Your mission plans the Project Billing of the Repo data:",
        "https://github.com/users/acme/projects/3",
        "",
        "The Project has these Issues in the Repo:",
        "- #15 Invoices: https://github.com/acme/data/issues/15",
        "- #16 Refunds: https://github.com/acme/data/issues/16",
        "",
        "The plan is done when each Issue of the Project, and each new Issue that the work needs, has a goal and acceptance criteria in GitHub, and when each dependency between the Issues is a blocked-by link in GitHub.",
        "",
        "The mission changes no code and opens no PR.",
        "",
        parallelRule,
      ].join("\n"),
      skill: undefined,
    },
  ]);
  expect(db.query("SELECT mission_id, issue_id, project_id FROM plan").all()).toEqual([{ mission_id: 1, issue_id: null, project_id: 1 }]);
});

test("a plan mission runs until a later mission executes its Issue, or an Issue of its Project in its Repo", async () => {
  const { db, control } = await scene();
  db.exec(billing);
  const running = () => readMissions(db).map(({ id, label }) => ({ id, label }));
  const issues = () =>
    readWork(db, control.config.mission).issues.map(({ key, stage, mission_id, plan_id }) => ({ key, stage: `${stage.kind} · ${stage.reason}`, mission_id, plan_id }));

  // A mission that started before the plan of the Project does not end it.
  await startMission(control, { kind: "issue", reference: "#15" }, "manual");
  await startPlan(control, { reference: "#14" });
  await startPlan(control, { reference: "Billing", repo: "data" });
  expect(running()).toEqual([
    { id: 1, label: "#15 Invoices" },
    { id: 2, label: "Plan of #14 Mission for one payload" },
    { id: 3, label: "Plan of the Project Billing" },
  ]);
  expect(issues()).toEqual([
    { key: "#14", stage: "planned · planning", mission_id: null, plan_id: 2 },
    { key: "#15", stage: "working · no PR yet", mission_id: 1, plan_id: null },
    { key: "#16", stage: "planned · no mission yet", mission_id: null, plan_id: null },
    { key: "#30", stage: "planned · no mission yet", mission_id: null, plan_id: null },
  ]);

  // A later mission for an Issue of the Project in another Repo does not end it.
  db.run("INSERT INTO mission (repo_id, harness, session, block, folder, started_at) VALUES (2, 'flywheel', 'web-session', 'web-block', '/web', 1000)");
  db.run("INSERT INTO payload (mission_id, issue_id) VALUES (last_insert_rowid(), 4)");
  expect(readWork(db, control.config.mission).plans).toEqual([
    { mission_id: 2, repo_id: 1, issue_id: 1, project_id: null },
    { mission_id: 3, repo_id: 1, issue_id: null, project_id: 1 },
  ]);

  await startMission(control, { kind: "issue", reference: "#14" }, "manual");
  expect(running().map(({ id }) => id)).toEqual([1, 3, 4, 5]);
  expect(issues()[0]).toEqual({ key: "#14", stage: "working · no PR yet", mission_id: 5, plan_id: null });

  await startMission(control, { kind: "issue", reference: "#16" }, "manual");
  expect(running().map(({ id }) => id)).toEqual([1, 4, 5, 6]);
  expect(readWork(db, control.config.mission).plans).toEqual([]);
});

test("a plan start fails with the reason and opens no tab for work that has a mission or a plan mission, and for a reference that matches none or more than one", async () => {
  const { db, starts, control } = await scene();
  db.exec(billing);
  await startMission(control, { kind: "issue", reference: "#15" }, "manual");
  await startPlan(control, { reference: "#14" });
  await startPlan(control, { reference: "https://github.com/users/acme/projects/3", repo: "data" });
  const failure = (target: PlanTarget) => startPlan(control, target).then(() => "started", (error: Error) => error.message);
  expect(await failure({ reference: "#15" })).toBe("The Issue #15 has the mission 1 already.");
  expect(await failure({ reference: "https://github.com/acme/data/issues/14" })).toBe("The Issue #14 has the plan mission 2 already.");
  expect(await failure({ reference: "Billing", repo: "data" })).toBe("The Project Billing in the Repo data has the plan mission 3 already.");
  expect(await failure({ reference: "#99" })).toBe("No Issue has the key or the URL #99, and no Project has the URL or the title #99.");
  expect(await failure({ reference: "Billing" })).toBe(
    "2 Issues or Projects match Billing: https://github.com/users/acme/projects/3 in data, https://github.com/users/acme/projects/3 in web. Give the URL of one, or start the plan mission on the board.",
  );
  expect(starts).toHaveLength(3);
});

test("a fault of the checks of lander doctor for the Repo stops the plan start before it opens a tab or writes a row", async () => {
  const { db, starts, control } = await scene();
  const faultsOf = async () => [{ fault: "Rex does not run.", repair: "rex server start" }];
  const failure = await startPlan({ ...control, faultsOf }, { reference: "#14" }).then(() => "started", (error: Error) => error.message);
  expect(failure).toBe("The mission did not start. Rex does not run. Repair: rex server start");
  expect(starts).toEqual([]);
  expect(db.query("SELECT mission_id FROM plan").all()).toEqual([]);
});

test("telemetry sends one notification when a plan mission needs the user, and the notification names what the mission plans", async () => {
  const { fake, control } = await scene();
  const { id, mission } = await startPlan(control, { reference: "#14" });
  const warnings: string[] = [];
  const notifications: Notification[] = [];
  const telemetry = superviseMissions(control, (message) => warnings.push(message), async (notification) => {
    notifications.push(notification);
  });
  telemetry.reconcile();
  await Bun.sleep(20);
  fake.report(mission, { kind: "needs_user", reason: "question" });
  for (const deadline = Date.now() + 5_000; notifications.length === 0 && Date.now() < deadline; ) await Bun.sleep(5);
  expect(notifications).toEqual([
    {
      title: `Lander: mission ${id} needs you`,
      message: `Plan of #14 Mission for one payload. The harness reports: question. Press t on the board, or run: rex block focus ${mission.block}`,
    },
  ]);
  expect(warnings).toEqual([]);
  telemetry.stop();
});
