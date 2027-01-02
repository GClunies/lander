import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { Board } from "../../../src/board/board.tsx";
import { readAgents } from "../../../src/core/agent.ts";
import { billing, noTelemetry } from "../../telemetry/scene.ts";
import { ownerLine } from "./list/seed.ts";
import { row } from "./scene.tsx";

const width = 100;
const height = 18;

/** The rule on the last line of the board, with the key hints at the right, and with a notice at the left. */
const keys = (hints: string) => ` ${"─".repeat(width - 6 - hints.length)} ${hints} ──`;
const notice = (text: string) => ` ── ${text} ${"─".repeat(width - 6 - text.length)}`;

/** The board of the Billing scene, drawn in this process with the fake harness. */
async function board(toml = "") {
  const world = await billing(toml);
  const { configFile } = world;
  const setup = await testRender(() => <Board telemetry={noTelemetry} configFile={configFile} control={world.control} focus={async () => undefined} close={async () => undefined} />, { width, height, kittyKeyboard: true });
  const frame = () => setup.captureCharFrame().split("\n").map((line) => line.trimEnd());
  const waitFor = async (done: (lines: string[]) => boolean): Promise<string[]> => {
    for (const deadline = Date.now() + 5_000; Date.now() < deadline; await Bun.sleep(10)) {
      await setup.renderOnce();
      if (done(frame())) return frame();
    }
    throw new Error(`The board did not match:\n${frame().join("\n")}`);
  };
  return { ...world, setup, waitFor };
}

test("shift+enter on a Project line asks for a yes with the count of Issues, another key starts nothing, and y starts one agent whose state each Issue shows", async () => {
  const { db, control, starts, setup, waitFor } = await board();
  await waitFor((lines) => lines[5]?.includes("Billing") === true);
  setup.mockInput.pressKey("j");
  setup.mockInput.pressKey("j");
  setup.mockInput.pressEnter({ shift: true });
  const question = keys("Start one agent for 3 Issues of Billing in data?  y yes  other key no");
  expect((await waitFor((lines) => lines[height - 1] === question))[height - 1]).toBe(question);

  setup.mockInput.pressKey("n");
  await waitFor((lines) => lines[height - 1] === keys("enter open  / filter  d show closed  c columns  ? all keys  q quit"));
  expect(starts).toEqual([]);

  setup.mockInput.pressEnter({ shift: true });
  await waitFor((lines) => lines[height - 1] === question);
  setup.mockInput.pressKey("y");
  const started = await waitFor((lines) => lines[height - 1] === notice("Agent 1 runs for Billing.") && lines[8]?.includes("● working") === true);
  expect(started.slice(0, 11)).toEqual([
    " ◆ Lander                                                              ◌ telemetry starts  read now",
    " 4 Issues",
    "",
    ownerLine("1 Repo · 4 Issues", { width }),
    "   data  4 Issues                                                             Blockers  Agent",
    " ›   Billing     ━━━━━━━━━━  0/3 closed",
    "       #21  Invoice table                                                               ■ needs you",
    "       #22  Invoice export                                                              ■ needs you",
    "       #23  Invoice email                                                     #21       ● working",
    "     No Project  ━━━━━━━━━━  0/1 closed",
    "       #14  One agent for one Issue",
  ]);
  expect(starts).toHaveLength(1);
  expect(readAgents(db, control.config).map(({ id }) => id)).toEqual([1]);
  setup.renderer.destroy();
});

test("shift+enter in the detail pane of a Project asks the same yes over the pane, another key starts nothing, and y starts its agent while the pane still shows", async () => {
  const { starts, setup, waitFor } = await board();
  await waitFor((lines) => lines[5]?.includes("Billing") === true);
  setup.mockInput.pressKey("j");
  setup.mockInput.pressKey("j");
  setup.mockInput.pressEnter();
  const title = " Billing  0/3 done";
  await waitFor((lines) => lines[3] === title);
  setup.mockInput.pressEnter({ shift: true });
  const question = keys("Start one agent for 3 Issues of Billing in data?  y yes  other key no");
  expect((await waitFor((lines) => lines[height - 1] === question))[3]).toBe(title);

  setup.mockInput.pressKey("n");
  expect((await waitFor((lines) => lines[height - 1] === keys("j k wheel scroll  esc close  ? all keys  q quit")))[3]).toBe(title);
  expect(starts).toEqual([]);

  setup.mockInput.pressEnter({ shift: true });
  await waitFor((lines) => lines[height - 1] === question);
  setup.mockInput.pressKey("y");
  expect((await waitFor((lines) => lines[height - 1] === notice("Agent 1 runs for Billing.")))[3]).toBe(title);
  expect(starts).toHaveLength(1);
  setup.renderer.destroy();
});

