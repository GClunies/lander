import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { Board } from "../../../src/board/board.tsx";
import { readAgents } from "../../../src/core/agent.ts";
import { billing, noTelemetry } from "../../telemetry/scene.ts";

const width = 100;
const height = 17;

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

test("shift+enter on a Project line asks for a yes with the count of Issues, another key starts nothing, and y starts one agent that shows the stage of each Issue", async () => {
  const { db, control, starts, setup, waitFor } = await board();
  await waitFor((lines) => lines[4]?.includes("Billing") === true);
  setup.mockInput.pressKey("j");
  setup.mockInput.pressEnter({ shift: true });
  const question = keys("Start one agent for 3 Issues of Billing in data?  y yes  other key no");
  expect((await waitFor((lines) => lines[height - 1] === question))[height - 1]).toBe(question);

  setup.mockInput.pressKey("n");
  await waitFor((lines) => lines[height - 1] === keys("enter open  / filter  d show done  ? all keys  q quit"));
  expect(starts).toEqual([]);

  setup.mockInput.pressEnter({ shift: true });
  await waitFor((lines) => lines[height - 1] === question);
  setup.mockInput.pressKey("y");
  const started = await waitFor((lines) => lines[height - 1] === notice("Agent 1 runs for Billing.") && lines[7]?.includes("idle") === true);
  expect(started.slice(0, 10)).toEqual([
    " ◆ Lander                                                              ◌ telemetry starts  read now",
    " 4 Issues  ○ 2 planned  ◐ 2 working",
    "",
    "   data  4 Issues  ────────────────────────────────────────────────────────────────────────────────",
    " ›   Billing     ━━━━━━━━━━  0/3 done",
    "       #21  Invoice table                                    ◐ working  no PR yet       ○ idle",
    "       #22  Invoice export                                   ◐ working  no PR yet       ○ idle",
    "       #23  Invoice email                                    ○ planned  blocked by #21  ○ idle",
    "     No Project  ━━━━━━━━━━  0/1 done",
    "       #14  One agent for one Issue                          ○ planned",
  ]);
  expect(starts).toHaveLength(1);
  expect(readAgents(db, control.config).map(({ id }) => id)).toEqual([1]);
  setup.renderer.destroy();
});

test("shift+enter on the line of a blocked Issue asks for a yes that names its open blocker, another key starts nothing, and y starts its agent", async () => {
  const { db, control, starts, setup, waitFor } = await board();
  const blockedLine = "       #23  Invoice email                                            ○ planned  blocked by #21";
  await waitFor((lines) => lines[7] === blockedLine);
  // The line of #23 is under the line of the Repo, the line of Billing, #21, and #22.
  for (const key of "jjjj") setup.mockInput.pressKey(key);
  setup.mockInput.pressEnter({ shift: true });
  const question = keys("#23 is blocked by #21. Start an agent for #23 anyway?  y yes  other key no");
  expect((await waitFor((lines) => lines[height - 1] === question))[height - 1]).toBe(question);

  setup.mockInput.pressKey("n");
  const refused = await waitFor((lines) => lines[height - 1] !== question);
  expect(refused[7]).toBe(` › ${blockedLine.slice(3)}`);
  expect({ starts, agents: readAgents(db, control.config) }).toEqual({ starts: [], agents: [] });

  setup.mockInput.pressEnter({ shift: true });
  await waitFor((lines) => lines[height - 1] === question);
  setup.mockInput.pressKey("y");
  const started = await waitFor((lines) => lines[height - 1] === notice("Agent 1 runs for #23.") && lines[7]?.includes("idle") === true);
  expect(started[7]).toBe(" ›     #23  Invoice email                                    ○ planned  blocked by #21  ○ idle");
  expect(starts).toHaveLength(1);
  setup.renderer.destroy();
});

test('with start_project = "auto", shift+enter on a Project line starts the agent with no question', async () => {
  const { starts, setup, waitFor } = await board('[gates]\nstart_project = "auto"\n');
  await waitFor((lines) => lines[4]?.includes("Billing") === true);
  setup.mockInput.pressKey("j");
  setup.mockInput.pressEnter({ shift: true });
  await waitFor((lines) => lines[height - 1] === notice("Agent 1 runs for Billing."));
  expect(starts.map(({ prompt }) => prompt.split("\n")[0])).toEqual(["Your work is the 3 Issues of the Project Billing in the Repo data: https://github.com/orgs/acme/projects/1"]);
  setup.renderer.destroy();
});
