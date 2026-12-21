import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { Board } from "../../../src/board/board.tsx";
import { recordRungs } from "../../../src/core/rungs.ts";
import { scene, startAgent, noTelemetry } from "../../telemetry/scene.ts";

/** The board of an agent for #14 with its mergeable PR 12 of acme/data, with `toml` in config.toml and `landerToml` as the .lander.toml of the Repo. */
async function mergeBoard(toml = "", landerToml = "rungs = []\n") {
  const world = await scene(toml, landerToml);
  const { id } = await startAgent(world.control, { kind: "issue", reference: "#14" }, "manual");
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
    await waitFor((lines) => lines[5]?.includes("idle") === true);
    setup.mockInput.pressKey("j");
    setup.mockInput.pressKey("j");
    return waitFor((lines) => lines[5]?.startsWith(" ›") === true);
  };
  /** Waits for the notice at the left of the rule on the last line. */
  const notice = (text: string) => waitFor((lines) => lines[19]?.startsWith(` ── ${text} ──`) === true);
  const answers = () => world.db.query("SELECT pull_request_id, answer FROM merge_answer").all();
  return { ...world, setup, waitFor, selectIssue, notice, answers };
}

const question = (keys: string) => ` Auto-merge PR 12 of acme/data?  ${keys}  other key later ──`;

test("with no [gates] table, the line of a mergeable PR asks, m asks whether it auto-merges, another key keeps the line asking, n leaves the merge to the user until GitHub merges the PR, and w shows the last texts of the agent", async () => {
  const { db, setup, waitFor, selectIssue, notice, answers } = await mergeBoard();
  const asking = await waitFor((lines) => lines[5]?.includes("idle") === true);
  // The stage word asks too, because a narrow board leaves out the reason.
  expect(asking[1]).toBe(" 1 Issue  ● 1 merge?");
  expect(asking[5]).toContain("#14  One agent for one Issue");
  expect(asking[5]).toContain("● merge?  press m: auto-merge?");
  // The preview of the selected line shows its whole reason.
  expect((await selectIssue())[17]).toBe("   data · No Project · ● merge? · ○ idle · press m: auto-merge?");

  setup.mockInput.pressKey("m");
  const all = question("y yes  n no");
  expect((await waitFor((lines) => lines[19]?.endsWith(all) === true))[19]).toEndWith(all);
  setup.mockInput.pressKey("x");
  expect((await waitFor((lines) => lines[19]?.endsWith(all) === false))[5]).toContain("● merge?  press m: auto-merge?");
  expect(answers()).toEqual([]);
  // A key with ctrl or meta is another key, so ctrl+y answers nothing.
  setup.mockInput.pressKey("m");
  await waitFor((lines) => lines[19]?.endsWith(all) === true);
  setup.mockInput.pressKey("y", { ctrl: true });
  await waitFor((lines) => lines[19]?.endsWith(all) === false);
  expect(answers()).toEqual([]);

  setup.mockInput.pressKey("m");
  await waitFor((lines) => lines[19]?.endsWith(all) === true);
  setup.mockInput.pressKey("n");
  expect((await notice("You merge PR 12 on GitHub."))[5]).toContain("● mergeable  you merge PR 12 on GitHub");
  expect(answers()).toEqual([{ pull_request_id: 1, answer: "no" }]);
  setup.mockInput.pressKey("m");
  await notice("The selected line waits for no answer to merge.");
  expect(answers()).toEqual([{ pull_request_id: 1, answer: "no" }]);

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
  await waitFor((lines) => lines[5]?.includes("#14") === true);

  // Only the merge that GitHub gives moves the Issue on from mergeable.
  db.run("UPDATE pull_request SET state = 'merged', merge_sha = 'm1' WHERE id = 1");
  setup.mockInput.pressKey("R");
  expect((await waitFor((lines) => lines[1]?.includes("mergeable") === false))[1]).toBe(" 1 Issue  ✓ 1 no QA rungs");
  setup.renderer.destroy();
}, 30_000);

