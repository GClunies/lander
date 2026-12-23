import { homedir } from "node:os";
import { join } from "node:path";
import { isTable } from "../core/config/field.ts";
import { commandLine } from "./command.ts";
import type { Launch, RexBlockId } from "./contract.ts";

/**
 * Where a process looks for the rex CLI: its PATH, its `REX_BIN_DIR`, its home folder, and the folder of the Mac apps. Rex puts its CLI
 * folder on the PATH and in `REX_BIN_DIR` only in its own terminals.
 */
export type RexPlaces = { readonly PATH: string; readonly REX_BIN_DIR: string | undefined; readonly home: string; readonly applications: string };

/**
 * The rex CLI on the PATH, then in `REX_BIN_DIR`, then in the folder where the Rex app installs it on a Mac, which is the folder that the
 * Rex server runs from, then in `Rex.app` in the folder of the Mac apps. It gives undefined when no place has rex.
 */
export function findRex({ PATH, REX_BIN_DIR, home, applications }: RexPlaces): string | undefined {
  const installed = join(home, "Library", "Application Support", "com.superlogical.rex", "RexServer", "Versions", "Current", "Rex Server.app", "Contents", "MacOS");
  const bundled = join(applications, "Rex.app", "Contents", "Helpers", "Rex Server.rex", "Contents", "MacOS");
  // Bun.which skips an empty folder of the PATH, so an empty or unset REX_BIN_DIR adds no folder.
  return Bun.which("rex", { PATH: [PATH, REX_BIN_DIR, installed, bundled].join(":") }) ?? undefined;
}

/** Where `findRex` looks for rex, in its order, as a sentence that follows one that says that a process cannot find rex. */
export const rexSearch = "It looks on the PATH, in $REX_BIN_DIR, in the folder where the Rex app installs rex, and in Rex.app.";

/** The rex of this process, found once in its own places. */
const program = findRex({ PATH: Bun.env.PATH ?? "", REX_BIN_DIR: Bun.env.REX_BIN_DIR, home: homedir(), applications: "/Applications" });

/** Whether this process found rex. */
export function rexFound(): boolean {
  return program !== undefined;
}

/** The rex of this process. Each Rex call of a process that found no rex fails with this error. */
function foundRex(): string {
  if (program === undefined) throw new Error(`Lander cannot find rex. ${rexSearch}`);
  return program;
}

export async function rex(...args: string[]): Promise<{ code: number; output: string; errors: string }> {
  const run = Bun.spawn([foundRex(), ...args], { stdout: "pipe", stderr: "pipe" });
  const [output, errors, code] = await Promise.all([run.stdout.text(), run.stderr.text(), run.exited]);
  return { code, output, errors };
}

/** Whether the Rex server runs, with the rex that the places give. `--autostart=false` keeps rex from starting a server, so the check changes nothing. */
export async function rexServerRuns(places: RexPlaces): Promise<boolean> {
  const found = findRex(places);
  return found !== undefined && (await Bun.spawn([found, "--autostart=false", "server", "status"], { stdin: "ignore", stdout: "ignore", stderr: "ignore" }).exited) === 0;
}

/**
 * The ID of the first Rex session, in the order of `session.list`, whose label is the label with case ignored, as `-s` matches a label.
 * Rex lets two sessions have one label, and `-s` fails for a label that two sessions have, so Lander gives Rex the ID.
 */
async function sessionLabeled(label: string): Promise<string | undefined> {
  const { code, output, errors } = await rex("api", "call", "session.list");
  const listed: unknown = code === 0 ? JSON.parse(output) : undefined;
  if (!isTable(listed) || !Array.isArray(listed.sessions)) throw new Error(`Rex listed no sessions: ${errors.trim() || output.trim()}`);
  const wanted = label.toLowerCase();
  const session: unknown = listed.sessions.find((each: unknown) => isTable(each) && typeof each.label === "string" && each.label.toLowerCase() === wanted);
  return isTable(session) && typeof session.session_id === "string" ? session.session_id : undefined;
}

/**
 * The name fitted to the limits of a Rex window label. Rex refuses a label with a control character, or with more than 128 code points
 * after it trims the ends, and a refused label fails the call, so the tab would not open.
 */
