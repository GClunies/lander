import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { findRex } from "../../src/harness/rex.ts";
import { scratchFolder } from "../scratch.ts";
import { rexAppHere } from "./rex-app.ts";

type Session = { readonly session_id: string; readonly label: string };

const rexModule = JSON.stringify(join(import.meta.dir, "..", "..", "src", "harness", "rex.ts"));
const fakeRex = join(import.meta.dir, "bin", "rex");
/** The folder of the rex CLI that the Rex app installs on a Mac, under a home folder. */
const appFolder = (home: string) => join(home, "Library", "Application Support", "com.superlogical.rex", "RexServer", "Versions", "Current", "Rex Server.app", "Contents", "MacOS");
/** The folder of the rex CLI in Rex.app, under a folder of Mac apps. */
const bundleFolder = (applications: string) => join(applications, "Rex.app", "Contents", "Helpers", "Rex Server.rex", "Contents", "MacOS");
/** Runs the script in a new process with the environment and in the folder, and gives what it prints. */
async function runScript(script: string, env: Record<string, string | undefined>, cwd = process.cwd()): Promise<string> {
  const child = Bun.spawn([process.execPath, "-e", script], { env, cwd, stdout: "pipe", stderr: "inherit" });
  return (await child.stdout.text()).trim();
}

/** The environment of this process with no rex: a PATH of folders with no rex, the home folder, and no REX_BIN_DIR. */
function noRex(HOME: string): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...Bun.env, PATH: "/usr/bin:/bin", HOME };
  delete env.REX_BIN_DIR;
  return env;
}

