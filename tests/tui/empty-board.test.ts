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
      ` ${"─".repeat(8)} enter open  / filter  d show closed  c columns  ? all keys  q quit ──`,
    ]);

    screen.press("q");
    expect(await screen.board.exited).toBe(0);
    await screen.waitFor(screen.left);
  },
  { timeout: 20_000 },
);

test(
  "the board draws its full frame again on focus and on the 15 s tick after its screen is cleared",
  async () => {
    const home = scratchFolder("lander-home-");
    await using screen = await openScreen(home);
    const full = await screen.waitFor((l) => l[3]?.includes("No Repos yet.") === true && l[23]?.includes("q quit") === true);
    // The first line holds the time since the last read, which the tick moves on, so it only has to show the board again.
    const whole = (lines: string[]) => lines[0]?.includes("◆ Lander") === true && lines.slice(1).join("\n") === full.slice(1).join("\n");
    const blank = () => screen.lines().every((line) => line.trim() === "");

    await screen.clear();
    expect(blank()).toBe(true);
    screen.press("\x1b[O");
    screen.press("\x1b[I");
    // Well before the first tick, so only the focus can draw the board again.
    await screen.waitFor(whole, 2_000);

    await screen.clear();
    expect(blank()).toBe(true);
    await screen.waitFor(whole, 20_000);
  },
  { timeout: 40_000 },
);
