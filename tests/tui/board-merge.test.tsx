import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { Board } from "../../src/board/board.tsx";
import { recordRungs } from "../../src/core/rungs.ts";
import { scene, startMission, noSources, noTelemetry } from "../telemetry/scene.ts";

test('with merge = "ask", the line of a mergeable PR waits for the yes, m says yes, and w shows the last texts of the mission', async () => {
  const world = await scene("", 'rungs = []\nmerge = "ask"\n');
  const { id } = await startMission(world.control, { kind: "issue", reference: "#14" }, "manual");
  world.db.exec(`
    INSERT INTO pull_request (id, github_repo, number, role, payload_id, opened_at, head_sha, head_committed_at, state) VALUES (1, 'acme/data', 12, 'change', 1, 1500, 'h1', 1500, 'open');
    INSERT INTO check_run (pull_request_id, commit_sha, name, state) VALUES (1, 'h1', 'test', 'passed');
    INSERT INTO thread (id, source_id, pull_request_id, resolved) VALUES (1, 't1', 1, 0);
    INSERT INTO comment (source_id, thread_id, author, author_kind, body, posted_at) VALUES ('c1', 1, 'greptile-apps[bot]', 'bot', 'This value can be null.', 2000);
    INSERT INTO comment (source_id, thread_id, mission_id, author, author_kind, body, posted_at) VALUES ('c2', 1, ${id}, 'GClunies', 'person', 'The value is never null here.', 2100);
    INSERT INTO comment (source_id, pull_request_id, mission_id, author, author_kind, body, posted_at) VALUES ('c3', 1, ${id}, 'GClunies', 'person', 'The PR adds the null check of the config.', 1600);
  `);
  const setup = await testRender(() => <Board sources={noSources} telemetry={noTelemetry} configFile={world.configFile} control={world.control} focus={async () => undefined} close={async () => undefined} />, {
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
  expect(waiting[1]).toBe(" 1 Issue  ● 1 mergeable");
  expect(waiting[5]).toContain("#14  Mission for one payload");
  expect(waiting[5]).toContain("● mergeable  press m to allow the merge");
  setup.mockInput.pressKey("j");
  setup.mockInput.pressKey("j");
  // The preview of the selected line shows its whole reason.
  expect((await waitFor((lines) => lines[5]?.startsWith(" ›") === true))[15]).toBe("   data · No Project · ● mergeable · ○ idle · press m to allow the merge");
  setup.mockInput.pressKey("m");
  // The notice shows in place of the keys, at the right of the bottom border of the chat box.
  const said = await waitFor((lines) => lines[19]?.endsWith(" You said yes to the merge of PR 12. ─╯") === true);
  expect(said[5]).toContain("● mergeable  waiting for a review");
  expect(world.db.query("SELECT pull_request_id FROM merge_yes").all()).toEqual([{ pull_request_id: 1 }]);

  setup.mockInput.pressKey("m");
  expect((await waitFor((lines) => lines[19]?.includes("The selected line") === true))[19]).toEndWith(" The selected line waits for no yes to merge. ─╯");

  setup.mockInput.pressKey("w");
  const texts = await waitFor((lines) => lines[3]?.startsWith(" Texts") === true);
  expect(texts.slice(3, 9).map((line) => line.replace(/^\s+\S+\s{2}(?=a thread|PR)/, " <age>  "))).toEqual([
    " Texts of mission 1, newest first",
    "",
    " <age>  a thread on PR 12",
    "        The value is never null here.",
    " <age>  PR 12",
    "        The PR adds the null check of the config.",
  ]);
  setup.mockInput.pressEscape();
  await waitFor((lines) => lines[5]?.includes("#14") === true);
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
  await startMission(world.control, { kind: "issue", reference: "#14" }, "manual");
  recordRungs(world.db, world.control.config.repos);
  world.db.exec(`
    INSERT INTO pull_request (id, github_repo, number, role, payload_id, opened_at, head_sha, head_committed_at, state, merge_sha) VALUES (1, 'acme/data', 12, 'change', 1, 1500, 'h1', 1500, 'merged', 'm1');
    INSERT INTO deployment (rung_id, commit_sha) VALUES (1, 'm1');
    INSERT INTO qa_run (payload_id, rung_id, commit_sha, result, reported_at) VALUES (1, 1, 'm1', 'pass', 0);
  `);
  const setup = await testRender(() => <Board sources={noSources} telemetry={noTelemetry} configFile={world.configFile} control={world.control} focus={async () => undefined} close={async () => undefined} />, {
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
  expect((await waitFor((lines) => lines[5]?.startsWith(" ›") === true))[15]).toBe("   data · No Project · ◆ QA passed · ○ idle · press y to allow the promotion to prod");
  setup.mockInput.pressKey("y");
  const said = await waitFor((lines) => lines[19]?.endsWith(" You said yes to the promotion to prod. ─╯") === true);
  expect(said[5]).toContain("◆ QA passed  QA passed on dev, waiting for …");
  expect(said[15]).toBe("   data · No Project · ◆ QA passed · ○ idle · QA passed on dev, waiting for prod");
  expect(world.db.query("SELECT rung_id, commit_sha FROM promote_yes").all()).toEqual([{ rung_id: 2, commit_sha: "m1" }]);

  setup.mockInput.pressKey("y");
  expect((await waitFor((lines) => lines[19]?.includes("The selected line") === true))[19]).toEndWith(" The selected line waits for no yes to promote. ─╯");
  setup.renderer.destroy();
}, 30_000);
