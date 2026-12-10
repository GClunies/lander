import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";

const lander = join(import.meta.dir, "..", "..", "dist", "lander");
const homes: string[] = [];

afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

/** Starts `lander telemetry` from the built binary with its own home folder, and gives its first line of output. */
async function start(home: string) {
  const telemetry = Bun.spawn([lander, "telemetry"], { env: { ...process.env, HOME: home }, stdout: "pipe", stderr: "inherit" });
  const reader = telemetry.stdout.getReader();
  const { value } = await reader.read();
  reader.releaseLock();
  return { telemetry, line: new TextDecoder().decode(value).trim() };
}

test("lander telemetry runs one process, and a second start says that telemetry runs", async () => {
  // A short folder, because the path of a Unix socket has at most 104 bytes on macOS.
  const home = mkdtempSync("/tmp/lander-");
  homes.push(home);
  const first = await start(home);
  try {
    expect(first.line).toBe("Telemetry runs. It polls GitHub and Linear every 60 seconds.");
    const second = await start(home);
    expect(second.line).toBe("Telemetry runs already.");
    expect(await second.telemetry.exited).toBe(0);
  } finally {
    first.telemetry.kill("SIGKILL");
    await first.telemetry.exited;
  }
  const third = await start(home);
  third.telemetry.kill("SIGKILL");
  expect(third.line).toBe("Telemetry runs. It polls GitHub and Linear every 60 seconds.");
}, { timeout: 20_000 });
