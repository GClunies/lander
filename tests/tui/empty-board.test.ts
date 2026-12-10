import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openScreen } from "./screen.ts";

test(
  "lander draws an empty board and exits on q",
  async () => {
    const home = await mkdtemp(join(tmpdir(), "lander-home-"));
    await using screen = openScreen(home);
    const frame = await screen.waitFor((l) => l[1]?.includes("No Repos yet.") === true && l[23]?.includes("q quit") === true);
    expect(frame.map((line) => line.trimEnd())).toEqual([
      "Lander  0 Issues",
      "  No Repos yet.",
      ...Array.from({ length: 21 }, () => ""),
      "enter open · / filter · d show landed · ? all keys · q quit",
    ]);

    screen.press("q");
    expect(await screen.board.exited).toBe(0);
    await screen.waitFor(screen.left);
  },
  { timeout: 20_000 },
);
