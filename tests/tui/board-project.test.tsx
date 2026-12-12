import { expect, test } from "bun:test";
import { testRender } from "@opentui/solid";
import { Board } from "../../src/board/board.tsx";
import { readMissions } from "../../src/core/mission.ts";
import { billing, noSources, noTelemetry } from "../telemetry/scene.ts";

const width = 100;
const height = 17;

/** The bottom border of the chat box, the last line of the board: the chat status at the left, and the keys or the notice at the right. */
function bottom(text: string): string {
  const left = "╰ ○ idle ";
  const right = ` ${text} ─╯`;
  return ` ${left}${"─".repeat(width - 2 - left.length - right.length)}${right}`;
}

/** The board of the Billing scene, drawn in this process with the fake harness. */
async function board(toml = "") {
  const world = await billing(toml);
  const { configFile } = world;
  const setup = await testRender(() => <Board sources={noSources} telemetry={noTelemetry} configFile={configFile} control={world.control} focus={async () => undefined} close={async () => undefined} />, { width, height, kittyKeyboard: true });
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

test("shift+enter on a Project line asks for a yes with the count of Issues, another key starts nothing, and y starts one mission that shows the stage of each payload", async () => {
  const { db, control, starts, setup, waitFor } = await board();
  await waitFor((lines) => lines[4]?.includes("Billing") === true);
  setup.mockInput.pressKey("j");
  setup.mockInput.pressEnter({ shift: true });
  const question = bottom("Start one mission for 3 Issues of Billing in data?  y yes  other key no");
  expect((await waitFor((lines) => lines[height - 1] === question))[height - 1]).toBe(question);

  setup.mockInput.pressKey("n");
  await waitFor((lines) => lines[height - 1] === bottom("enter open  / filter  d show landed  ? all keys  q quit"));
  expect(starts).toEqual([]);

  setup.mockInput.pressEnter({ shift: true });
  await waitFor((lines) => lines[height - 1] === question);
  setup.mockInput.pressKey("y");
  const started = await waitFor((lines) => lines[height - 1] === bottom("Mission 1 runs for Billing.") && lines[7]?.includes("idle") === true);
  expect(started.slice(0, 10)).toEqual([
    " ◆ Lander                                                              ◌ telemetry starts  read now",
    " 4 Issues  ○ 2 planned  ◐ 2 working",
    "",
    "   data  4 Issues  ────────────────────────────────────────────────────────────────────────────────",
    " ›   Billing     ━━━━━━━━━━  0/3 landed",
    "       #21  Invoice table                                    ◐ working  no PR yet       ○ idle",
    "       #22  Invoice export                                   ◐ working  no PR yet       ○ idle",
    "       #23  Invoice email                                    ○ planned  blocked by #21  ○ idle",
    "     No Project  ━━━━━━━━━━  0/1 landed",
    "       #14  Mission for one payload                          ○ planned",
  ]);
  expect(starts).toHaveLength(1);
  expect(readMissions(db, control.config).map(({ id }) => id)).toEqual([1]);
  setup.renderer.destroy();
});

test('with start_project = "auto", shift+enter on a Project line starts the mission with no question', async () => {
  const { starts, setup, waitFor } = await board('[gates]\nstart_project = "auto"\n');
  await waitFor((lines) => lines[4]?.includes("Billing") === true);
  setup.mockInput.pressKey("j");
  setup.mockInput.pressEnter({ shift: true });
  await waitFor((lines) => lines[height - 1] === bottom("Mission 1 runs for Billing."));
  expect(starts.map(({ prompt }) => prompt.split("\n")[0])).toEqual(["Your payloads are 3 Issues of the Project Billing in the Repo data: https://github.com/orgs/acme/projects/1"]);
  setup.renderer.destroy();
});
