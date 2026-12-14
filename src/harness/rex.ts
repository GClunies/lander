import { isTable } from "../core/config/field.ts";
import { commandLine } from "./command.ts";
import type { Launch, RexBlockId } from "./contract.ts";

export async function rex(...args: string[]): Promise<{ code: number; output: string; errors: string }> {
  const run = Bun.spawn(["rex", ...args], { stdout: "pipe", stderr: "pipe" });
  const [output, errors, code] = await Promise.all([run.stdout.text(), run.stderr.text(), run.exited]);
  return { code, output, errors };
}

/** Whether the Rex server runs, with the rex that the PATH finds. `--autostart=false` keeps rex from starting a server, so the check changes nothing. */
export async function rexServerRuns(PATH: string): Promise<boolean> {
  const program = Bun.which("rex", { PATH });
  return program !== null && (await Bun.spawn([program, "--autostart=false", "server", "status"], { stdin: "ignore", stdout: "ignore", stderr: "ignore" }).exited) === 0;
}

/** Opens a Rex tab in the session of Lander. The tab starts the interactive login shell of the user in the folder, and Rex types the command line into it, as a user does, so the prompt hooks of the shell run first. */
export async function openTab({ command, folder }: Launch, args: readonly string[]): Promise<RexBlockId> {
  const lander = Bun.env.REX_BLOCK;
  if (lander === undefined) throw new Error("Lander runs in a Rex tab, and REX_BLOCK is not set.");
  const options = { cwd: folder, initial_input: `${commandLine(command, args)}\n` };
  const request = { focus: false, layout: { block: { flavor: "com.superlogical.terminal.shell", options } } };
  const { code, output, errors } = await rex("api", "call", "-s", lander, "session.new_window", JSON.stringify(request));
  const opened: unknown = code === 0 ? JSON.parse(output) : undefined;
  const block = isTable(opened) && Array.isArray(opened.block_ids) ? opened.block_ids[0] : undefined;
  if (typeof block !== "string") throw new Error(`Rex opened no tab in ${folder}: ${errors.trim() || output.trim()}`);
  return block as RexBlockId;
}

/** Types text into the tab, as the user types it. */
export async function typeInto(block: RexBlockId, data: string): Promise<void> {
  const { code, errors } = await rex("api", "call", "-s", block, "com.superlogical.terminal.write", JSON.stringify({ block_id: block, args: { data } }));
  if (code !== 0) throw new Error(`Rex typed no text into the tab ${block}: ${errors.trim()}`);
}

/** Moves the focus of Rex to the tab. */
export async function focusTab(block: RexBlockId): Promise<void> {
  const { code, errors } = await rex("block", "focus", "-s", block, block);
  if (code !== 0) throw new Error(`Rex could not focus the tab ${block}: ${errors.trim()}`);
}

/** Closes the tab. A tab that Rex cannot find is closed already. */
export async function closeTab(block: RexBlockId): Promise<void> {
  const { code, errors } = await rex("block", "close", "-s", block, block);
  if (code === 0) return;
  // Rex fails the close of a tab that is gone. Lander reads a tab that Rex cannot inspect as gone.
  const inspect = await rex("block", "inspect", "-s", block, block, "--json");
  if (inspect.code !== 0) return;
  throw new Error(`Rex could not close the tab ${block}: ${errors.trim()}`);
}

/** Whether the tab has a program that runs. A tab that is gone has none. */
export async function isRunning(block: RexBlockId): Promise<boolean> {
  const { code, output } = await rex("api", "call", "-s", block, "com.superlogical.terminal.process", JSON.stringify({ block_id: block, args: {} }));
  // Rex fails the call for a tab that is gone. Lander reads that as a tab that it cannot reach.
  if (code !== 0) return false;
  const process: unknown = JSON.parse(output);
  return isTable(process) && isTable(process.child);
}

/** Waits until the program of the tab exits or the tab closes, with `rex wait`. It ends at once for a tab that is gone. */
export function waitForExit(block: RexBlockId): { ended: Promise<void>; stop(): void } {
  const wait = Bun.spawn(["rex", "wait", "-s", block, block], { stdout: "ignore", stderr: "ignore" });
  return { ended: wait.exited.then(() => undefined), stop: () => wait.kill() };
}
