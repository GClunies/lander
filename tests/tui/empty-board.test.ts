import { expect, test } from "bun:test";
import { Terminal } from "@xterm/headless";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const lander = `${import.meta.dir}/../../dist/lander`;
const cols = 80;
const rows = 24;

function lines(screen: Terminal): string[] {
  const buffer = screen.buffer.active;
  return Array.from({ length: rows }, (_, y) => buffer.getLine(y)?.translateToString(true) ?? "");
}

async function waitForScreen(screen: Terminal, done: (lines: string[]) => boolean): Promise<string[]> {
  const deadline = Date.now() + 10_000;
  while (!done(lines(screen))) {
    if (Date.now() > deadline) throw new Error(`The screen did not match:\n${lines(screen).join("\n")}`);
    await Bun.sleep(25);
  }
  return lines(screen);
}

test(
  "lander draws an empty board and exits on q",
  async () => {
    const screen = new Terminal({ cols, rows, allowProposedApi: true });
    await using terminal = new Bun.Terminal({ cols, rows, data: (_, data) => screen.write(data) });
    screen.onData((reply) => terminal.write(reply));
    const home = await mkdtemp(join(tmpdir(), "lander-home-"));
    const board = Bun.spawn([lander], { terminal, env: { ...process.env, HOME: home } });

    try {
      const frame = await waitForScreen(screen, (l) => l.some((line) => line.includes("No Repos yet.")) && l[rows - 1]?.trimEnd() === "q quit");
      expect(frame[0]).toStartWith("┌─Lander─");
      expect(frame[2]).toStartWith("│ No Repos yet.");
      expect(frame[rows - 2]).toStartWith("└─");
      expect(frame[rows - 1]?.trimEnd()).toBe("q quit");

      terminal.write("q");
      expect(await board.exited).toBe(0);
      await waitForScreen(screen, () => screen.buffer.active.type === "normal");
    } finally {
      board.kill();
    }
  },
  { timeout: 20_000 },
);
