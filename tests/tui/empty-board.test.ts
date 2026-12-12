import { expect, test } from "bun:test";
import { openScreen } from "./screen.ts";
import { scratchFolder } from "../scratch.ts";

test(
  "lander draws an empty board and exits on q",
  async () => {
    const home = scratchFolder("lander-home-");
    await using screen = await openScreen(home);
    const frame = await screen.waitFor((l) => l[3]?.includes("No Repos yet.") === true && l[23]?.includes("q quit") === true);
    expect(frame.map((line) => line.trimEnd())).toEqual([
      " ◆ Lander                                            ● telemetry live  read now",
      " 0 Issues",
      "",
      "   No Repos yet.",
      ...Array.from({ length: 15 }, () => ""),
      // No line is selected, so no preview shows. With no config.toml, the first lines of the chat box name the setup, wrapped to its width,
      // and the key hints are in its bottom border.
      ` ╭ Chat ${"─".repeat(48)} flywheel · ask only ─╮`,
      ` │ ${"No config.toml yet. Type /lander-setup in the chat box to configure".padEnd(74)} │`,
      ` │ ${"Lander.".padEnd(74)} │`,
      ` │ ${"› Ask about the planned work…".padEnd(74)} │`,
      ` ╰ ○ idle ${"─".repeat(10)} enter open  / filter  d show landed  ? all keys  q quit ─╯`,
    ]);

    screen.press("q");
    expect(await screen.board.exited).toBe(0);
    await screen.waitFor(screen.left);
  },
  { timeout: 20_000 },
);
