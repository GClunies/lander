import { expect, spyOn, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { Board } from "../../../src/board/board.tsx";
import { lastReviewAgent } from "../../../src/core/review-queue.ts";
import type { RexBlockId } from "../../../src/harness/contract.ts";
import { scene, withSession, noTelemetry } from "../../telemetry/scene.ts";

const width = 100;

/**
 * The board of a scene whose Repo names acme/data, with two open PRs that ask the user for a review, drawn in this process with the fake
 * harness. `tick` runs the 15 second tick of the board at once, which reads config.toml again.
 */
async function board(toml = "") {
  const world = await scene(toml, undefined, ["acme/data"]);
  const { control } = world;
  for (const [number, title, opened_at] of [[12, "Fix the totals", 100], [13, "Add the export", 200]] as const) {
    world.db
      .query("INSERT INTO review_candidate (github_repo, number, title, author, url, opened_at, mine, requested, reviewed_at, teams, paths) VALUES ('acme/data', ?, ?, 'mona', ?, ?, 0, 1, NULL, '[]', '[]')")
      .run(number, title, `https://github.com/acme/data/pull/${number}`, opened_at);
  }
  const closed: RexBlockId[] = [];
  const tabs = { focus: async () => undefined, close: async (block: RexBlockId) => void closed.push(block) };
  const { configFile } = world;
  const intervals = spyOn(globalThis, "setInterval");
  const setup = await testRender(() => <Board telemetry={noTelemetry} configFile={configFile} control={control} {...tabs} />, { width, height: 9, kittyKeyboard: true });
  const tick = intervals.mock.calls.find(([, delay]) => delay === 15_000)?.[0];
  intervals.mockRestore();
  if (typeof tick !== "function") throw new Error("The board has no 15 second tick.");
  const frame = () => setup.captureCharFrame().split("\n").map((line) => line.trimEnd());
  const waitFor = async (done: (lines: string[]) => boolean): Promise<string[]> => {
    for (const deadline = Date.now() + 5_000; Date.now() < deadline; await Bun.sleep(10)) {
      await setup.renderOnce();
      if (done(frame())) return frame();
    }
    throw new Error(`The board did not match:\n${frame().join("\n")}`);
  };
  const review = () => {
    const row = lastReviewAgent(world.db);
    if (row === undefined) throw new Error("No review agent.");
    return withSession(row);
  };
  return { ...world, setup, closed, waitFor, review, tick: () => tick() };
}

/** The selected line of the review queue. */
const line = (text: string, author = "mona", contact = "") => ` › ◇ Review queue ${text}  ${author}${contact}`;
/** The rule on the last line of the board, with the key hints at the right, and with a notice at the left. */
const keys = (hints: string) => ` ${"─".repeat(width - 6 - hints.length)} ${hints} ──`;
const notice = (text: string) => ` ── ${text} ${"─".repeat(width - 6 - text.length)}`;

/** Line 6 of a first prompt of a review: when the agent posts the review. */
const post = (prompt: string | undefined) => prompt?.split("\n")[5];
const askPost =
  'The gate post_review of this Repo is "ask". So show the draft in this tab, and ask the user there whether to post it, with yes and no. Ask with your own tool that asks the user a question, so that the tab shows that you wait for the user. Make each change that the user asks for, and ask again. Post the review on GitHub only after a yes, and post it one time for that yes. Post nothing to GitHub before the yes.';
const autoPost = 'The gate post_review of this Repo is "auto". So post the review on GitHub when the draft is done.';

test("the board shows the count of the review queue and its PR, reviews it on shift+enter, keeps the line and the prompt of the review after a change of post_review in config.toml, shows needs you while the agent asks the user in its tab, gives no yes on y, and loads the next PR only after a finish or a skip", async () => {
  const { db, setup, fake, closed, waitFor, review, configFile, tick } = await board();
  const first = await waitFor((lines) => lines[3]?.includes("Review queue") === true);
  expect(first[3]).toBe(line("2  acme/data#12  Fix the totals"));
  expect(first[8]).toBe(keys("⇧enter review  t tab  s skip  ? all keys  q quit"));

  setup.mockInput.pressEnter({ shift: true });
  // An idle review agent waits for no outside fact, so it needs the user.
  const stuck = await waitFor((lines) => lines[3]?.endsWith("■ needs you") === true);
  expect(stuck[3]).toBe(line("2  acme/data#12  Fix the totals", "mona", "  ■ needs you"));
  expect(stuck[8]).toBe(notice("Agent 1 reviews acme/data#12."));
  const reviewOf12 = review();

  expect(post(fake.prompts(reviewOf12.session)[0])).toBe(askPost);

  // An older PR that asks for a review comes first in the order, but the PR under review stays first until the user finishes or skips it.
  db.run("INSERT INTO review_candidate (github_repo, number, title, author, url, opened_at, mine, requested, reviewed_at, teams, paths) VALUES ('acme/data', 11, 'Old fix', 'lisa', 'https://github.com/acme/data/pull/11', 50, 0, 1, NULL, '[]', '[]')");
  // The user sets post_review = "auto" in config.toml during the review. The tick reads the new config, and only that read loads the new row.
  await Bun.write(configFile, `[gates]\npost_review = "auto"\n${await Bun.file(configFile).text()}`);
  tick();
  expect((await waitFor((lines) => lines[3]?.startsWith(" › ◇ Review queue 3") === true))[3]).toBe(line("3  acme/data#12  Fix the totals", "mona", "  ■ needs you"));

  // The agent shows its draft in its tab and asks the user there, and its harness reports the question.
  fake.report(reviewOf12, { kind: "needs_user", reason: "question" });
  expect((await waitFor((lines) => lines[3]?.includes("? needs you") === true))[3]).toBe(line("3  acme/data#12  Fix the totals", "mona", "  ? needs you"));
  // The board gives the agent no yes: the user answers in the tab.
  setup.mockInput.pressKey("y");
  await waitFor((lines) => lines[8] === notice("The selected line waits for no yes to promote."));
  // The review keeps its first prompt, and it gets no other prompt.
  expect(fake.prompts(reviewOf12.session).map(post)).toEqual([askPost]);

  // The review is on GitHub: telemetry sees that GitHub no longer asks the user, and that the user has a review of the PR.
  db.run("UPDATE review_candidate SET requested = 0, reviewed_at = 5000 WHERE number = 12");
  setup.mockInput.pressKey("R");
  expect((await waitFor((lines) => lines[3]?.includes("#11") === true))[3]).toBe(line("2  acme/data#11  Old fix", "lisa"));

  setup.mockInput.pressKey("s");
  const skipped = await waitFor((lines) => lines[3]?.includes("#13") === true);
  expect(skipped[3]).toBe(line("2  acme/data#13  Add the export"));
  expect(skipped[8]).toBe(notice("Skipped acme/data#11. It goes to the end of the review queue."));

  setup.mockInput.pressEnter({ shift: true });
  await waitFor((lines) => lines[3]?.endsWith("■ needs you") === true);
  expect(review().session).not.toBe(reviewOf12.session);
  // The next review starts with the gate of the new config.
  expect(fake.prompts(review().session).map(post)).toEqual([autoPost]);
  expect(closed).toEqual([reviewOf12.block]);
  setup.renderer.destroy();
}, 20_000);

test("with enabled = false, the board shows no review queue", async () => {
  const { setup, waitFor } = await board("[review_queue]\nenabled = false\n");
  const lines = await waitFor((shown) => shown[5]?.includes("#14") === true);
  expect(lines.slice(0, 6)).toEqual([
    " ◆ Lander                                                              ◌ telemetry starts  read now",
    " 1 Issue  ○ 1 ready",
    "",
    " › data  1 Issue  ─────────────────────────────────────────────────────────────────────────────────",
    "     No Project  ━━━━━━━━━━  0/1 done",
    "       #14  One agent for one Issue                                                    ○ ready",
  ]);
  setup.renderer.destroy();
});
