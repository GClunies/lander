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
      "   New here? Ask your agent to set up Lander.",
      ...Array.from({ length: 18 }, () => ""),
      // No line is selected, so no preview shows. The key hints are set into the rule on the last line.
      ` ${"─".repeat(19)} enter open  / filter  d show landed  ? all keys  q quit ──`,
    ]);

    screen.press("q");
    expect(await screen.board.exited).toBe(0);
    await screen.waitFor(screen.left);
  },
  { timeout: 20_000 },
);
