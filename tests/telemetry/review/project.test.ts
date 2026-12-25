import { expect, test } from "bun:test";
import { join } from "node:path";
import type { AbsolutePath } from "../../../src/core/config/user-file.ts";
import { readAgents } from "../../../src/core/agent.ts";
import { type ProjectReview, readProjectReviews } from "../../../src/core/project.ts";
import type { Notification } from "../../../src/telemetry/notify.ts";
import { startProjectReview } from "../../../src/telemetry/review/project.ts";
import { superviseAgents } from "../../../src/telemetry/supervise.ts";
import { billing, commitOnOrigin, gitAuthor, reviewLaunched, settled } from "../scene.ts";

/** The worktree of the review of the set of merged PRs 5, 6, and 7 of the Project Billing. */
const worktree = "review-project-1-2ratxs0j7t639";

const parallelRule = "Split the work into as many parallel parts as possible, for speed and for a small context in each part.";

/**
 * The Project Billing of the scene when each of its Issues is done: the agent 1 merged PR 5 for #21 and PR 6 and the fix PR 7 for #22,
 * and #23 closed with no agent.
 */
async function merged(toml = "") {
  const world = await billing(toml);
  world.db.exec(`
    UPDATE issue SET state = 'closed' WHERE id = 23;
    INSERT INTO agent (id, repo_id, harness, block, folder, started_at) VALUES (1, 1, 'flywheel', 'block:1', '/tmp/billing', 1);
    INSERT INTO work (id, agent_id, issue_id) VALUES (21, 1, 21), (22, 1, 22);
    INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state, merge_sha) VALUES
      (5, 'acme/data', 5, 'change', 21, 5, 'h5', 0, 'merged', 'a5'),
      (6, 'acme/data', 6, 'change', 22, 6, 'h6', 0, 'merged', 'a6'),
      (7, 'acme/data', 7, 'fix', 22, 7, 'h7', 0, 'merged', 'a7');
  `);
  const offer = (): ProjectReview => {
    const [review] = readProjectReviews(world.db, world.control.config.repos);
    if (review?.agent !== undefined || review === undefined) throw new Error("No Project review is offered.");
    return review;
  };
  return { ...world, offer };
}

test("a Project review starts one agent in a new tab, in a worktree at the commit of main on the remote with no branch, with no skill, and its first prompt names each Issue and merged PR and the rule of files and lines", async () => {
  const { home, repo, origin, db, fake, starts, control, offer } = await merged('[harness.flywheel]\nreview_skill = "pr-review"\nwriting_skill = "simple-english"\n');
  // The HEAD of the Repo is a local branch with a commit of its own, and the last merge on GitHub is one that the Repo did not fetch yet.
  await Bun.$`git -C ${repo} switch -q -c work && git -C ${repo} ${gitAuthor} commit -q --allow-empty -m ${"Local work"}`;
  const merge = await commitOnOrigin(origin, "Merge PR 7");
  const { id, agent } = await settled(reviewLaunched(startProjectReview(control, offer())));

  const folder = join(home, ".local", "share", "lander", "worktrees", "data", worktree);
  expect<unknown>(agent.folder).toBe(folder);
  expect((await Bun.$`git -C ${folder} branch --show-current`.text()).trim()).toBe("");
  const at = async (ref: string, folder = repo) => (await Bun.$`git -C ${folder} rev-parse ${ref}`.text()).trim();
  // The start also moves main, which no worktree has checked out, to the commit of the remote, and the HEAD of the Repo stays on its branch.
  expect({ worktree: await at("HEAD", folder), main: await at("main"), head: (await Bun.$`git -C ${repo} branch --show-current`.text()).trim() }).toEqual({ worktree: merge, main: merge, head: "work" });
  const prompt = [
    "Your review is the Project Billing in the Repo data: https://github.com/orgs/acme/projects/1",
    "",
    "Each Issue of the Project in the Repo is done. Review how the merged changes of all these Issues fit together as one result, for example duplicated code, two ways to do one thing, and complexity that makes later changes harder.",
    "",
    "#21 Invoice table",
    "https://github.com/acme/data/issues/21",
    "- acme/data#5 https://github.com/acme/data/pull/5, merge commit a5",
    "",
    "#22 Invoice export",
    "https://github.com/acme/data/issues/22",
    "- acme/data#6 https://github.com/acme/data/pull/6, merge commit a6",
    "- acme/data#7 https://github.com/acme/data/pull/7, merge commit a7",
    "",
    "#23 Invoice email",
    "https://github.com/acme/data/issues/23",
    "Closed with no merged PR of an agent. Find the PR that closed it, if one did, and review its changes too.",
    "",
    "Each finding names a file and a line or a range of lines in the merged changes, for example `src/tax.ts:40-52`.",
    "",
    "Your worktree is at origin/HEAD, the default branch on GitHub at the start of this review.",
    "",
    "Post nothing to GitHub. Show the findings in this chat.",
    "",
    parallelRule,
    "",
    "For the findings, the user prefers the skill `simple-english`.",
  ].join("\n");
  expect<unknown>(starts).toStrictEqual([{ command: "flywheel", folder, rexSession: "data", prompt }]);
  expect(fake.prompts(agent.session)).toEqual([prompt]);
  expect(db.query("SELECT project_id, repo_id, agent_id, made_at, ended_at FROM project_review").all()).toEqual([{ project_id: 1, repo_id: 1, agent_id: id, made_at: 1_000, ended_at: null }]);
  expect(db.query("SELECT pull_request_id FROM project_review_pull_request ORDER BY pull_request_id").all()).toEqual([{ pull_request_id: 5 }, { pull_request_id: 6 }, { pull_request_id: 7 }]);
  expect(readProjectReviews(db, control.config.repos).map((review) => review.agent?.id)).toEqual([id]);
  // The agent 1 of the Issues runs until it ends, also after each of its Issues merged.
  expect(readAgents(db, control.config).map(({ id, label }) => ({ id, label }))).toEqual([{ id: 1, label: "#21 Invoice table" }, { id, label: "Review of the Project Billing" }]);
});

