import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { Board } from "../../../src/board/board.tsx";
import { readAgents } from "../../../src/core/agent.ts";
import type { RexBlockId } from "../../../src/harness/contract.ts";
import { billing, noTelemetry, withSession } from "../../telemetry/scene.ts";

const width = 100;
const height = 14;

/** The rule on the last line of the board, with the key hints at the right, and with a notice at the left. */
const keys = (hints: string) => ` ${"─".repeat(width - 6 - hints.length)} ${hints} ──`;
const notice = (text: string) => ` ── ${text} ${"─".repeat(width - 6 - text.length)}`;

/**
 * The board of the Billing scene when each Issue of Billing is done: the agent 1 merged PR 5 for #21 and PR 6 for #22, and #23 closed
 * with no agent. `focused` and `closed` hold each tab that the board focused and closed. `rows` adds rows before the board starts.
 */
async function board(rows = "") {
  const world = await billing();
  world.db.exec(`
    UPDATE issue SET state = 'closed' WHERE id = 23;
    INSERT INTO agent (id, repo_id, harness, block, folder, started_at) VALUES (1, 1, 'flywheel', 'block:1', '/tmp/billing', 1);
    INSERT INTO work (id, agent_id, issue_id) VALUES (21, 1, 21), (22, 1, 22);
    INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state, merge_sha) VALUES
      (5, 'acme/data', 5, 'change', 21, 5, 'h5', 0, 'merged', 'a5'),
      (6, 'acme/data', 6, 'change', 22, 6, 'h6', 0, 'merged', 'a6');
    ${rows}
  `);
  const focused: string[] = [];
  const closed: string[] = [];
  const tabs = { focus: async (block: RexBlockId) => void focused.push(block), close: async (block: RexBlockId) => void closed.push(block) };
  const { configFile, control } = world;
  const setup = await testRender(() => <Board telemetry={noTelemetry} configFile={configFile} control={control} {...tabs} />, { width, height, kittyKeyboard: true });
  const frame = () => setup.captureCharFrame().split("\n").slice(0, height).map((line) => line.trimEnd());
  const waitFor = async (done: (lines: string[]) => boolean): Promise<string[]> => {
    for (const deadline = Date.now() + 5_000; Date.now() < deadline; await Bun.sleep(10)) {
      await setup.renderOnce();
      if (done(frame())) return frame();
    }
    throw new Error(`The board did not match:\n${frame().join("\n")}`);
  };
  const reviews = () => world.db.query("SELECT agent_id, made_at = ended_at AS skipped, ended_at IS NULL AS runs FROM project_review").all();
  // The agent of the Issues of the Project runs until it ends, so the agents of the test are the review agents.
  const reviewAgents = () => world.db.query<{ agent_id: number }, []>("SELECT agent_id FROM project_review WHERE agent_id IS NOT NULL").all().map(({ agent_id }) => agent_id);
  return { ...world, setup, frame, waitFor, focused, closed, reviews, agents: () => readAgents(world.db, control.config).filter(({ id }) => reviewAgents().includes(id)) };
}

const offered = " › ◇ Project review  Billing  data · 3 Issues · 2 PRs";

test("a Project whose Issues all merged shows one offered review that starts nothing until shift+enter, which starts one agent, and t goes to its tab", async () => {
  const { setup, frame, waitFor, starts, fake, focused, agents } = await board();
  const shown = await waitFor((lines) => lines[3]?.includes("Project review") === true);
  expect(shown.slice(3, 5)).toEqual([offered, ""]);
  expect(shown[height - 1]).toBe(keys("⇧enter review  s skip  ? all keys  q quit"));
  await Bun.sleep(50);
  expect(starts).toEqual([]);
  // `n` creates an Issue only from the line of a Repo or of its Projects, Issues, or requests.
  setup.mockInput.pressKey("n");
  await setup.renderOnce();
  expect(frame()[height - 1]).toBe(keys("⇧enter review  s skip  ? all keys  q quit"));

  setup.mockInput.pressEnter({ shift: true });
  setup.mockInput.pressEnter({ shift: true });
  const started = await waitFor((lines) => lines[3]?.endsWith("■ needs you") === true);
  // An idle review agent waits for no outside fact, so it needs the user.
  expect(started[3]).toBe(`${offered}  ■ needs you`);
  expect(started[height - 1]).toBe(notice("Agent 2 reviews the Project Billing in data."));
  expect(starts).toHaveLength(1);
  const [review] = agents();
  if (review === undefined) throw new Error("No Project review agent.");
  expect(review.label).toBe("Review of the Project Billing");
  const [prompt] = fake.prompts(withSession(review).session);
  expect(prompt).toContain("- acme/data#5 https://github.com/acme/data/pull/5, merge commit a5");
  expect(prompt).toContain("- acme/data#6 https://github.com/acme/data/pull/6, merge commit a6");
  expect(prompt).toContain("Each finding names a file and a line or a range of lines in the merged changes");

  setup.mockInput.pressKey("t");
  expect((await waitFor((lines) => focused.length > 0 && lines[height - 1]?.includes("t tab") === true))[height - 1]).toBe(keys("t tab  s end  ? all keys  q quit"));
  expect(focused).toEqual([review.block]);
  setup.renderer.destroy();
});

