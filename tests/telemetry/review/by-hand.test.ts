import { expect, test } from "bun:test";
import { readReviewQueue } from "../../../src/core/review-queue.ts";
import { type Control, goToAgent, agentOf } from "../../../src/telemetry/agent.ts";
import { reviewByHand } from "../../../src/telemetry/review/by-hand.ts";
import { startReview } from "../../../src/telemetry/review/agent.ts";
import { pollReviewQueue } from "../../../src/telemetry/review/poll.ts";
import { fakeGitHub, type Recording, recording, signedIn } from "../fake-github.ts";
import { epochDays, metricsOf, reviewLaunched, row, scene } from "../scene.ts";

const temporal = await recording("reviews-tc39-proposal-temporal");
const merged = 'POST /graphql {"owner":"tc39","name":"proposal-temporal","number":3333}';
const missing = 'POST /graphql {"owner":"tc39","name":"proposal-temporal","number":99999}';
// The answer of GitHub for a PR number that no PR of the repository has.
const noPullRequest = {
  data: { viewer: { login: "GClunies" }, repository: { nameWithOwner: "tc39/proposal-temporal", pullRequest: null } },
  errors: [{ type: "NOT_FOUND", path: ["repository", "pullRequest"], message: "Could not resolve to a PullRequest with the number of 99999." }],
};
const here = ["tc39/proposal-temporal"];

/** A scene with the TOML of the test, whose Repo data names tc39/proposal-temporal, and GitHub that gives the recordings to the signed-in user `viewer`. */
async function world(toml = "", viewer = "GClunies", answers: Recording = temporal) {
  const world = await scene(toml);
  const repos = world.control.config.repos.map((repo) => ({ ...repo, github: here }));
  const github = fakeGitHub(signedIn(viewer, { ...answers, [missing]: noPullRequest })).github;
  const control = { ...world.control, config: { ...world.control.config, repos }, github } satisfies Control;
  return { ...world, control };
}

const handNumbers = (control: Control) => readReviewQueue(control.db, control.config.review_queue, control.config.repos).byHand.map(({ pr }) => pr.number);
const firstLines = (starts: { prompt: string }[]) => starts.map(({ prompt }) => prompt.split("\n")[0]);
const refusal = (run: Promise<unknown>) => run.then(() => "started", (error: Error) => error.message);

test("a review by hand takes a URL of a PR or owner/name#number, and each one runs in its own new tab", async () => {
  const { control, starts } = await world();
  const first = await reviewByHand(control, "https://github.com/tc39/proposal-temporal/pull/2894");
  const second = await reviewByHand(control, "tc39/proposal-temporal#3317");
  if (first.kind !== "started" || second.kind !== "started") throw new Error("A review did not start.");
  expect([first.name, second.name]).toEqual(["tc39/proposal-temporal#2894", "tc39/proposal-temporal#3317"]);
  expect(first.launched.tab.block).not.toBe(second.launched.tab.block);
  expect(firstLines(starts)).toEqual([
    "Your review is the PR tc39/proposal-temporal#2894 of ptomato: WIP: Cookbook example showing how to handle icalendar time zones",
    "Your review is the PR tc39/proposal-temporal#3317 of arshaw: Fix ZDT diff issue with ymd travel with opposite sign of ns travel",
  ]);
  expect(handNumbers(control)).toEqual([2894, 3317]);
});

test("each refused review gives one line with the reason, and starts nothing", async () => {
  const closed = JSON.parse(JSON.stringify(temporal[merged]));
  closed.data.repository.pullRequest.state = "CLOSED";
  const { control, starts } = await world("", "GClunies", { ...temporal, 'POST /graphql {"owner":"tc39","name":"proposal-temporal","number":3334}': closed });
  expect(await refusal(reviewByHand(control, "the export PR"))).toBe("the export PR is not a PR. Give a URL of a PR, or owner/name#12.");
  expect(await refusal(reviewByHand(control, "2894"))).toBe("2894 is not a PR. Give a URL of a PR, or owner/name#12.");
  expect(await refusal(reviewByHand(control, "https://github.com/acme/web/pull/3"))).toBe(
    "No Repo of config.toml has the GitHub repository acme/web. The review agent of a PR runs in the folder of its Repo.",
  );
  expect(await refusal(reviewByHand(control, "tc39/proposal-temporal#99999"))).toBe("GitHub has no PR tc39/proposal-temporal#99999.");
  expect(await refusal(reviewByHand(control, "tc39/proposal-temporal#3333"))).toBe("tc39/proposal-temporal#3333 is merged. Lander reviews only an open PR.");
  expect(await refusal(reviewByHand(control, "tc39/proposal-temporal#3334"))).toBe("tc39/proposal-temporal#3334 is closed. Lander reviews only an open PR.");
  expect(starts).toEqual([]);
  expect(control.db.query("SELECT count(*) AS n FROM agent").get()).toEqual({ n: 0 });
});

test("a PR whose review agent runs gets no second one: a review by hand, and the review of the PR on the line of the queue", async () => {
  const { control, starts } = await world('[review_queue]\nrules = [{ title = "^fix" }]\n');
  await pollReviewQueue(control.db, control.github, control.config.review_queue, control.config.repos, () => undefined);
  const [onTheLine] = readReviewQueue(control.db, control.config.review_queue, control.config.repos).pullRequests;
  if (onTheLine === undefined) throw new Error("The queue is empty.");
  const queued = await reviewLaunched(startReview(control, onTheLine, { kind: "queue", close: async () => undefined }));
  const byHand = await reviewByHand(control, "tc39/proposal-temporal#2894");
  expect(await reviewByHand(control, `tc39/proposal-temporal#${onTheLine.number}`)).toMatchObject({ kind: "running", name: "tc39/proposal-temporal#3344", row: { id: queued.id } });
  expect(await reviewByHand(control, "https://github.com/tc39/proposal-temporal/pull/2894")).toMatchObject({
    kind: "running",
    row: { id: byHand.kind === "started" ? byHand.launched.id : 0 },
  });
  expect(starts).toHaveLength(2);
});

