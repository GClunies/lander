import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { Board } from "../../../src/board/board.tsx";
import { recordRungs } from "../../../src/core/rungs/rungs.ts";
import { scene, startAgent, noTelemetry } from "../../telemetry/scene.ts";

/** The board of an agent for #14 with its mergeable PR 12 of acme/data, with no [gates] table, so the merge gate of the Repo asks. */
async function mergeBoard() {
  const world = await scene();
  const { id, agent } = await startAgent(world.control, { kind: "issue", reference: "#14" });
  world.db.exec(`
    INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state) VALUES (1, 'acme/data', 12, 'change', 1, 1500, 'h1', 1500, 'open');
    INSERT INTO check_run (pull_request_id, commit_sha, name, state) VALUES (1, 'h1', 'test', 'passed');
    INSERT INTO thread (id, source_id, pull_request_id, resolved) VALUES (1, 't1', 1, 0);
    INSERT INTO comment (source_id, thread_id, author, author_kind, body, posted_at) VALUES ('c1', 1, 'greptile-apps[bot]', 'bot', 'This value can be null.', 2000);
    INSERT INTO comment (source_id, thread_id, agent_id, author, author_kind, body, posted_at) VALUES ('c2', 1, ${id}, 'GClunies', 'person', 'The value is never null here.', 2100);
    INSERT INTO comment (source_id, pull_request_id, agent_id, author, author_kind, body, posted_at) VALUES ('c3', 1, ${id}, 'GClunies', 'person', 'The PR adds the null check of the config.', 1600);
  `);
  const setup = await testRender(() => <Board telemetry={noTelemetry} configFile={world.configFile} control={world.control} focus={async () => undefined} close={async () => undefined} />, {
    width: 120,
    height: 20,
    kittyKeyboard: true,
  });
  const frame = () => setup.captureCharFrame().split("\n").map((line) => line.trimEnd());
  const waitFor = async (done: (lines: string[]) => boolean): Promise<string[]> => {
    for (const deadline = Date.now() + 5_000; Date.now() < deadline; await Bun.sleep(10)) {
      await setup.renderOnce();
      if (done(frame())) return frame();
    }
    throw new Error(`The board did not match:\n${frame().join("\n")}`);
  };
  /** Waits for the line of #14, and selects it. */
  const selectIssue = async () => {
    await waitFor((lines) => lines[6]?.includes("needs you") === true);
    setup.mockInput.pressKey("j");
    setup.mockInput.pressKey("j");
    setup.mockInput.pressKey("j");
    return waitFor((lines) => lines[6]?.startsWith(" ›") === true);
  };
  return { ...world, agent, setup, waitFor, selectIssue };
}

test("with the merge gate ask, the line of a mergeable PR asks nothing and has no m, the agent that asks the user in its tab shows needs you, and w shows the last texts of the agent", async () => {
  const { db, fake, agent, setup, waitFor, selectIssue } = await mergeBoard();
  const mergeable = await waitFor((lines) => lines[6]?.includes("needs you") === true);
  expect(mergeable[1]).toBe(" 1 Issue  ● 1 mergeable");
  expect(mergeable[6]).toContain("#14  One agent for one Issue");
  expect(mergeable[6]).toEndWith("● mergeable  ■ needs you");
  expect((await selectIssue())[17]).toBe("   data · No Project · ● mergeable · ■ needs you · stuck · waiting for a review");

  // The agent asks the user in its tab whether to turn on auto-merge, and its harness reports the question.
  fake.report(agent, { kind: "needs_user", reason: "question" });
  expect((await waitFor((lines) => lines[17]?.includes("needs you") === true))[17]).toBe("   data · No Project · ● mergeable · ? needs you · question · waiting for a review");

  // m opens no question, so the w after it shows the texts of the agent.
  setup.mockInput.pressKey("m");
  setup.mockInput.pressKey("w");
  const texts = await waitFor((lines) => lines[3]?.startsWith(" Texts") === true);
  expect(texts.slice(3, 9).map((line) => line.replace(/^\s+\S+\s{2}(?=a thread|PR)/, " <age>  "))).toEqual([
    " Texts of agent 1, newest first",
    "",
    " <age>  a thread on PR 12",
    "        The value is never null here.",
    " <age>  PR 12",
    "        The PR adds the null check of the config.",
  ]);
  setup.mockInput.pressEscape();
  await waitFor((lines) => lines[6]?.includes("#14") === true);

  // Only the merge that GitHub gives moves the Issue on from mergeable.
  db.run("UPDATE pull_request SET state = 'merged', merge_sha = 'm1', push_runs_read = 1 WHERE id = 1");
  setup.mockInput.pressKey("R");
  expect((await waitFor((lines) => lines[1]?.includes("mergeable") === false))[1]).toBe(" 1 Issue  ✓ 1 no QA rungs");
  setup.renderer.destroy();
}, 30_000);

