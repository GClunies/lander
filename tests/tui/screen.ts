import { Terminal } from "@xterm/headless";

const lander = `${import.meta.dir}/../../dist/lander`;

/** The built binary in a headless terminal, with `home` as its home folder. `wrapper` is a command that runs the binary, for example a sandbox. */
export function openScreen(home: string, cols = 80, rows = 24, wrapper: string[] = [], binary = lander) {
  const screen = new Terminal({ cols, rows, allowProposedApi: true });
  const terminal = new Bun.Terminal({ cols, rows, data: (_, data) => screen.write(data) });
  screen.onData((reply) => terminal.write(reply));
  const board = Bun.spawn([...wrapper, binary], { terminal, env: { ...process.env, HOME: home } });
  const lines = () => Array.from({ length: rows }, (_, y) => screen.buffer.active.getLine(y)?.translateToString(true) ?? "");
  return {
    board,
    lines,
    press: (keys: string) => terminal.write(keys),
    /** Waits until the screen matches, and gives its lines. A test must wait for a full frame, because the board draws a frame in parts. */
    async waitFor(done: (lines: string[]) => boolean): Promise<string[]> {
      const deadline = Date.now() + 10_000;
      while (!done(lines())) {
        if (Date.now() > deadline) throw new Error(`The screen did not match:\n${lines().join("\n")}`);
        await Bun.sleep(25);
      }
      return lines();
    },
    /** True when the board gave the terminal back: the screen is the normal buffer again. */
    left: () => screen.buffer.active.type === "normal",
    async [Symbol.asyncDispose]() {
      board.kill();
      await terminal[Symbol.asyncDispose]();
    },
  };
}