test("m in the detail pane asks over the pane, and an answer to a PR that has an answer already writes nothing", async () => {
  const { db, setup, waitFor, selectIssue, answers } = await mergeBoard();
  await selectIssue();
  setup.mockInput.pressEnter();
  const detail = (lines: string[]) => lines.some((line) => line.includes("press m: auto-merge?")) && lines[17]?.includes("data · No Project") !== true;
  await waitFor(detail);
  setup.mockInput.pressKey("m");
  const all = question("y yes  n no");
  await waitFor((lines) => lines[19]?.endsWith(all) === true && detail(lines));
  // Another board answers first.
  db.run("INSERT INTO merge_answer (pull_request_id, answer, said_at) VALUES (1, 'no', 3000)");
  setup.mockInput.pressKey("y");
  await waitFor((lines) => lines[19]?.startsWith(" ── PR 12 waits for no answer now. ──") === true && lines.some((line) => line.includes("you merge PR 12 on GitHub")));
  expect(answers()).toEqual([{ pull_request_id: 1, answer: "no" }]);
  setup.mockInput.pressEscape();
  expect((await waitFor((lines) => lines[5]?.includes("#14") === true))[5]).toContain("● mergeable  you merge PR 12 on GitHub");
  setup.renderer.destroy();
}, 30_000);

test('with merge = "ask" in .lander.toml over an auto of config.toml, the Repo gets the same question, and y says yes', async () => {
  const { setup, waitFor, selectIssue, notice, answers } = await mergeBoard('[gates]\nmerge = "auto"\n', 'rungs = []\nmerge = "ask"\n');
  await selectIssue();
  setup.mockInput.pressKey("m");
  const all = question("y yes  n no");
  expect((await waitFor((lines) => lines[19]?.endsWith(all) === true))[19]).toEndWith(all);
  setup.mockInput.pressKey("y");
  expect((await notice("You said yes to the merge of PR 12."))[5]).toContain("● mergeable  waiting for a review");
  expect(answers()).toEqual([{ pull_request_id: 1, answer: "yes" }]);
  setup.renderer.destroy();
}, 30_000);

test('with merge = "auto" for the GitHub repository in config.toml, the line of a mergeable PR asks nothing', async () => {
  const { setup, selectIssue, notice, answers } = await mergeBoard('[gates."Acme/Data"]\nmerge = "auto"\n');
  expect((await selectIssue())[5]).toContain("● mergeable  waiting for a review");
  setup.mockInput.pressKey("m");
  await notice("The selected line waits for no answer to merge.");
  expect(answers()).toEqual([]);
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
  await startAgent(world.control, { kind: "issue", reference: "#14" }, "manual");
  recordRungs(world.db, world.control.config.repos);
  world.db.exec(`
    INSERT INTO pull_request (id, github_repo, number, role, work_id, opened_at, head_sha, head_committed_at, state, merge_sha) VALUES (1, 'acme/data', 12, 'change', 1, 1500, 'h1', 1500, 'merged', 'm1');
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

  const waiting = await waitFor((lines) => lines[5]?.includes("idle") === true);
  expect(waiting[1]).toBe(" 1 Issue  ◆ 1 QA passed");
  // The reason column keeps the title the widest column, so it cuts the reason, and the preview of the selected line shows the whole reason.
  expect(waiting[5]).toContain("◆ QA passed  press y to allow the promotion…");
  setup.mockInput.pressKey("j");
  setup.mockInput.pressKey("j");
  expect((await waitFor((lines) => lines[5]?.startsWith(" ›") === true))[17]).toBe("   data · No Project · ◆ QA passed · ○ idle · press y to allow the promotion to prod");
  setup.mockInput.pressKey("y");
  const said = await waitFor((lines) => lines[19]?.startsWith(" ── You said yes to the promotion to prod. ──") === true);
  expect(said[5]).toContain("◆ QA passed  QA passed on dev, waiting for …");
  expect(said[17]).toBe("   data · No Project · ◆ QA passed · ○ idle · QA passed on dev, waiting for prod");
  expect(world.db.query("SELECT rung_id, commit_sha FROM promote_yes").all()).toEqual([{ rung_id: 2, commit_sha: "m1" }]);

  setup.mockInput.pressKey("y");
  expect((await waitFor((lines) => lines[19]?.includes("The selected line") === true))[19]).toStartWith(" ── The selected line waits for no yes to promote. ──");
  setup.renderer.destroy();
}, 30_000);