test("a stored yes for every PR of the Repo makes the idle agent of a mergeable PR work, and a clear of the yes in the config menu shows it stuck at once", async () => {
  const { db, setup, waitFor } = await mergeBoard();
  db.run("INSERT INTO merge_repo_yes (repo_id, said_at) VALUES (1, 1700)");
  setup.mockInput.pressKey("R");
  expect((await waitFor((lines) => lines[6]?.includes("working") === true))[6]).toEndWith("● mergeable  ● working");

  setup.mockInput.pressKey(",");
  await waitFor((lines) => lines.some((line) => line.includes("╰")));
  for (let at = 0; at < 40; at++) setup.mockInput.pressKey("j");
  await waitFor((lines) => lines.some((line) => line.includes("› merge answer of data")));
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines.some((line) => line.includes("Config › merge answer of data")));
  setup.mockInput.pressKey("j");
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines.some((line) => line.includes("╰")) && !lines.some((line) => line.includes("merge answer of data")));
  expect(db.query("SELECT repo_id FROM merge_repo_yes").all()).toEqual([]);
  // The board does not see a commit of its own connection, so the clear itself reads the rows again, with no R.
  setup.mockInput.pressEscape();
  expect((await waitFor((lines) => lines[6]?.includes("needs you") === true))[6]).toEndWith("● mergeable  ■ needs you");
  setup.renderer.destroy();
}, 30_000);

const rungs = `[[rungs]]
name = "dev"
live = [{ kind = "branch", branch = "develop" }]
promote = { kind = "none" }

[[rungs]]
name = "prod"
live = [{ kind = "branch", branch = "main" }]
promote = { kind = "command", command = "./scripts/promote.sh" }
`;

test('with promote_prod = "ask", the line of a merge commit that can go to prod waits for the yes, and y says yes', async () => {
  const world = await scene("", rungs);
  await startAgent(world.control, { kind: "issue", reference: "#14" });
  recordRungs(world.db, world.control.config.repos);
  world.db.exec(`
    INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state, merge_sha, push_runs_read) VALUES (1, 'acme/data', 12, 'change', 1, 1500, 'h1', 1500, 'merged', 'm1', 1);
    INSERT INTO deployment (rung_id, commit_sha) VALUES (1, 'm1');
    INSERT INTO qa_run (work_id, rung_id, commit_sha, result, reported_at) VALUES (1, 1, 'm1', 'pass', 0);
  `);
  const setup = await testRender(() => <Board telemetry={noTelemetry} configFile={world.configFile} control={world.control} focus={async () => undefined} close={async () => undefined} />, {
    width: 120,
    height: 20,
    kittyKeyboard: true,
  });
  const frame = () => setup.captureCharFrame().split("\n").map((line) => line.trimEnd());
  const waitFor = async (done: (lines: string[]) => boolean): Promise<string[]> => {
    for (const deadline = Date.now() + 5_000; Date.now() < deadline; await Bun.sleep(10)) {
      await setup.renderOnce();
      if (done(frame())) return frame();
    }
    throw new Error(`The board did not match:\n${frame().join("\n")}`);
  };

  const waiting = await waitFor((lines) => lines[6]?.includes("working") === true);
  expect(waiting[1]).toBe(" 1 Issue  ◆ 1 QA passed");
  // The row shows no reason, and the preview of the selected line shows the whole reason.
  expect(waiting[6]).toEndWith("◆ QA passed  ● working");
  setup.mockInput.pressKey("j");
  setup.mockInput.pressKey("j");
  setup.mockInput.pressKey("j");
  expect((await waitFor((lines) => lines[6]?.startsWith(" ›") === true))[17]).toBe("   data · No Project · ◆ QA passed · ● working · press y to allow the promotion to prod");
  setup.mockInput.pressKey("y");
  const said = await waitFor((lines) => lines[19]?.startsWith(" ── You said yes to the promotion to prod. ──") === true);
  expect(said[6]).toEndWith("◆ QA passed  ● working");
  expect(said[17]).toBe("   data · No Project · ◆ QA passed · ● working · QA passed on dev, waiting for prod");
  expect(world.db.query("SELECT rung_id, commit_sha FROM promote_yes").all()).toEqual([{ rung_id: 2, commit_sha: "m1" }]);

  setup.mockInput.pressKey("y");
  expect((await waitFor((lines) => lines[19]?.includes("The selected line") === true))[19]).toStartWith(" ── The selected line waits for no yes to promote. ──");
  setup.renderer.destroy();
}, 30_000);
