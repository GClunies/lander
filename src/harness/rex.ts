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

/** A Rex session as `session.list` gives it. */
type RexSession = { readonly session_id: string; readonly label: string };

/** The Rex sessions, in the order of `session.list`, with the global options of rex before the call. */
async function sessions(...options: string[]): Promise<RexSession[]> {
  const { code, output, errors } = await rex(...options, "api", "call", "session.list");
  const listed: unknown = code === 0 ? JSON.parse(output) : undefined;
  if (!isTable(listed) || !Array.isArray(listed.sessions)) throw new Error(`Rex listed no sessions: ${errors.trim() || output.trim()}`);
  return listed.sessions.filter((each: unknown): each is RexSession => isTable(each) && typeof each.session_id === "string" && typeof each.label === "string");
}

/**
 * The ID of the first of the Rex sessions whose label is the label with case ignored, as `-s` matches a label. Rex lets two sessions
 * have one label, and `-s` fails for a label that two sessions have, so Lander gives Rex the ID.
 */
function sessionLabeled(listed: readonly RexSession[], label: string): string | undefined {
  const wanted = label.toLowerCase();
  return listed.find((session) => session.label.toLowerCase() === wanted)?.session_id;
}

/** The global option of rex that keeps a call from starting a Rex server. */
const noStart = "--autostart=false";

/**
 * Closes each Rex session whose label is one of the labels, with case ignored as in `sessionLabeled`, and that has no window, with
 * `rex session kill` and the session ID. The label and the windows come from `session.view`, so a session that the user renamed after
 * `session.list` stays. Each call has `--autostart=false`, so a check never starts a Rex server that the user stopped. Rex keeps a
 * session after its last window closes, and has no call that closes a session only when it is empty, so a tab that opens between the view
 * and the kill closes with the session. It changes no other session. A session that fails its view or its kill does not stop the check
 * of the others, and the check then fails with each error.
 */
