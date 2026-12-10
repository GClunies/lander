/** Quotes one argument for the shell of the user. Single quotes keep each character in sh, bash, zsh, and fish. */
export function quote(argument: string): string {
  return `'${argument.replaceAll("'", "'\\''")}'`;
}

/** The line that the shell of the user runs: the command as the user wrote it, then each argument that the contract needs. `exec` makes the harness the program of the shell, so the program ends when the harness ends. */
export function commandLine(command: string, args: readonly string[]): string {
  return ["exec", command, ...args.map(quote)].join(" ");
}

/**
 * Runs the command in the interactive login shell of the user in the folder, and gives its output: the command of a harness, or a
 * command of the `.lander.toml` of a Repo. The shell reads the line as its input, so its prompt hooks, for example the hook of direnv,
 * run first. An abort of the signal stops the command. A command that exits with another code than 0 rejects.
 */
export async function runCommand({ command, folder }: { readonly command: string; readonly folder: string }, args: readonly string[], signal?: AbortSignal): Promise<string> {
  const shell = Bun.env.SHELL;
  if (shell === undefined) throw new Error("Lander needs the SHELL variable to run the command of a harness.");
  // The shell starts in a session of its own, with no terminal. An interactive shell that has the terminal of Lander reads its input from the terminal, and not the line.
  const run = Bun.spawn([shell, "-l", "-i"], { cwd: folder, detached: true, stdin: new Blob([`${commandLine(command, args)}\n`]), stdout: "pipe", stderr: "pipe" });
  // An interactive shell ignores SIGTERM, and the command keeps that after exec, so an abort kills each process of the session of the shell.
  // After the shell exits, its process ID can belong to another program, so a late abort kills nothing.
  const stop = () => {
    if (run.exitCode === null) process.kill(-run.pid, "SIGKILL");
  };
  signal?.addEventListener("abort", stop, { once: true });
  const [output, errors, code] = await Promise.all([run.stdout.text(), run.stderr.text(), run.exited]).finally(() => signal?.removeEventListener("abort", stop));
  if (code !== 0) throw new Error(`"${command}" in ${folder} exited with code ${code}: ${errors.trim().split("\n").at(-1)}`);
  return output;
}