function windowLabel(name: string): string {
  const points = [...name.replace(/\p{Cc}+/gu, " ").trim()];
  return points.length > 128 ? `${points.slice(0, 127).join("")}…` : points.join("");
}

/**
 * Opens a Rex tab in the Rex session of the Repo, the first session with the label `rexSession`, and makes that session when no session
 * has the label. The tab starts the interactive login shell of the user in the folder, and Rex types the command line into it, as a user
 * does, so the prompt hooks of the shell run first. A tab name becomes the window label of the tab.
 */
export async function openTab({ command, folder, rexSession, tabName }: Launch, args: readonly string[]): Promise<RexBlockId> {
  const layout = { block: { flavor: "com.superlogical.terminal.shell", options: { cwd: folder, initial_input: `${commandLine(command, args)}\n` } } };
  const named = tabName === undefined ? {} : { window_label: windowLabel(tabName) };
  const session = await sessionLabeled(rexSession);
  // A new session gets the tab as its first window, so it has no other tab.
  const call =
    session === undefined
      ? ["session.create", JSON.stringify({ label: rexSession, initial_windows: [{ ...named, layout }] })]
      : ["-s", session, "session.new_window", JSON.stringify({ focus: false, ...named, layout })];
  const { code, output, errors } = await rex("api", "call", ...call);
  const result: unknown = code === 0 ? JSON.parse(output) : undefined;
  const opened: unknown = session === undefined && isTable(result) && Array.isArray(result.initial_windows) ? result.initial_windows[0] : result;
  const block = isTable(opened) && Array.isArray(opened.block_ids) ? opened.block_ids[0] : undefined;
  if (typeof block !== "string") throw new Error(`Rex opened no tab in the Rex session ${rexSession} for ${folder}: ${errors.trim() || output.trim()}`);
  return block as RexBlockId;
}

/** Types text into the tab, as the user types it. */
export async function typeInto(block: RexBlockId, data: string): Promise<void> {
  const { code, errors } = await rex("api", "call", "-s", block, "com.superlogical.terminal.write", JSON.stringify({ block_id: block, args: { data } }));
  if (code !== 0) throw new Error(`Rex typed no text into the tab ${block}: ${errors.trim()}`);
}

/**
 * Moves the focus of Rex to the tab, and has the Rex app show its session and its window. `block focus` does not make the app show
 * another session, and the client action `session.select` does. A client action fails when the app has Remote Control off, or when more
 * than one app is connected, and the error gives the message of Rex.
 */
export async function focusTab(block: RexBlockId): Promise<void> {
  const focused = await rex("block", "focus", "-s", block, block);
  if (focused.code !== 0) throw new Error(`Rex could not focus the tab ${block}: ${focused.errors.trim()}`);
  const inspected = await rex("block", "inspect", "-s", block, block, "--json");
  const tab: unknown = inspected.code === 0 ? JSON.parse(inspected.output) : undefined;
  const windowId = isTable(tab) && isTable(tab.block) ? tab.block.window_id : undefined;
  if (!isTable(tab) || typeof tab.session_id !== "string" || typeof windowId !== "string") throw new Error(`Rex could not inspect the tab ${block}: ${inspected.errors.trim()}`);
  const shown = await rex("do", "session.select", `session_id=${tab.session_id}`, `window_id=${windowId}`);
  if (shown.code !== 0) throw new Error(`The Rex app did not show the tab ${block}: ${shown.errors.trim()}`);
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
  const wait = Bun.spawn([foundRex(), "wait", "-s", block, block], { stdout: "ignore", stderr: "ignore" });
  return { ended: wait.exited.then(() => undefined), stop: () => wait.kill() };
}

/** The lines of `rex events --json` for the tab, until its consumer stops them. */
export function rexEvents(block: RexBlockId): { readonly stdout: ReadableStream<Uint8Array>; stop(): void } {
  const events = Bun.spawn([foundRex(), "events", "-s", block, "--json"], { stdout: "pipe", stderr: "ignore" });
  return { stdout: events.stdout, stop: () => events.kill() };
}