test("s skips an offered Project review, and the offer does not come back", async () => {
  const { setup, waitFor, starts, reviews } = await board();
  await waitFor((lines) => lines[3] === offered);
  setup.mockInput.pressKey("s");
  const skipped = await waitFor((lines) => lines[height - 1]?.includes("Skipped") === true);
  expect(skipped[height - 1]).toBe(notice("Skipped the review of the Project Billing in data until a later merge."));
  expect(skipped.join("\n")).not.toContain("Project review");
  expect({ starts, reviews: reviews() }).toEqual({ starts: [], reviews: [{ agent_id: null, skipped: 1, runs: 0 }] });
  setup.renderer.destroy();
});

test("s on a Project review that runs ends it, closes its tab, and removes its line", async () => {
  const { setup, waitFor, closed, agents, reviews } = await board();
  await waitFor((lines) => lines[3] === offered);
  setup.mockInput.pressEnter({ shift: true });
  await waitFor((lines) => lines[3]?.endsWith("■ needs you") === true);
  const [review] = agents();
  if (review === undefined) throw new Error("No Project review agent.");
  setup.mockInput.pressKey("s");
  const ended = await waitFor((lines) => lines[height - 1]?.includes("Ended") === true);
  expect(ended[height - 1]).toBe(notice("Ended the review of the Project Billing in data."));
  expect(ended.join("\n")).not.toContain("Project review");
  expect(closed).toEqual([review.block]);
  expect({ agents: agents(), reviews: reviews() }).toEqual({ agents: [], reviews: [{ agent_id: review.id, skipped: 0, runs: 0 }] });
  setup.renderer.destroy();
});

test("the started review keeps its place and the selection when another Project is offered too, so s ends it and the other offer stays", async () => {
  const { setup, waitFor, reviews } = await board(`
    INSERT INTO project (id, tracker, source_id, title, url) VALUES (2, 'github', 'p2', 'Alpha', 'https://github.com/orgs/acme/projects/2');
    INSERT INTO issue_project (issue_id, project_id, position) VALUES (1, 2, 0);
    INSERT INTO work (id, agent_id, issue_id) VALUES (14, 1, 1);
    INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state, merge_sha) VALUES (4, 'acme/data', 4, 'change', 14, 4, 'h4', 0, 'merged', 'a4');
  `);
  const alpha = "   ◇ Project review  Alpha  data · 1 Issue · 1 PR";
  await waitFor((lines) => lines[4]?.includes("Billing") === true);
  setup.mockInput.pressArrow("down");
  await waitFor((lines) => lines[4] === offered);
  setup.mockInput.pressEnter({ shift: true });
  const started = await waitFor((lines) => lines[4]?.endsWith("■ needs you") === true);
  expect(started.slice(3, 5)).toEqual([alpha, `${offered}  ■ needs you`]);
  setup.mockInput.pressKey("s");
  const ended = await waitFor((lines) => lines[height - 1]?.includes("Ended") === true);
  expect(ended[height - 1]).toBe(notice("Ended the review of the Project Billing in data."));
  expect(ended[3]).toBe(alpha);
  expect(reviews()).toEqual([{ agent_id: 2, skipped: 0, runs: 0 }]);
  setup.renderer.destroy();
});

test("a filter hides the line of a Project review", async () => {
  const { setup, waitFor } = await board();
  await waitFor((lines) => lines[3] === offered);
  setup.mockInput.pressKey("/");
  setup.mockInput.pressKey("I");
  expect((await waitFor((lines) => lines[height - 1]?.includes("/I") === true)).join("\n")).not.toContain("Project review");
  setup.renderer.destroy();
});
