import { Terminal } from "@xterm/headless";

const lander = `${import.meta.dir}/../../dist/lander`;

/** The built binary in a headless terminal, with `home` as its home folder. `wrapper` is a command that runs the binary, for example a sandbox. */
export function openScreen(home: string, cols = 80, rows = 24, wrapper: string[] = [], binary = lander) {
  const screen = new Terminal({ cols, rows, allowProposedApi: true });
  const read = () => Array.from({ length: rows }, (_, y) => screen.buffer.active.getLine(y)?.translateToString(true) ?? "");
  // The board wraps each frame in synchronized output (DEC mode 2026), and a frame reaches the terminal in parts.
  // The lines change only when the terminal is outside that mode, so a test sees full frames only, as a person does.
  let frame = read();
  const terminal = new Bun.Terminal({
    cols,
    rows,
    data: (_, data) =>
      screen.write(data, () => {
        if (!screen.modes.synchronizedOutputMode) frame = read();
      }),
  });
  screen.onData((reply) => terminal.write(reply));
  const board = Bun.spawn([...wrapper, binary], { terminal, env: { ...process.env, HOME: home } });
  const lines = () => frame;
  return {
    board,
    lines,
    press: (keys: string) => terminal.write(keys),
    /** Waits until the last full frame matches, and gives its lines. */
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
