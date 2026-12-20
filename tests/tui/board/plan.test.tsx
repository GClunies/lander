import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { Board } from "../../../src/board/board.tsx";
import { openDatabase, openUserDatabase, userDatabaseFile } from "../../../src/core/database.ts";
import { readAgents } from "../../../src/core/agent.ts";
import { scene, noTelemetry } from "../../telemetry/scene.ts";

const width = 100;

test("p starts a plan agent for the selected Project and Issue, their lines show planning and the status, and a new Issue shows after telemetry writes it", async () => {
  const world = await scene();
  // The board and telemetry share the database file, so the board draws each commit of telemetry.
  const db = openUserDatabase(world.home);
  db.exec(`
    INSERT INTO repo (id, name) VALUES (1, 'data');
    INSERT INTO project (id, tracker, source_id, title, url) VALUES (1, 'github', 'p3', 'Billing', 'https://github.com/users/acme/projects/3');
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES
      (1, 1, 'github', 'acme/data', 'i14', '#14', 'One agent for one Issue', '', 'https://github.com/acme/data/issues/14', 'open'),
      (2, 1, 'github', 'acme/data', 'i15', '#15', 'Invoices', '', 'https://github.com/acme/data/issues/15', 'open');
    INSERT INTO issue_project (issue_id, project_id, position) VALUES (2, 1, 0);
  `);
  const focused: string[] = [];
  const focus = async (block: string) => {
    focused.push(block);
  };
  const control = { ...world.control, db };
  // 16 lines leave 9 lines for the list between the header and the preview above the rule.
  const setup = await testRender(() => <Board telemetry={noTelemetry} configFile={world.configFile} control={control} focus={focus} close={focus} />, { width, height: 16, kittyKeyboard: true });
  const waitFor = async (done: (lines: string[]) => boolean): Promise<string[]> => {
    for (const deadline = Date.now() + 5_000; Date.now() < deadline; await Bun.sleep(10)) {
      await setup.renderOnce();
      const lines = setup.captureCharFrame().split("\n").map((line) => line.trimEnd());
      if (done(lines)) return lines;
    }
    throw new Error(`The board did not match:\n${setup.captureCharFrame()}`);
  };

  await waitFor((lines) => lines[7]?.includes("#14") === true);
  setup.mockInput.pressKey("j");
  setup.mockInput.pressKey("p");
  const project = await waitFor((lines) => lines[4]?.includes("idle") === true);
  expect(project[4]).toBe(" ›   Billing     ━━━━━━━━━━  0/1 done · planning  ○ idle");
  expect(project[15]).toStartWith(" ── Plan agent 1 runs for Billing. ──");

  setup.mockInput.pressKey("j");
  setup.mockInput.pressKey("j");
  setup.mockInput.pressKey("j");
  setup.mockInput.pressKey("p");
  const issue = await waitFor((lines) => lines[7]?.includes("idle") === true);
  expect(issue.slice(0, 8)).toEqual([
    " ◆ Lander                                                              ◌ telemetry starts  read now",
    " 2 Issues  ○ 2 planned",
    "",
    "   data  2 Issues  ────────────────────────────────────────────────────────────────────────────────",
    "     Billing     ━━━━━━━━━━  0/1 done · planning  ○ idle",
    "       #15  Invoices                                               ○ planned",
    "     No Project  ━━━━━━━━━━  0/1 done",
    " ›     #14  One agent for one Issue                                ○ planned  planning  ○ idle",
  ]);
  // The preview of the selected line shows the whole reason of its stage.
  expect(issue[13]).toBe("   data · No Project · ○ planned · ○ idle · planning");
  expect(issue[15]).toStartWith(" ── Plan agent 2 runs for #14. ──");

  setup.mockInput.pressKey("t");
  await waitFor(() => focused.length > 0);
  expect(focused).toEqual([readAgents(db, control.config).find(({ id }) => id === 2)?.block ?? ""]);

  // The plan agent writes a new Issue to the Tracker, telemetry reads it in another process, and the board draws it with no key.
  const telemetry = openDatabase(userDatabaseFile(world.home));
  telemetry.run(
    "INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES (3, 1, 'github', 'acme/data', 'i16', '#16', 'Refunds', '', 'https://github.com/acme/data/issues/16', 'open'); INSERT INTO issue_project (issue_id, project_id, position) VALUES (3, 1, 0)",
  );
  telemetry.close();
  const next = await waitFor((lines) => lines.some((line) => line.includes("#16")));
  expect(next.slice(1, 7)).toEqual([
    " 3 Issues  ○ 3 planned",
    "",
    "   data  3 Issues  ────────────────────────────────────────────────────────────────────────────────",
    "     Billing     ━━━━━━━━━━  0/2 done · planning  ○ idle",
    "       #15  Invoices                                               ○ planned",
    "       #16  Refunds                                                ○ planned",
  ]);
  setup.renderer.destroy();
  db.close();
});
