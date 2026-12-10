import { expect, test } from "bun:test";

// Lander runs in a Rex tab, so it has a terminal. script(1) gives the test a terminal, as a Rex tab does. zsh is the default shell of macOS.
const ask = `import { runCommand } from "${import.meta.dir}/../../src/harness/command.ts";
console.log("answer:" + (await runCommand({ command: "echo", folder: process.cwd() }, ["ok"])).trim());`;

test(
  "a command runs in the login shell of the user when Lander has a terminal",
  async () => {
    const run = Bun.spawn(["script", "-q", "/dev/null", "bun", "-e", ask], { env: { ...Bun.env, SHELL: "/bin/zsh" }, stdout: "pipe" });
    expect(await run.stdout.text()).toContain("answer:ok");
  },
  30_000,
);
