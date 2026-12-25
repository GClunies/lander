import { expect, test } from "bun:test";
import { join } from "node:path";
import { runCommand } from "../../src/harness/command.ts";
import { scratchFolder } from "../scratch.ts";

/** A script for `bun -e` that prints how the command ended, as JSON. */
const printEnd = (command: string, args: string[]) => `import { runCommand } from "${import.meta.dir}/../../src/harness/command.ts";
console.log("end:" + JSON.stringify(await runCommand({ command: ${JSON.stringify(command)}, folder: process.cwd() }, ${JSON.stringify(args)}, AbortSignal.timeout(20_000))));`;

// Lander runs in a Rex tab, so it has a terminal. script(1) gives the test a terminal, as a Rex tab does. zsh is the default shell of macOS.
test(
  "a command runs in the login shell of the user when Lander has a terminal, with its arguments, and gives its exit code",
  async () => {
    const run = Bun.spawn(["script", "-q", "/dev/null", "bun", "-e", printEnd(`sh -c 'exit "$0"'`, ["3"])], { env: { ...Bun.env, SHELL: "/bin/zsh" }, stdout: "pipe" });
    expect(await run.stdout.text()).toContain('end:{"exit_code":3,"failure":null}');
  },
  30_000,
);

// The command sleeps for a length that has the process ID of the test in it, so that the test finds only its own command, also while another copy of the test runs. The abort comes while the shell reads its startup file, and after the shell runs the command.
const sleep = `sleep 61.${process.pid}`;
const abort = `import { runCommand } from "${import.meta.dir}/../../src/harness/command.ts";
for (const after of [200, 2500]) {
  const start = Date.now();
  const { failure } = await runCommand({ command: "${sleep}", folder: process.cwd() }, [], AbortSignal.timeout(after));
  console.log(failure + (Date.now() - start < 30_000 ? " before the command could end" : " late"));
}`;

test(
  "an abort stops the command and each process of its shell, while the shell starts and after it runs the command, and the end is a timeout",
  async () => {
    // An interactive shell ignores SIGTERM, and the command keeps that after exec. The slow startup file is in a home folder of the test.
    const home = scratchFolder("lander-home-");
    await Bun.write(join(home, ".zshrc"), "sleep 1\n");
    const run = Bun.spawn(["bun", "-e", abort], { env: { ...Bun.env, HOME: home, SHELL: "/bin/zsh" }, stdout: "pipe" });
    expect((await run.stdout.text()).trim().split("\n")).toEqual(["timeout before the command could end", "timeout before the command could end"]);
    // The pattern matches the whole command line, so the script of the bun process, which holds the same text, does not match.
    expect(Bun.spawnSync(["pgrep", "-f", `^${sleep}$`]).stdout.toString()).toBe("");
  },
  60_000,
);

test("a command whose shell cannot start, in a folder that does not exist or with no SHELL variable, ends with the failure launch", async () => {
  const missing = join(scratchFolder("lander-gone-"), "gone");
  expect(await runCommand({ command: "true", folder: missing }, [], AbortSignal.timeout(20_000))).toEqual({ exit_code: null, failure: "launch" });
  const { SHELL: _, ...withoutShell } = Bun.env;
  const run = Bun.spawn(["bun", "-e", printEnd("true", [])], { env: withoutShell, stdout: "pipe" });
  expect(await run.stdout.text()).toContain('end:{"exit_code":null,"failure":"launch"}');
}, 30_000);
