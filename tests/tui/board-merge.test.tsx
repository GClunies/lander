import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { join } from "node:path";
import { Board } from "../../src/board/board.tsx";
import { startMission } from "../../src/telemetry/mission.ts";
import { scene } from "../telemetry/scene.ts";

test('with merge = "ask", the line of a ready PR waits for the yes, m says yes, and c shows the last texts of the mission', async () => {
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
  const setup = await testRender(() => <Board configFile={join(world.home, "config.toml")} control={world.control} focus={async () => undefined} />, {
    width: 120,
    height: 10,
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

  const waiting = await waitFor((lines) => lines[3]?.includes("idle") === true);
  expect(waiting[0]).toBe("Lander  1 Issue · 1 ready");
  expect(waiting[3]).toContain("#14  Mission for one payload");
  expect(waiting[3]).toContain("ready · waiting for your yes to merge: press m");
  setup.mockInput.pressKey("j");
  setup.mockInput.pressKey("j");
  setup.mockInput.pressKey("m");
  const said = await waitFor((lines) => lines[9]?.includes("yes") === true);
  expect(said[9]).toBe("You said yes to the merge of PR 12.");
  expect(said[3]).toContain("ready · waiting for a review");
  expect(world.db.query("SELECT pull_request_id FROM merge_yes").all()).toEqual([{ pull_request_id: 1 }]);

  setup.mockInput.pressKey("m");
  expect((await waitFor((lines) => lines[9]?.includes("no yes") === true))[9]).toBe("The selected line waits for no yes to merge.");

  setup.mockInput.pressKey("c");
  const texts = await waitFor((lines) => lines[1]?.startsWith("Texts") === true);
  expect(texts.slice(1, 7).map((line) => line.replace(/^\s+\S+\s{2}(?=a thread|PR)/, "  <age>  "))).toEqual([
    "Texts of mission 1, newest first",
    "",
    "  <age>  a thread on PR 12",
    "       The value is never null here.",
    "  <age>  PR 12",
    "       The PR adds the null check of the config.",
  ]);
  setup.mockInput.pressEscape();
  await waitFor((lines) => lines[3]?.includes("#14") === true);
  setup.renderer.destroy();
}, 30_000);