test("shift+enter on the line of a blocked Issue asks for a yes that names its open blocker, another key starts nothing, and y starts its agent", async () => {
  const { db, control, starts, setup, waitFor } = await board();
  const blockedLine = "       #23  Invoice email                                                                  #21";
  await waitFor((lines) => lines[8] === blockedLine);
  // The line of #23 is under the line of the owner, the line of the Repo, the line of Billing, #21, and #22.
  for (const key of "jjjjj") setup.mockInput.pressKey(key);
  setup.mockInput.pressEnter({ shift: true });
  const question = keys("#23 is blocked by #21. Start an agent for #23 anyway?  y yes  other key no");
  expect((await waitFor((lines) => lines[height - 1] === question))[height - 1]).toBe(question);

  setup.mockInput.pressKey("n");
  const refused = await waitFor((lines) => lines[height - 1] !== question);
  expect(refused[8]).toBe(` › ${blockedLine.slice(3)}`);
  expect({ starts, agents: readAgents(db, control.config) }).toEqual({ starts: [], agents: [] });

  setup.mockInput.pressEnter({ shift: true });
  await waitFor((lines) => lines[height - 1] === question);
  setup.mockInput.pressKey("y");
  const started = await waitFor((lines) => lines[height - 1] === notice("Agent 1 runs for #23.") && lines[8]?.includes("● working") === true);
  // The stage of #23 waits for its blocker, not for its agent, so the idle agent works.
  expect(started[8]).toBe(" ›     #23  Invoice email                                                       #21       ● working");
  expect(starts).toHaveLength(1);
  setup.renderer.destroy();
});

test("shift+enter in the detail pane of a blocked Issue asks the yes that names its open blocker over the pane, and y starts its agent while the pane still shows", async () => {
  const { starts, setup, waitFor } = await board();
  await waitFor((lines) => lines[8]?.includes("#23") === true);
  for (const key of "jjjjj") setup.mockInput.pressKey(key);
  setup.mockInput.pressEnter();
  const title = "› Invoice email";
  await waitFor((lines) => lines[5] === title);
  setup.mockInput.pressEnter({ shift: true });
  const question = keys("#23 is blocked by #21. Start an agent for #23 anyway?  y yes  other key no");
  expect((await waitFor((lines) => lines[height - 1] === question))[5]).toBe(title);

  setup.mockInput.pressKey("y");
  expect((await waitFor((lines) => lines[height - 1] === notice("Agent 1 runs for #23.")))[5]).toBe(title);
  expect(starts).toHaveLength(1);
  setup.renderer.destroy();
});

test("shift+enter in the detail pane starts nothing for the line that takes the selection when the line of the pane leaves the list", async () => {
  const { db, starts, setup, waitFor } = await board();
  await waitFor((lines) => lines[7]?.includes("#22") === true);
  for (const key of "jjjj") setup.mockInput.pressKey(key);
  setup.mockInput.pressEnter();
  await waitFor((lines) => lines[5] === "› Invoice export");
  // A closed Issue with no agent leaves the list, so the selection goes to the line at its place: the blocked #23. The pane keeps the fields of #22.
  db.run("UPDATE issue SET state = 'closed', phase = 'completed' WHERE id = 22");
  setup.mockInput.pressKey("R");
  await waitFor((lines) => lines.includes(row("  Status     none", "  Phase      ✓ Completed")));
  setup.mockInput.pressEnter({ shift: true });
  for (const deadline = Date.now() + 300; Date.now() < deadline; await Bun.sleep(10)) await setup.renderOnce();
  expect(setup.captureCharFrame().split("\n")[height - 1]?.trimEnd()).toBe(keys("tab field  enter edit  j k wheel scroll  esc close  ? all keys  q quit"));
  expect(starts).toEqual([]);
  setup.renderer.destroy();
});

test('with start_project = "auto", shift+enter on a Project line starts the agent with no question', async () => {
  const { starts, setup, waitFor } = await board('[gates]\nstart_project = "auto"\n');
  await waitFor((lines) => lines[5]?.includes("Billing") === true);
  setup.mockInput.pressKey("j");
  setup.mockInput.pressKey("j");
  setup.mockInput.pressEnter({ shift: true });
  await waitFor((lines) => lines[height - 1] === notice("Agent 1 runs for Billing."));
  expect(starts.map(({ prompt }) => prompt.split("\n")[0])).toEqual(["Your work is the 3 Issues of the Project Billing in the Repo data: https://github.com/orgs/acme/projects/1"]);
  setup.renderer.destroy();
});

test('with start_project = "auto", shift+enter in the detail pane of a Project starts the agent with no question, and the pane still shows', async () => {
  const { starts, setup, waitFor } = await board('[gates]\nstart_project = "auto"\n');
  await waitFor((lines) => lines[5]?.includes("Billing") === true);
  setup.mockInput.pressKey("j");
  setup.mockInput.pressKey("j");
  setup.mockInput.pressEnter();
  const title = " Billing  0/3 done";
  await waitFor((lines) => lines[3] === title);
  setup.mockInput.pressEnter({ shift: true });
  expect((await waitFor((lines) => lines[height - 1] === notice("Agent 1 runs for Billing.")))[3]).toBe(title);
  expect(starts).toHaveLength(1);
  setup.renderer.destroy();
});