/** Makes the folder with a rex in it that runs the fake rex of `bin`, with the bun of this process, so it needs no bun on the PATH. */
function rexIn(folder: string): string {
  mkdirSync(folder, { recursive: true });
  const program = join(folder, "rex");
  writeFileSync(program, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(fakeRex)} "$@"\n`, { mode: 0o755 });
  return program;
}

/**
 * A Rex server for the fake rex of `bin`, with the sessions in the order of `session.list`. `run` runs the call of `src/harness/rex.ts`
 * in a process that finds the fake rex first on its PATH, because Lander finds rex on the PATH that its process started with. It gives
 * the result of the call, or the message of its error, and `calls` gives the arguments of each call of the fake.
 */
function rexWith(sessions: readonly Session[]) {
  const folder = scratchFolder("lander-rex-");
  writeFileSync(join(folder, "sessions.json"), JSON.stringify({ sessions }));
  const base = { ...Bun.env };
  delete base.REX_BLOCK;
  delete base.REX_CLIENT;
  return {
    folder,
    run: (call: string, env?: Record<string, string | undefined>): Promise<string> =>
      runScript(`import { closeEmptySessions, closeTab, focusTab, openTab } from ${rexModule};\ntry { console.log(String(await ${call})); } catch (error) { console.log(error.message); }`, {
        ...base,
        ...env,
        PATH: `${join(import.meta.dir, "bin")}:${Bun.env.PATH}`,
        LANDER_FAKE_REX: folder,
      }),
    calls: (): string[][] =>
      readFileSync(join(folder, "calls"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line)),
  };
}

/** Four places to look, each with a rex or with none. */
function places(has: { PATH?: boolean; REX_BIN_DIR?: boolean; home?: boolean; applications?: boolean }) {
  const root = scratchFolder("lander-places-");
  const [PATH, REX_BIN_DIR, home, applications] = [join(root, "path"), join(root, "bin"), join(root, "home"), join(root, "Applications")];
  for (const folder of [PATH, REX_BIN_DIR, appFolder(home), bundleFolder(applications)]) mkdirSync(folder, { recursive: true });
  const programs = { PATH: join(PATH, "rex"), REX_BIN_DIR: join(REX_BIN_DIR, "rex"), home: join(appFolder(home), "rex"), applications: join(bundleFolder(applications), "rex") };
  for (const place of ["PATH", "REX_BIN_DIR", "home", "applications"] as const) if (has[place] === true) writeFileSync(programs[place], "#!/bin/sh\n", { mode: 0o755 });
  return { places: { PATH: `/usr/bin:${PATH}`, REX_BIN_DIR, home, applications }, programs };
}

test("findRex finds rex on the PATH first, then in $REX_BIN_DIR, then in the folder of the Rex app under home, then in Rex.app", () => {
  const all = places({ PATH: true, REX_BIN_DIR: true, home: true, applications: true });
  expect(findRex(all.places)).toBe(all.programs.PATH);
  const binAndApps = places({ REX_BIN_DIR: true, home: true, applications: true });
  expect(findRex(binAndApps.places)).toBe(binAndApps.programs.REX_BIN_DIR);
  const apps = places({ home: true, applications: true });
  expect(findRex(apps.places)).toBe(apps.programs.home);
  expect(findRex({ ...apps.places, REX_BIN_DIR: undefined })).toBe(apps.programs.home);
  const bundle = places({ applications: true });
  expect(findRex(bundle.places)).toBe(bundle.programs.applications);
  expect(findRex({ ...bundle.places, REX_BIN_DIR: undefined })).toBe(bundle.programs.applications);
});

test("findRex finds no rex when no place has it, and an empty $REX_BIN_DIR adds no folder, not even the current folder", async () => {
  const none = places({});
  expect(findRex(none.places)).toBeUndefined();
  expect(findRex({ ...none.places, REX_BIN_DIR: undefined })).toBeUndefined();
  const here = scratchFolder("lander-here-");
  rexIn(here);
  const script = `import { findRex } from ${rexModule};\nconsole.log(String(findRex(${JSON.stringify({ ...none.places, REX_BIN_DIR: "" })})));`;
  expect(await runScript(script, noRex(none.places.home), here)).toBe("undefined");
});

test("each Rex call of a process runs the rex that the process found in the folder of the Rex app, when its PATH and $REX_BIN_DIR have none", async () => {
  const rex = rexWith([]);
  const home = scratchFolder("lander-home-");
  rexIn(appFolder(home));
  const script = `import { closeTab, rexEvents, rexFound, waitForExit } from ${rexModule};
console.log(rexFound());
await closeTab("block:tab");
await waitForExit("block:tab").ended;
await new Response(rexEvents("block:tab").stdout).text();`;
  expect(await runScript(script, { ...noRex(home), LANDER_FAKE_REX: rex.folder })).toBe("true");
  expect(rex.calls()).toEqual([
    ["block", "close", "-s", "block:tab", "block:tab"],
    ["wait", "-s", "block:tab", "block:tab"],
    ["events", "-s", "block:tab", "--json"],
  ]);
});

// Each Lander process always looks for rex in /Applications, and CI has no Rex.
test.skipIf(rexAppHere)("each Rex call of a process that found no rex fails, and the error names where Lander looks for rex", async () => {
  const home = scratchFolder("lander-home-");
  const script = `import { closeTab, rexEvents, rexFound, waitForExit } from ${rexModule};
const fails = async (call) => { try { await call(); return "ran"; } catch (error) { return error.message; } };
console.log(JSON.stringify([rexFound(), await fails(() => closeTab("block:tab")), await fails(() => waitForExit("block:tab")), await fails(() => rexEvents("block:tab"))]));`;
  const notFound = "Lander cannot find rex. It looks on the PATH, in $REX_BIN_DIR, in the folder where the Rex app installs rex, and in Rex.app.";
  expect(JSON.parse(await runScript(script, noRex(home)))).toEqual([false, notFound, notFound, notFound]);
});

const openTab = `openTab({ command: "claude", folder: "/tmp/data", rexSession: "acme/data" }, ["--resume", "s1"])`;
const layout = { block: { flavor: "com.superlogical.terminal.shell", options: { cwd: "/tmp/data", initial_input: "exec claude '--resume' 's1'\n" } } };
const lander = { session_id: "session:lander", label: "◆ Lander" };

test.each([
  ["the same label", [lander, { session_id: "session:data", label: "acme/data" }]],
  ["the label in another case", [lander, { session_id: "session:data", label: "Acme/Data" }]],
  ["the label, and a later session has the label too", [lander, { session_id: "session:data", label: "acme/data" }, { session_id: "session:copy", label: "acme/data" }]],
])("openTab opens the tab with no focus in the first Rex session that has %s as the Repo, by the ID of that session", async (_, sessions) => {
  const rex = rexWith(sessions);
  expect(await rex.run(openTab)).toBe("block:new");
  expect(rex.calls()).toEqual([
    ["api", "call", "session.list"],
    ["api", "call", "-s", "session:data", "session.new_window", JSON.stringify({ focus: false, layout })],
  ]);
});

test("openTab makes the Rex session of the Repo with the tab as its first window when no session has the label of the Repo", async () => {
  const rex = rexWith([lander, { session_id: "session:docs", label: "acme/docs" }]);
  expect(await rex.run(openTab)).toBe("block:made");
  expect(rex.calls()).toEqual([
    ["api", "call", "session.list"],
    ["api", "call", "session.create", JSON.stringify({ label: "acme/data", initial_windows: [{ layout }] })],
  ]);
});

test.each([
  ["no session has the label now, so it makes the session", [lander], "block:made", ["api", "call", "session.create", JSON.stringify({ label: "acme/data", initial_windows: [{ layout }] })]],
  [
    "another process made the session again, so it opens the tab there",
    [lander, { session_id: "session:again", label: "acme/data" }],
    "block:new",
    ["api", "call", "-s", "session:again", "session.new_window", JSON.stringify({ focus: false, layout })],
  ],
])("openTab opens the tab again when the Rex session closed before its new window, and %s", async (_, after, block, opened) => {
  const rex = rexWith([lander, { session_id: "session:data", label: "acme/data" }]);
  writeFileSync(join(rex.folder, "sessions-after.json"), JSON.stringify({ sessions: after }));
  expect(await rex.run(openTab)).toBe(block);
  expect(rex.calls()).toEqual([
    ["api", "call", "session.list"],
    ["api", "call", "-s", "session:data", "session.new_window", JSON.stringify({ focus: false, layout })],
    ["api", "call", "session.list"],
    opened,
  ]);
});

test("openTab fails with the error of Rex when the new window fails in a Rex session that is still there", async () => {
  const rex = rexWith([{ session_id: "session:data", label: "acme/data" }]);
  writeFileSync(join(rex.folder, "sessions-after.json"), JSON.stringify({ sessions: [{ session_id: "session:data", label: "acme/data" }] }));
  expect(await rex.run(openTab)).toBe("Rex opened no tab in the Rex session acme/data for /tmp/data: Error: session not found (status=404 code=session_not_found)");
  expect(rex.calls()).toHaveLength(3);
});

/** A view of a Rex session as `session.view` gives it, with one window or with none, where Rex leaves `windows` out. */
const viewOf = (session: Session, windows: boolean) => ({ ...session, revision: 1, ...(windows ? { windows: [{ window_id: `window:${session.label}` }] } : {}) });

test("closeEmptySessions closes each empty Rex session that has one of the labels with case ignored, and keeps a session with a tab, the board session, and a session of no Repo", async () => {
  const empty = { session_id: "session:data", label: "Acme/Data" };
  const twin = { session_id: "session:twin", label: "acme/data" };
  const withTab = { session_id: "session:docs", label: "acme/docs" };
  const other = { session_id: "session:other", label: "scratch" };
  const rex = rexWith([lander, empty, withTab, other, twin]);
  const views = [viewOf(lander, false), viewOf(empty, false), viewOf(withTab, true), viewOf(other, false), viewOf(twin, false)];
  writeFileSync(join(rex.folder, "views.json"), JSON.stringify(Object.fromEntries(views.map((view) => [view.session_id, view]))));
  expect(await rex.run(`closeEmptySessions(["acme/data", "acme/docs"])`)).toBe("undefined");
  expect(rex.calls()).toEqual([
    ["--autostart=false", "api", "call", "session.list"],
    ["--autostart=false", "api", "call", "-s", "session:data", "session.view"],
    ["--autostart=false", "session", "kill", "session:data"],
    ["--autostart=false", "api", "call", "-s", "session:docs", "session.view"],
    ["--autostart=false", "api", "call", "-s", "session:twin", "session.view"],
    ["--autostart=false", "session", "kill", "session:twin"],
  ]);
});

test("closeEmptySessions keeps a Rex session that the user renamed after session.list, because the view gives its label now", async () => {
  const rex = rexWith([{ session_id: "session:data", label: "acme/data" }]);
  writeFileSync(join(rex.folder, "views.json"), JSON.stringify({ "session:data": viewOf({ session_id: "session:data", label: "scratch" }, false) }));
  expect(await rex.run(`closeEmptySessions(["acme/data"])`)).toBe("undefined");
  expect(rex.calls().some((call) => call.includes("kill"))).toBe(false);
});

test("closeEmptySessions checks each Rex session also after one that Rex cannot view, and then fails with the error of Rex", async () => {
  const gone = { session_id: "session:gone", label: "acme/data" };
  const empty = { session_id: "session:docs", label: "acme/docs" };
  const rex = rexWith([gone, empty]);
  writeFileSync(join(rex.folder, "views.json"), JSON.stringify({ "session:docs": viewOf(empty, false) }));
  expect(await rex.run(`closeEmptySessions(["acme/data", "acme/docs"])`)).toBe("Rex could not view the Rex session acme/data: Error: session target not found");
  expect(rex.calls().filter((call) => call.includes("kill"))).toEqual([["--autostart=false", "session", "kill", "session:docs"]]);
});

/** The Rex call of `openTab` that opens the tab, with the tab name, in a Rex session that has the label of the Repo or in a new one. */
async function openCall(tabName: string, inSession: boolean): Promise<string[] | undefined> {
  const rex = rexWith(inSession ? [{ session_id: "session:data", label: "acme/data" }] : []);
  await rex.run(`openTab({ command: "claude", folder: "/tmp/data", rexSession: "acme/data", tabName: ${JSON.stringify(tabName)} }, ["--resume", "s1"])`);
  return rex.calls()[1];
}

test("openTab gives the tab its tab name as the Rex window label, in a new window and as the first window of a new Rex session", async () => {
  expect(await openCall("PD-123 Fix it", true)).toEqual(["api", "call", "-s", "session:data", "session.new_window", JSON.stringify({ focus: false, window_label: "PD-123 Fix it", layout })]);
  expect(await openCall("#456 Fix it", false)).toEqual(["api", "call", "session.create", JSON.stringify({ label: "acme/data", initial_windows: [{ window_label: "#456 Fix it", layout }] })]);
});

test.each([
  ["a run of control characters becomes one space, and the ends are trimmed", " #14\tFix\u007f\u0085the tab\n", "#14 Fix the tab"],
  ["a name of 128 code points stays whole", "🚀".repeat(128), "🚀".repeat(128)],
  ["a name of more than 128 code points keeps 127 of them and an ellipsis", "🚀".repeat(129), `${"🚀".repeat(127)}…`],
])("openTab fits the tab name to the limits of a Rex window label: %s", async (_, tabName, label) => {
  const call = await openCall(tabName, true);
  expect(JSON.parse(call?.at(-1) ?? "{}").window_label).toBe(label);
});

test("closeTab closes the tab, and a tab that Rex cannot find is closed already", async () => {
  const close = ["block", "close", "-s", "block:tab", "block:tab"];
  const open = rexWith([]);
  expect(await open.run(`closeTab("block:tab")`)).toBe("undefined");
  expect(open.calls()).toEqual([close]);
  const gone = rexWith([]);
  writeFileSync(join(gone.folder, "gone"), "");
  expect(await gone.run(`closeTab("block:tab")`)).toBe("undefined");
  expect(gone.calls()).toEqual([close, ["block", "inspect", "-s", "block:tab", "block:tab", "--json"]]);
});

const pane = "block:board";
const inspectPane = ["block", "inspect", "-s", pane, pane, "--json"];
const selectTab = ["do", "session.select", "session_id=session:of-tab", "window_id=window:of-tab"];
const selectOnBoard = ["-C", "client:board", ...selectTab];
const board = { block: { owner: "client:board" } };

test.each<[string, Record<string, string | undefined>, string[][], string[]]>([
  ["REX_BLOCK is unset", {}, [], selectTab],
  ["REX_BLOCK is empty", { REX_BLOCK: "" }, [], selectTab],
  ["REX_CLIENT is set", { REX_BLOCK: pane, REX_CLIENT: "client:other" }, [], selectTab],
  ["REX_CLIENT is a non-empty space", { REX_BLOCK: pane, REX_CLIENT: " " }, [], selectTab],
  ["only REX_BLOCK is set", { REX_BLOCK: pane }, [inspectPane], selectOnBoard],
  ["REX_CLIENT is empty and REX_BLOCK is set", { REX_BLOCK: pane, REX_CLIENT: "" }, [inspectPane], selectOnBoard],
])("focusTab focuses the tab and shows its session and window when %s", async (_, env, inspections, select) => {
  const rex = rexWith([]);
  writeFileSync(join(rex.folder, "blocks.json"), JSON.stringify({ [pane]: board }));
  expect(await rex.run(`focusTab("block:tab")`, env)).toBe("undefined");
  expect(rex.calls()).toEqual([
    ["block", "focus", "-s", "block:tab", "block:tab"],
    ["block", "inspect", "-s", "block:tab", "block:tab", "--json"],
    ...inspections,
    select,
  ]);
  expect(readFileSync(join(rex.folder, "rex-client"), "utf8")).toBe(env.REX_CLIENT ?? "");
});

test.each([
  ["inspection fails", null],
  ["the pane has no Rex client ID", { block: {} }],
  ["the Rex client ID is empty", { block: { owner: "" } }],
])("focusTab falls back to untargeted session.select when %s", async (_, view) => {
  const rex = rexWith([]);
  writeFileSync(join(rex.folder, "blocks.json"), JSON.stringify({ [pane]: view }));
  expect(await rex.run(`focusTab("block:tab")`, { REX_BLOCK: pane })).toBe("undefined");
  expect(rex.calls().slice(-2)).toEqual([inspectPane, selectTab]);
});

test.each([
  ["targeted to the invoking pane client", board, { REX_BLOCK: pane }, [inspectPane, selectOnBoard]],
  ["untargeted after inspection fails", null, { REX_BLOCK: pane }, [inspectPane, selectTab]],
  ["untargeted when REX_BLOCK is unset", board, {}, [selectTab]],
])("focusTab fails with the message of Rex when session.select fails %s", async (_, view, env, tail) => {
  const rex = rexWith([]);
  writeFileSync(join(rex.folder, "blocks.json"), JSON.stringify({ [pane]: view }));
  writeFileSync(join(rex.folder, "client-error"), "Error: the client action session.select needs Remote Control\n");
  expect(await rex.run(`focusTab("block:tab")`, env)).toBe("The Rex app did not show the tab block:tab: Error: the client action session.select needs Remote Control");
  expect(rex.calls().slice(-tail.length)).toEqual(tail);
});
