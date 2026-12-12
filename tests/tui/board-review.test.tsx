import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { Board } from "../../src/board/board.tsx";
import { lastReviewMission } from "../../src/core/review-queue.ts";
import type { RexBlockId } from "../../src/harness/contract.ts";
import { scene, withSession, noSources, noTelemetry } from "../telemetry/scene.ts";

const width = 100;

/** The board of a scene whose Repo names acme/data, with two open PRs that ask the user for a review, drawn in this process with the fake harness. */
async function board(toml = "") {
  const world = await scene(toml);
  const repos = world.control.config.repos.map((repo) => ({ ...repo, github: ["acme/data"] }));
  const control = { ...world.control, config: { ...world.control.config, repos } };
  for (const [number, title, opened_at] of [[12, "Fix the totals", 100], [13, "Add the export", 200]] as const) {
    world.db
      .query("INSERT INTO review_candidate (github_repo, number, title, author, url, opened_at, mine, requested, reviewed_at, teams, paths) VALUES ('acme/data', ?, ?, 'mona', ?, ?, 0, 1, NULL, '[]', '[]')")
      .run(number, title, `https://github.com/acme/data/pull/${number}`, opened_at);
  }
  const closed: RexBlockId[] = [];
  const tabs = { focus: async () => undefined, close: async (block: RexBlockId) => void closed.push(block) };
  const { configFile } = world;
  const setup = await testRender(() => <Board sources={noSources} telemetry={noTelemetry} configFile={configFile} control={control} {...tabs} />, { width, height: 9, kittyKeyboard: true });
  const frame = () => setup.captureCharFrame().split("\n").map((line) => line.trimEnd());
  const waitFor = async (done: (lines: string[]) => boolean): Promise<string[]> => {
    for (const deadline = Date.now() + 5_000; Date.now() < deadline; await Bun.sleep(10)) {
      await setup.renderOnce();
      if (done(frame())) return frame();
    }
    throw new Error(`The board did not match:\n${frame().join("\n")}`);
  };
  const review = () => {
    const row = lastReviewMission(world.db);
    if (row === undefined) throw new Error("No review mission.");
    return withSession(row);
  };
  return { ...world, setup, closed, waitFor, review };
}

/** The selected line of the review queue. */
const line = (text: string, author = "mona", contact = "") => ` › ◇ Review queue ${text}  ${author}${contact}`;
/** The bottom border of the chat box, the last line of the board: the chat status at the left, and the key hints or a notice at the right. */
const bottom = (keys: string, status = "○ idle") => ` ╰ ${status} ${"─".repeat(width - 9 - status.length - keys.length)} ${keys} ─╯`;

test("the board shows the count of the review queue and its PR, reviews it on shift+enter, gives the yes on y, and loads the next PR only after a finish or a skip", async () => {
  const { db, setup, fake, closed, waitFor, review } = await board();
  const first = await waitFor((lines) => lines[3]?.includes("Review queue") === true);
  expect(first[3]).toBe(line("2  acme/data#12  Fix the totals"));
  expect(first[8]).toBe(bottom("⇧enter review  t tab  y post  s skip  ? all keys  q quit"));

  setup.mockInput.pressEnter({ shift: true });
  const idle = await waitFor((lines) => lines[3]?.endsWith("idle") === true);
  expect(idle[3]).toBe(line("2  acme/data#12  Fix the totals", "mona", "  ○ idle"));
  expect(idle[8]).toBe(bottom("Mission 1 reviews acme/data#12."));
  const reviewOf12 = review();

  // An older PR that asks for a review comes first in the order, but the PR under review stays first until the user finishes or skips it.
  db.run("INSERT INTO review_candidate (github_repo, number, title, author, url, opened_at, mine, requested, reviewed_at, teams, paths) VALUES ('acme/data', 11, 'Old fix', 'lisa', 'https://github.com/acme/data/pull/11', 50, 0, 1, NULL, '[]', '[]')");
  setup.mockInput.pressKey("R");
  expect((await waitFor((lines) => lines[3]?.startsWith(" › ◇ Review queue 3") === true))[3]).toBe(line("3  acme/data#12  Fix the totals", "mona", "  ○ idle"));

  setup.mockInput.pressKey("y");
  expect((await waitFor((lines) => lines[8]?.includes("posts") === true))[8]).toBe(bottom("The review mission posts the review of acme/data#12."));
  expect(fake.prompts(reviewOf12.session).slice(1)).toEqual(["The user says yes to your draft review of acme/data#12. Post it on GitHub now."]);

  // The review is on GitHub: telemetry sees that GitHub no longer asks the user, and that the user has a review of the PR.
  db.run("UPDATE review_candidate SET requested = 0, reviewed_at = 5000 WHERE number = 12");
  setup.mockInput.pressKey("R");
  expect((await waitFor((lines) => lines[3]?.includes("#11") === true))[3]).toBe(line("2  acme/data#11  Old fix", "lisa"));

  setup.mockInput.pressKey("s");
  const skipped = await waitFor((lines) => lines[3]?.includes("#13") === true);
  expect(skipped[3]).toBe(line("2  acme/data#13  Add the export"));
  expect(skipped[8]).toBe(bottom("Skipped acme/data#11. It goes to the end of the review queue."));

  setup.mockInput.pressEnter({ shift: true });
  await waitFor((lines) => lines[3]?.endsWith("idle") === true);
  expect(review().session).not.toBe(reviewOf12.session);
  expect(closed).toEqual([reviewOf12.block]);
  setup.renderer.destroy();
}, 20_000);

test("with enabled = false, the board shows no review queue", async () => {
  const { setup, waitFor } = await board("[review_queue]\nenabled = false\n");
  const lines = await waitFor((shown) => shown[5]?.includes("#14") === true);
  expect(lines.slice(0, 6)).toEqual([
    " ◆ Lander                                                              ◌ telemetry starts  read now",
    " 1 Issue  ○ 1 planned",
    "",
    " › data  1 Issue  ─────────────────────────────────────────────────────────────────────────────────",
    "     No Project  ━━━━━━━━━━  0/1 landed",
    "       #14  Mission for one payload                                                  ○ planned",
  ]);
  setup.renderer.destroy();
});