test("two starts of one Project review at the same time give one agent, and a start after it gives the agent that runs", async () => {
  const { db, starts, control, offer } = await merged();
  const review = offer();
  const [first, second] = await Promise.allSettled([startProjectReview(control, review), startProjectReview(control, review)]);
  expect(first).toMatchObject({ status: "fulfilled", value: { kind: "started" } });
  expect(second).toMatchObject({ status: "rejected", reason: new Error("A review of the Project Billing in data starts already. Its tab opens when that start ends.") });
  const started = first.status === "fulfilled" && first.value.kind === "started" ? first.value.launched.id : undefined;
  expect(await startProjectReview(control, review)).toMatchObject({ kind: "running", row: { id: started } });
  expect({ starts: starts.length, reviews: db.query("SELECT count(*) AS n FROM project_review").get() }).toEqual({ starts: 1, reviews: { n: 1 } });
});

test("a start whose harness gives no session removes its rows, so the review is offered again, and a later start of the same set uses its worktree", async () => {
  const { home, repo, fake, db, control, offer } = await merged();
  const folder = join(home, ".local", "share", "lander", "worktrees", "data", worktree) as AbsolutePath;
  fake.distrust(folder);
  const { tab, session } = await reviewLaunched(startProjectReview(control, offer()));
  expect(readProjectReviews(db, control.config.repos).map((review) => review.agent?.id)).toEqual([2]);
  fake.exit(tab);
  await expect(session).rejects.toThrow("harness gave no session");
  expect(readProjectReviews(db, control.config.repos).map((review) => review.agent)).toEqual([undefined]);
  expect(db.query("SELECT count(*) AS n FROM project_review").get()).toEqual({ n: 0 });

  const retry = await reviewLaunched(startProjectReview({ ...control, now: () => 2_000 }, offer()));
  fake.answer(retry.tab);
  await retry.session;
  expect(retry.tab.folder).toBe(folder);
  expect((await Bun.$`git -C ${repo} worktree list --porcelain`.text()).match(/^worktree /gm)).toHaveLength(2);
});

test("telemetry watches the agent of a Project review that runs, and notifies with its label", async () => {
  const { fake, db, control, offer } = await merged();
  // The agent of the Issues ended at done, and telemetry cleaned it up, so only the review agent runs.
  db.run("INSERT INTO agent_end (agent_id, ended_at, reason, report, cleaned_at) VALUES (1, 8, 'done', 'Done', 9)");
  const notifications: Notification[] = [];
  const telemetry = superviseAgents(control, () => undefined, async (notification) => void notifications.push(notification), true, () => undefined, async () => undefined);
  const { id, agent } = await settled(reviewLaunched(startProjectReview(control, offer())));
  telemetry.reconcile();
  await Bun.sleep(20);
  const until = async (count: number) => {
    for (const deadline = Date.now() + 5_000; notifications.length < count && Date.now() < deadline; await Bun.sleep(5));
  };
  // An idle Project-review agent with each fact waits for the user, so it is stuck, and a question after its next turn notifies again.
  await until(1);
  fake.report(agent, { kind: "working" });
  fake.report(agent, { kind: "needs_user", reason: "question" });
  await until(2);
  expect(notifications).toEqual([
    { title: `Lander: agent ${id} needs you`, message: "Review of the Project Billing. It is stuck: its turn ended, and only you can move it. Press t on the board to go to its tab." },
    { title: `Lander: agent ${id} needs you`, message: "Review of the Project Billing. The harness reports: question. Press t on the board to go to its tab." },
  ]);
  telemetry.stop();
});
