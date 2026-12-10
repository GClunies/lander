import { expect, test } from "bun:test";
import { join } from "node:path";
import writingSkill from "../../skills/lander-writing/SKILL.md" with { type: "text" };
import { startMission } from "../../src/telemetry/mission.ts";
import { scene } from "./scene.ts";

const rules = [
  "Only signals from GitHub and Linear move the payload to its next stage. You cannot mark the payload merged, deployed, or landed. Lander delivers each new signal to you as a fact with a link, for example: check `test` failed on PR 12.",
  "",
  "Answer each review thread on your PR, from a person or a bot, with a change, a reply, or both. You need no approval of the user to reply in a thread on your PR.",
  "",
  "Lander tells you when a PR is ready to merge: CI passed, and each review thread has an answer. Then turn on auto-merge with `gh pr merge --auto`, so that GitHub decides the merge. Do not merge a PR before Lander tells you that it is ready.",
  "",
  "Split the work into as many parallel parts as possible, for speed and for a small context in each part.",
];
/** The preference for the writing skill of Lander, which follows it at the end of the prompt. */
const landerWriting = [
  "For each PR title, PR body, thread reply, and Issue text, the user prefers the writing skill of Lander, at the end of this prompt.",
  "",
  writingSkill.trimEnd(),
];

test("a start makes a worktree on a new branch, opens one tab with the first prompt and the work skill, and writes one mission row and one payload row", async () => {
  const { home, repo, db, fake, starts, control } = await scene('[harness.flywheel]\nwork_skill = "pstack:poteto-mode"\n');
  const { id, mission } = await startMission(control, { kind: "issue", reference: "#14" }, "manual");

  const folder = join(home, ".local", "share", "lander", "worktrees", "data", "14");
  expect<unknown>(mission.folder).toBe(folder);
  expect((await Bun.$`git -C ${folder} branch --show-current`.text()).trim()).toBe("lander/14");
  expect((await Bun.$`git -C ${repo} worktree list --porcelain`.text()).split("\n")).toContain(`worktree ${await Bun.$`realpath ${folder}`.text().then((t) => t.trim())}`);

  const prompt = [
    "Your payload is the Issue #14 of the Repo data: Mission for one payload",
    "https://github.com/acme/data/issues/14",
    "",
    "## Acceptance criteria",
    "",
    "- [ ] A start writes one mission row.",
    "",
    "The payload is done when the change meets each acceptance criterion of the Issue.",
    "",
    ...rules,
    "",
    "For the work, the user prefers the skill `pstack:poteto-mode`.",
    ...landerWriting,
  ].join("\n");
  expect<unknown>(starts).toEqual([{ command: "flywheel", folder, prompt, skill: "pstack:poteto-mode" }]);
  expect(fake.prompts(mission.session)).toEqual([prompt]);

  expect(db.query("SELECT id, repo_id, harness, start, session, block, folder, started_at FROM mission").all()).toEqual([
    { id, repo_id: 1, harness: "flywheel", start: "manual", session: mission.session, block: mission.block, folder, started_at: 1_000 },
  ]);
  expect(db.query("SELECT mission_id, issue_id, request FROM payload").all()).toEqual([{ mission_id: id, issue_id: 1, request: null }]);
});

test("a start for a request with no Issue gives the request in the first prompt, with no skill when the config names none", async () => {
  const { db, starts, control } = await scene();
  const { id } = await startMission(control, { kind: "request", repo: "data", text: "Fix the typo in the README" }, "manual");
  expect(starts.map(({ prompt, skill }) => ({ prompt, skill }))).toEqual([
    {
      prompt: ["Your payload is this request in the Repo data:", "", "Fix the typo in the README", "", "The payload is done when the change does what the request asks.", "", ...rules, "", ...landerWriting].join("\n"),
      skill: undefined,
    },
  ]);
  expect(starts[0]?.folder.endsWith("/worktrees/data/fix-the-typo-in-the-readme-rs")).toBe(true);
  expect(db.query("SELECT mission_id, issue_id, request FROM payload").all()).toEqual([{ mission_id: id, issue_id: null, request: "Fix the typo in the README" }]);
});

test("the first prompt names the writing skill of the config, and gives no text of the writing skill of Lander", async () => {
  const { starts, control } = await scene('[harness.flywheel]\nwriting_skill = "simple-english"\n');
  await startMission(control, { kind: "issue", reference: "#14" }, "manual");
  const prompt = starts[0]?.prompt ?? "";
  expect(prompt.split("\n").slice(-1)).toEqual(["For each PR title, PR body, thread reply, and Issue text, the user prefers the skill `simple-english`."]);
  expect(prompt).not.toContain(writingSkill.trimEnd());
});

test("a start fails with a reason and opens no tab for an Issue that has a mission, an unknown Issue, or an unknown Repo", async () => {
  const { starts, control } = await scene();
  await startMission(control, { kind: "issue", reference: "https://github.com/acme/data/issues/14" }, "manual");
  const failure = (target: Parameters<typeof startMission>[1]) => startMission(control, target, "manual").then(() => "started", (error: Error) => error.message);
  expect(await failure({ kind: "issue", reference: "#14" })).toBe("The Issue #14 has the mission 1 already.");
  expect(await failure({ kind: "issue", reference: "#99" })).toBe("No Issue has the key or the URL #99.");
  expect(await failure({ kind: "request", repo: "web", text: "Fix it" })).toBe("config.toml has no Repo with the name web. The name of a Repo is the last part of its path.");
  expect(starts).toHaveLength(1);
});

test("a fault of the checks of lander doctor for the Repo stops the start before it makes a worktree, a tab, or a row", async () => {
  const { home, db, starts, control } = await scene();
  const faultsOf = async () => [
    { fault: "Rex does not run.", repair: "rex server start" },
    { fault: "Telemetry does not run.", repair: "lander telemetry" },
  ];
  const failure = await startMission({ ...control, faultsOf }, { kind: "issue", reference: "#14" }, "manual").then(() => "started", (error: Error) => error.message);
  expect(failure).toBe("The mission did not start. Rex does not run. Repair: rex server start Telemetry does not run. Repair: lander telemetry");
  expect(starts).toEqual([]);
  expect(await Bun.file(join(home, ".local", "share", "lander", "worktrees", "data", "14")).exists()).toBe(false);
  expect(db.query("SELECT id FROM mission").all()).toEqual([]);
});