export async function closeEmptySessions(labels: readonly string[]): Promise<void> {
  const wanted = new Set(labels.map((label) => label.toLowerCase()));
  const failures: string[] = [];
  for (const { session_id, label } of await sessions(noStart)) {
    if (!wanted.has(label.toLowerCase())) continue;
    const viewed = await rex(noStart, "api", "call", "-s", session_id, "session.view");
    const view: unknown = viewed.code === 0 ? JSON.parse(viewed.output) : undefined;
    if (!isTable(view) || typeof view.label !== "string") {
      failures.push(`Rex could not view the Rex session ${label}: ${viewed.errors.trim()}`);
      continue;
    }
    if (!wanted.has(view.label.toLowerCase()) || (Array.isArray(view.windows) && view.windows.length > 0)) continue;
    const killed = await rex(noStart, "session", "kill", session_id);
    if (killed.code !== 0) failures.push(`Rex could not close the empty Rex session ${label}: ${killed.errors.trim()}`);
  }
  if (failures.length > 0) throw new Error(failures.join(" "));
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
 * does, so the prompt hooks of the shell run first. A tab name becomes the window label of the tab. When the new window fails and the
 * session is gone from `session.list`, because `closeEmptySessions` of another process closed it, it opens the tab one more time in the
 * session that has the label now, or in a new one.
 */
export async function openTab({ command, folder, rexSession, tabName }: Launch, args: readonly string[]): Promise<RexBlockId> {
  const layout = { block: { flavor: "com.superlogical.terminal.shell", options: { cwd: folder, initial_input: `${commandLine(command, args)}\n` } } };
  const named = tabName === undefined ? {} : { window_label: windowLabel(tabName) };
  const open = async (session: string | undefined): Promise<{ block: RexBlockId } | { failure: string }> => {
    // A new session gets the tab as its first window, so it has no other tab.
    const call =
      session === undefined
        ? ["session.create", JSON.stringify({ label: rexSession, initial_windows: [{ ...named, layout }] })]
        : ["-s", session, "session.new_window", JSON.stringify({ focus: false, ...named, layout })];
    const { code, output, errors } = await rex("api", "call", ...call);
    const result: unknown = code === 0 ? JSON.parse(output) : undefined;
    const opened: unknown = session === undefined && isTable(result) && Array.isArray(result.initial_windows) ? result.initial_windows[0] : result;
    const block: unknown = isTable(opened) && Array.isArray(opened.block_ids) ? opened.block_ids[0] : undefined;
    return typeof block === "string" ? { block: block as RexBlockId } : { failure: errors.trim() || output.trim() };
  };
  const session = sessionLabeled(await sessions(), rexSession);
  let opened = await open(session);
  if ("failure" in opened && session !== undefined) {
    const listed = await sessions();
    if (!listed.some(({ session_id }) => session_id === session)) opened = await open(sessionLabeled(listed, rexSession));
  }
  if ("failure" in opened) throw new Error(`Rex opened no tab in the Rex session ${rexSession} for ${folder}: ${opened.failure}`);
  return opened.block;
}

/** Types text into the tab, as the user types it. */
export async function typeInto(block: RexBlockId, data: string): Promise<void> {
  const { code, errors } = await rex("api", "call", "-s", block, "com.superlogical.terminal.write", JSON.stringify({ block_id: block, args: { data } }));
  if (code !== 0) throw new Error(`Rex typed no text into the tab ${block}: ${errors.trim()}`);
}

/** The session, window, and Rex client IDs of a Rex block from `rex block inspect --json`. */
type InspectedBlock = {
  readonly sessionId: string | undefined;
  readonly windowId: string | undefined;
  readonly clientId: string | undefined;
};

/** Inspects a Rex block at the boundary and returns its non-empty session, window, and Rex client IDs. */
async function inspectBlock(block: string): Promise<{ readonly data: InspectedBlock | undefined; readonly errors: string }> {
  const inspected = await rex("block", "inspect", "-s", block, block, "--json");
  const raw: unknown = inspected.code === 0 ? JSON.parse(inspected.output) : undefined;
  if (!isTable(raw) || !isTable(raw.block)) return { data: undefined, errors: inspected.errors };
  const nonEmpty = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);
  return {
    data: { sessionId: nonEmpty(raw.session_id), windowId: nonEmpty(raw.block.window_id), clientId: nonEmpty(raw.block.owner) },
    errors: inspected.errors,
  };
}

/**
 * Moves the focus of Rex to the tab and runs the client action `session.select` for its session and window, because `block focus`
 * does not make the Rex app show another session. When `REX_CLIENT` is non-empty, it omits `-C` without inspecting `REX_BLOCK` so
 * Rex honors `REX_CLIENT`. When `REX_CLIENT` is unset or empty and `REX_BLOCK` is non-empty, it inspects `REX_BLOCK` right before
 * `session.select` and passes `-C` with its `.block.owner` client ID when non-empty. Otherwise it runs untargeted `session.select`.
 * A client action fails when the app has Remote Control off, or when more than one app is connected and no client was targeted, and
 * the error gives the message of Rex.
 */
export async function focusTab(block: RexBlockId): Promise<void> {
  const focused = await rex("block", "focus", "-s", block, block);
  if (focused.code !== 0) throw new Error(`Rex could not focus the tab ${block}: ${focused.errors.trim()}`);
  const { data: tab, errors } = await inspectBlock(block);
  if (tab?.sessionId === undefined || tab.windowId === undefined) throw new Error(`Rex could not inspect the tab ${block}: ${errors.trim()}`);
  const client = !Bun.env.REX_CLIENT && Bun.env.REX_BLOCK ? (await inspectBlock(Bun.env.REX_BLOCK)).data?.clientId : undefined;
  const shown = await rex(...(client === undefined ? [] : ["-C", client]), "do", "session.select", `session_id=${tab.sessionId}`, `window_id=${tab.windowId}`);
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
