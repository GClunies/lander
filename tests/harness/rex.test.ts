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
      const script = `import { focusTab, openTab } from ${JSON.stringify(rex)};\ntry { console.log(String(await ${call})); } catch (error) { console.log(error.message); }`;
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
