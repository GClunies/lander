import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scratchFolder } from "../scratch.ts";

type Session = { readonly session_id: string; readonly label: string };

/**
 * A Rex server for the fake rex of `bin`, with the sessions in the order of `session.list`. `run` runs the call of `src/harness/rex.ts`
 * in a process that finds the fake rex first on its PATH, because Bun finds a program on the PATH that its process started with. It gives
 * the result of the call, or the message of its error, and `calls` gives the arguments of each call of the fake.
 */
function rexWith(sessions: readonly Session[]) {
  const folder = scratchFolder("lander-rex-");
  writeFileSync(join(folder, "sessions.json"), JSON.stringify({ sessions }));
  const rex = join(import.meta.dir, "..", "..", "src", "harness", "rex.ts");
  return {
    folder,
    async run(call: string): Promise<string> {
      const script = `import { closeTab, focusTab, openTab } from ${JSON.stringify(rex)};\ntry { console.log(String(await ${call})); } catch (error) { console.log(error.message); }`;
      const env = { ...Bun.env, PATH: `${join(import.meta.dir, "bin")}:${Bun.env.PATH}`, LANDER_FAKE_REX: folder };
      const child = Bun.spawn([process.execPath, "-e", script], { env, stdout: "pipe", stderr: "inherit" });
      return (await child.stdout.text()).trim();
    },
    calls: (): string[][] =>
      readFileSync(join(folder, "calls"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line)),
  };
}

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

test("focusTab focuses the tab, then has the Rex app show the session and the window of the tab", async () => {
  const rex = rexWith([]);
  expect(await rex.run(`focusTab("block:tab")`)).toBe("undefined");
  expect(rex.calls()).toEqual([
    ["block", "focus", "-s", "block:tab", "block:tab"],
    ["block", "inspect", "-s", "block:tab", "block:tab", "--json"],
    ["do", "session.select", "session_id=session:of-tab", "window_id=window:of-tab"],
  ]);
});

test("focusTab fails with the message of Rex when the Rex app cannot show the tab", async () => {
  const rex = rexWith([]);
  writeFileSync(join(rex.folder, "client-error"), "Error: the client action session.select needs Remote Control\n");
  expect(await rex.run(`focusTab("block:tab")`)).toBe("The Rex app did not show the tab block:tab: Error: the client action session.select needs Remote Control");
});
