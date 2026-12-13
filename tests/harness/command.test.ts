import { expect, test } from "bun:test";
import { join } from "node:path";
import { scratchFolder } from "../scratch.ts";

// Lander runs in a Rex tab, so it has a terminal. script(1) gives the test a terminal, as a Rex tab does. zsh is the default shell of macOS.
const echo = `import { runCommand } from "${import.meta.dir}/../../src/harness/command.ts";
console.log("output:" + (await runCommand({ command: "echo", folder: process.cwd() }, ["ok"])).trim());`;

test(
  "a command runs in the login shell of the user when Lander has a terminal",
  async () => {
    const run = Bun.spawn(["script", "-q", "/dev/null", "bun", "-e", echo], { env: { ...Bun.env, SHELL: "/bin/zsh" }, stdout: "pipe" });
    expect(await run.stdout.text()).toContain("output:ok");
  },
  30_000,
);

// The command sleeps for a length that has the process ID of the test in it, so that the test finds only its own command, also while another copy of the test runs. The abort comes while the shell reads its startup file, and after the shell runs the command.
const sleep = `sleep 61.${process.pid}`;
const abort = `import { runCommand } from "${import.meta.dir}/../../src/harness/command.ts";
for (const after of [200, 2500]) {
  const start = Date.now();
  const end = await runCommand({ command: "${sleep}", folder: process.cwd() }, [], AbortSignal.timeout(after)).then(() => "answered", () => "stopped");
  console.log(end + (Date.now() - start < 30_000 ? " before the command could end" : " late"));
}`;

test(
  "an abort stops the command and each process of its shell, while the shell starts and after it runs the command",
  async () => {
    // An interactive shell ignores SIGTERM, and the command keeps that after exec. The slow startup file is in a home folder of the test.
    const home = scratchFolder("lander-home-");
    await Bun.write(join(home, ".zshrc"), "sleep 1\n");
    const run = Bun.spawn(["bun", "-e", abort], { env: { ...Bun.env, HOME: home, SHELL: "/bin/zsh" }, stdout: "pipe" });
    expect((await run.stdout.text()).trim().split("\n")).toEqual(["stopped before the command could end", "stopped before the command could end"]);
    // The pattern matches the whole command line, so the script of the bun process, which holds the same text, does not match.
    expect(Bun.spawnSync(["pgrep", "-f", `^${sleep}$`]).stdout.toString()).toBe("");
  },
  60_000,
);
