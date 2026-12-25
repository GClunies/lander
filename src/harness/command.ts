import type { Subprocess } from "bun";
import type { CommandEnd } from "../core/rows.ts";

/** Quotes one argument for the shell of the user. Single quotes keep each character in sh, bash, zsh, and fish. */
export function quote(argument: string): string {
  return `'${argument.replaceAll("'", "'\\''")}'`;
}

/** The line that the shell of the user runs: the command as the user wrote it, then each argument that the contract needs. `exec` makes the harness the program of the shell, so the program ends when the harness ends. */
export function commandLine(command: string, args: readonly string[]): string {
  return ["exec", command, ...args.map(quote)].join(" ");
}

const launchFailed: CommandEnd = { exit_code: null, failure: "launch" };
const timedOut: CommandEnd = { exit_code: null, failure: "timeout" };

/** The interactive login shell of the user in the folder, with the line as its input, or undefined when it cannot start, for example in a folder that does not exist. */
function spawnShell(shell: string, folder: string, line: string): Subprocess | undefined {
  try {
    // The shell starts in a session of its own, with no terminal. An interactive shell that has the terminal of Lander reads its input from the terminal, and not the line.
    return Bun.spawn([shell, "-l", "-i"], { cwd: folder, detached: true, stdin: new Blob([`${line}\n`]), stdout: "ignore", stderr: "ignore" });
  } catch {
    return undefined;
  }
}

/**
 * Runs the command in the interactive login shell of the user in the folder: a command of the `.lander.toml` of a Repo. The shell reads
 * the line as its input, so its prompt hooks, for example the hook of direnv, run first. It gives the exit code of the command, the failure
 * `timeout` when the abort of the signal stopped the command before it ended, or the failure `launch` when the shell could not start: the
 * SHELL variable is not set, or the spawn failed. A signal that aborted before the call starts no command and gives `timeout`. The output
 * of the command goes nowhere, because Lander needs only its exit code.
 */
export async function runCommand({ command, folder }: { readonly command: string; readonly folder: string }, args: readonly string[], signal: AbortSignal): Promise<CommandEnd> {
  if (signal.aborted) return timedOut;
  const shell = Bun.env.SHELL;
  const run = shell === undefined ? undefined : spawnShell(shell, folder, commandLine(command, args));
  if (run === undefined) return launchFailed;
  let stopped = false;
  // An interactive shell ignores SIGTERM, and the command keeps that after exec, so an abort kills each process of the session of the shell.
  // After the shell exits, its process ID can belong to another program, so a late abort kills nothing.
  const stop = () => {
    if (run.exitCode !== null) return;
    stopped = true;
    process.kill(-run.pid, "SIGKILL");
  };
  signal.addEventListener("abort", stop, { once: true });
  const code = await run.exited.finally(() => signal.removeEventListener("abort", stop));
  return stopped ? timedOut : { exit_code: code, failure: null };
}
