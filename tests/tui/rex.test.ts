import { expect, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { openDatabase, userDatabaseFile } from "../../src/core/database.ts";
import { openScreen, telemetryOf } from "./screen.ts";
import { agentHome, appRex, delivered, fakeRex, flywheel, headerOf, logOf, signalLine, until } from "./telemetry-home.ts";
import { rexAppHere } from "../harness/rex-app.ts";

const noRex = " Telemetry cannot find rex, so it cannot start or resume agents.";
/** The folders of a PATH with no rex: the system folders, and the folder of bun, which the recorded Flywheel runs with. */
const system = `/usr/bin:/bin:${dirname(process.execPath)}`;
/** A command that runs the binary with the variables, with no REX_BIN_DIR, so telemetry looks for rex only where the test says. */
const withOnly = (variables: Record<string, string>) => ["env", "-u", "REX_BIN_DIR", ...Object.entries(variables).map(([name, value]) => `${name}=${value}`)];
// Each Lander process always looks for rex in /Applications, and CI has no Rex.
test.skipIf(rexAppHere)("telemetry that finds no rex shows that on the board, writes one line about it and none for each agent, resumes no agent, and after a stop, telemetry that finds rex shows no notice", async () => {
  const world = await agentHome();
  world.release();
  rmSync(appRex(world.folder));
  const db = openDatabase(userDatabaseFile(world.folder));
  db.exec(`
    INSERT INTO issue (id, repo_id, tracker, source, source_id, key, title, body, url, state) VALUES
      (2, 1, 'github', 'acme/data', 'i15', '#15', 'A second agent', '', 'https://github.com/acme/data/issues/15', 'closed'),
      (3, 1, 'github', 'acme/data', 'i16', '#16', 'A third agent', '', 'https://github.com/acme/data/issues/16', 'closed');
    INSERT INTO agent (id, repo_id, harness, session, block, folder, started_at) VALUES
      (2, 1, 'flywheel', '15f6829ec2fe', 'block-15', '${join(world.folder, "data")}', 1000),
      (3, 1, 'flywheel', '16f6829ec2fe', 'block-16', '${join(world.folder, "data")}', 1000);
    INSERT INTO work (agent_id, issue_id) VALUES (2, 2), (3, 3);
  `);
  const agents = () => db.query("SELECT id, session, block FROM agent ORDER BY id").all();
  const before = agents();
  try {
    {
      await using screen = await openScreen(world.folder, { telemetry: "board", wrapper: withOnly({ ...world.variables, PATH: system }) });
      const frame = await screen.waitFor((lines) => lines[2]?.trimEnd() === noRex);
      expect(frame[0]?.trimEnd()).toBe(headerOf("● telemetry live"));
      expect(frame[3]?.trimEnd()).toBe("");
      // A watch or a resume of each agent runs at the start of telemetry and after each commit, so each line of an agent would be in the log by now.
      await Bun.sleep(2000);
      const log = readFileSync(logOf(world.folder), "utf8").split("\n");
      expect(log.filter((line) => /rex/i.test(line))).toEqual([
        "warning: Telemetry cannot find rex, so it cannot start or resume agents. It looks on the PATH, in $REX_BIN_DIR, in the folder where the Rex app installs rex, and in Rex.app.",
      ]);
      expect(log.filter((line) => /agent \d/.test(line))).toEqual([]);
      expect(agents()).toEqual(before);
      expect(world.prompts()).toEqual([]);
    }
    expect(telemetryOf(world.folder, "status").exitCode).toBe(1);

    await using screen = await openScreen(world.folder, { telemetry: "board", wrapper: withOnly({ ...world.variables, PATH: `${join(world.folder, "bin")}:${join(flywheel, "bin")}:${system}` }) });
    const frame = await screen.waitFor((lines) => lines[0]?.trimEnd() === headerOf("● telemetry live") && lines[4]?.includes("data") === true);
    expect(frame[2]?.trimEnd()).toBe("");
    await until(() => (world.prompts().length === 1 ? true : undefined), "the agent that telemetry finds gets its signal");
  } finally {
    db.close();
  }
}, { timeout: 60_000 });

test("telemetry of a shell with no rex on the PATH and no REX_BIN_DIR finds the rex of the Rex app in the home folder, and each of its Rex calls reaches it", async () => {
  const world = await agentHome();
  world.release();
  const calls = join(world.folder, "rex-calls");
  fakeRex(appRex(world.folder), calls);
  await using screen = await openScreen(world.folder, { telemetry: "board", wrapper: withOnly({ ...world.variables, PATH: `${join(flywheel, "bin")}:${system}` }) });
  const frame = await screen.waitFor((lines) => lines[0]?.trimEnd() === headerOf("● telemetry live") && lines[4]?.includes("data") === true);
  expect(frame[2]?.trimEnd()).toBe("");
  // The status of the agent comes from the fake rex, and only an idle status lets the signal reach the agent.
  await until(() => (Bun.deepEquals(world.deliveries(), delivered) ? true : undefined), "the delivery finishes");
  expect(world.prompts()).toEqual([signalLine]);
  expect(readFileSync(calls, "utf8")).toContain("block-14");
  const log = readFileSync(logOf(world.folder), "utf8");
  expect(log).not.toContain("Executable not found");
  expect(log).not.toContain("cannot find rex");
}, { timeout: 30_000 });
