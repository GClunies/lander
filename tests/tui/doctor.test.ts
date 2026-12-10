import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { userConfigFile } from "../../src/core/config/load.ts";
import { openDatabase } from "../../src/core/database.ts";
import { fakeMac, scripts, snapshot } from "../telemetry/fake-mac.ts";

const lander = join(import.meta.dir, "..", "..", "dist", "lander");

type Mac = ReturnType<typeof fakeMac>;

/** Runs the built binary on the fake Mac, with its home folder and its PATH as the only environment. */
function run(mac: Mac, command: string) {
  return Bun.spawn([lander, command], { env: { HOME: mac.home, PATH: mac.bin }, stdout: "pipe", stderr: "inherit" });
}

/** Runs `lander doctor`, and gives its exit code and the lines of its output. */
async function doctor(mac: Mac) {
  const doctor = run(mac, "doctor");
  const [output, code] = await Promise.all([doctor.stdout.text(), doctor.exited]);
  return { code, lines: output.trimEnd().split("\n") };
}

/** Starts `lander telemetry`, and waits until it listens on its socket. */
async function startTelemetry(mac: Mac) {
  const telemetry = run(mac, "telemetry");
  const reader = telemetry.stdout.getReader();
  const { value } = await reader.read();
  reader.releaseLock();
  expect(new TextDecoder().decode(value)).toStartWith("Telemetry runs.");
  return {
    async [Symbol.asyncDispose]() {
      telemetry.kill("SIGKILL");
      await telemetry.exited;
    },
  };
}

test("lander doctor exits with 0 when it finds no fault", async () => {
  using mac = fakeMac();
  await using _telemetry = await startTelemetry(mac);
  expect(await doctor(mac)).toEqual({ code: 0, lines: ["Lander finds no fault."] });
}, { timeout: 30_000 });

test("lander doctor gives one line for each fault with the command that repairs it, and exits with 1", async () => {
  using mac = fakeMac();
  const other = join(mac.root, "other");
  mac.write(userConfigFile(mac.home), `[chat]\ncommand = "codex -s read-only"\n\n[[repos]]\npath = "${mac.repo}"\n\n[[repos]]\npath = "${other}"\n`);
  mac.program("gh", scripts.fails);
  mac.program("rex", scripts.fails);
  expect(await doctor(mac)).toEqual({
    code: 1,
    lines: [
      `The program "codex" of chat.command is not on the PATH. Repair: $EDITOR '${userConfigFile(mac.home)}'`,
      "gh is not signed in to github.com. Repair: gh auth login",
      "Rex does not run. Repair: rex server start",
      "Telemetry does not run. Repair: lander telemetry",
      `${other}/.lander.toml does not exist. Repair: $EDITOR '${other}/.lander.toml'`,
    ],
  });
}, { timeout: 30_000 });

test("a bad config.toml is one fault, and the checks that need no config run too", async () => {
  using mac = fakeMac();
  const config = userConfigFile(mac.home);
  mac.write(config, "[chat]\nheight_percent = 120\n");
  expect(await doctor(mac)).toEqual({
    code: 1,
    lines: [
      `${config}: chat.height_percent must be an integer from 10 to 90. Repair: $EDITOR '${config}'`,
      "Telemetry does not run. Repair: lander telemetry",
    ],
  });
}, { timeout: 30_000 });

test("lander doctor changes no file and no row, makes no database, and never runs a harness", async () => {
  using mac = fakeMac();
  expect((await doctor(mac)).code).toBe(1);
  expect(existsSync(join(mac.home, ".local"))).toBe(false);

  await using _telemetry = await startTelemetry(mac);
  const db = openDatabase(mac.database);
  db.run("INSERT INTO repo (name) VALUES ('acme/data')");
  db.close();
  mac.program("gh", scripts.fails);
  mac.write(join(mac.repo, ".lander.toml"), 'rungs = "none"\n');
  const before = snapshot(mac.root, mac.database);
  expect(before.rows.find(({ name }) => name === "repo")?.rows).toEqual([{ id: 1, name: "acme/data" }]);
  expect((await doctor(mac)).code).toBe(1);
  expect(snapshot(mac.root, mac.database)).toEqual(before);
  expect(existsSync(mac.ran)).toBe(false);
}, { timeout: 30_000 });