test("no filter of the queue applies to a review by hand: a PR that the user opened, a PR of an agent, and a review with enabled = false", async () => {
  const { control } = await world("[review_queue]\nenabled = false\n", "ptomato");
  control.db.exec(`
    INSERT INTO agent (id, repo_id, harness) VALUES (99, 1, 'fake');
    INSERT INTO work (id, agent_id, request) VALUES (1, 99, 'fix it');
    INSERT INTO pull_request (github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state) VALUES ('tc39/proposal-temporal', 3317, 'change', 1, 0, '', 0, 'open');
  `);
  expect(await reviewByHand(control, "tc39/proposal-temporal#2894")).toMatchObject({ kind: "started" });
  expect(await reviewByHand(control, "tc39/proposal-temporal#3317")).toMatchObject({ kind: "started" });
  const { byHand } = readReviewQueue(control.db, control.config.review_queue, control.config.repos);
  expect(byHand.map(({ pr }) => ({ number: pr.number, mine: pr.mine, of_agent: pr.of_agent }))).toEqual([
    { number: 2894, mine: true, of_agent: false },
    { number: 3317, mine: false, of_agent: true },
  ]);
});

test("for a PR whose review agent runs, goToAgent focuses the tab of that agent, and resumes the agent in a new tab first when it is lost, with a resume row of the user, which lander metrics counts with the review as an agent that runs", async () => {
  const scenery = await world();
  const { control, fake, resumes } = scenery;
  await reviewByHand(control, "tc39/proposal-temporal#2894");
  const running = await reviewByHand(control, "tc39/proposal-temporal#2894");
  if (running.kind !== "running") throw new Error("The review by hand does not run.");
  const focused: string[] = [];
  const focus = async (block: string) => void focused.push(block);
  const tabs = { focus, close: async () => undefined };
  expect<object>(await goToAgent(control, running.row, false, tabs)).toEqual({ kind: "tab", block: running.row.block });

  fake.exit(agentOf(running.row));
  const arrival = await goToAgent(control, running.row, true, tabs);
  if (arrival.kind !== "tab") throw new Error("The agent did not resume.");
  const resumed: string = arrival.block;
  expect(resumed).not.toBe(running.row.block);
  expect(focused).toEqual([running.row.block, resumed]);
  expect(control.db.query("SELECT agent_id, started_by FROM agent_resume").all()).toEqual([{ agent_id: running.row.id, started_by: "user" }]);
  const { out } = metricsOf(scenery, epochDays, 2_000);
  expect(row(out, "Stepped in", "flywheel", "total").slice(7, 9)).toEqual(["1", "0"]);
  expect(row(out, "Agents", "flywheel", "total").slice(2, 4)).toEqual(["0", "1"]);
  expect(out).toContain("- Review agents of PRs in the range that do not run, whose end Agents does not count and whose time after their last state Time does not count, because Lander keeps no end of a review: 0");
  expect(resumes.map(({ rexSession }) => rexSession)).toEqual(["tc39/proposal-temporal"]);
  expect(readReviewQueue(control.db, control.config.review_queue, control.config.repos).byHand.map(({ agent }) => agent.block)).toEqual([resumed]);
});

test("two reviews by hand of one PR with no wait start one agent in one tab, and the second says that the start runs", async () => {
  const { control, starts } = await world();
  const [first, second] = await Promise.allSettled([reviewByHand(control, "tc39/proposal-temporal#2894"), reviewByHand(control, "tc39/proposal-temporal#2894")]);
  expect(first).toMatchObject({ status: "fulfilled", value: { kind: "started", name: "tc39/proposal-temporal#2894" } });
  expect(second).toMatchObject({ status: "rejected", reason: new Error("A review of tc39/proposal-temporal#2894 starts already. Its tab opens when that start ends.") });
  expect(starts).toHaveLength(1);
  expect(control.db.query("SELECT count(*) AS n FROM agent").get()).toEqual({ n: 1 });
  expect(control.db.query("SELECT count(*) AS n FROM review_claim").get()).toEqual({ n: 0 });
  expect(await reviewByHand(control, "tc39/proposal-temporal#2894")).toMatchObject({ kind: "running", row: { id: first.status === "fulfilled" && first.value.kind === "started" ? first.value.launched.id : 0 } });
});

test("a start that fails releases its claim, so the user can try again", async () => {
  const { control, starts } = await world();
  const faults = [{ fault: "Rex does not run.", repair: "rex server start" }];
  const failing = { ...control, faultsOf: async () => faults };
  expect(await refusal(reviewByHand(failing, "tc39/proposal-temporal#2894"))).toBe("The agent did not start. Rex does not run. Repair: rex server start");
  expect(control.db.query("SELECT count(*) AS n FROM review_claim").get()).toEqual({ n: 0 });
  expect(await reviewByHand(control, "tc39/proposal-temporal#2894")).toMatchObject({ kind: "started" });
  expect(starts).toHaveLength(1);
});
