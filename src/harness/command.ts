import type { Command } from "../core/config/user-file.ts";
import type { Launch } from "./contract.ts";

/** Quotes one argument for the shell of the user. Single quotes keep each character in sh, bash, zsh, and fish. */
export function quote(argument: string): string {
  return `'${argument.replaceAll("'", "'\\''")}'`;
}

/** The line that the shell of the user runs: the command as the user wrote it, then each argument that the contract needs. `exec` makes the harness the program of the shell, so the program ends when the harness ends. */
export function commandLine(command: Command, args: readonly string[]): string {
  return ["exec", command, ...args.map(quote)].join(" ");
}

/**
 * Runs the command in the interactive login shell of the user in the folder, and gives its output. The shell reads the line as its input, so its
 * prompt hooks, for example the hook of direnv, run first. The shell runs in a session of its own with no terminal: an interactive shell that has a
 * terminal reads its commands from the terminal, and Lander runs in the terminal of a Rex tab.
 */
export async function runCommand({ command, folder }: Launch, args: readonly string[]): Promise<string> {
  const shell = Bun.env.SHELL;
  if (shell === undefined) throw new Error("Lander needs the SHELL variable to run the command of a harness.");
  const run = Bun.spawn([shell, "-l", "-i"], { cwd: folder, detached: true, stdin: new Blob([`${commandLine(command, args)}\n`]), stdout: "pipe", stderr: "pipe" });
  const [output, errors, code] = await Promise.all([run.stdout.text(), run.stderr.text(), run.exited]);
  if (code !== 0) throw new Error(`"${command}" in ${folder} exited with code ${code}: ${errors.trim().split("\n").at(-1)}`);
  return output;
}
