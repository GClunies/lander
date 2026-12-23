import { expect, test } from "bun:test";

const stopModule = `${import.meta.dir}/../../../src/telemetry/process/stop.ts`;

/**
 * A process that waits for a stop signal with `exitOnStop` and the limit. Its stop prints "stops" and ends after `ends` milliseconds, or
 * never. `line` reads the next line of its output, and the first line is "ready".
 */
async function stoppable(ends: number | "never", limit: number) {
  const stop = ends === "never" ? "new Promise(() => {})" : `Bun.sleep(${ends})`;
  const script = `
    import { exitOnStop } from ${JSON.stringify(stopModule)};
    exitOnStop(() => (console.log("stops"), ${stop}), ${limit});
    setInterval(() => undefined, 1000);
    console.log("ready");
  `;
  const child = Bun.spawn([process.execPath, "-e", script], { stdout: "pipe", stderr: "inherit" });
  const reader = child.stdout.getReader();
  const line = async () => new TextDecoder().decode((await reader.read()).value).trim();
  expect(await line()).toBe("ready");
  return { child, line };
}

test.each(["SIGTERM", "SIGINT"] as const)("on %s, the process waits until its stop ends, and exits with 0", async (signal) => {
  const { child, line } = await stoppable(300, 10_000);
  const sent = Date.now();
  child.kill(signal);
  expect(await line()).toBe("stops");
  expect(await child.exited).toBe(0);
  expect(Date.now() - sent).toBeGreaterThanOrEqual(300);
});

test("a second signal during the stop exits with 1 at once", async () => {
  const { child, line } = await stoppable("never", 60_000);
  child.kill("SIGTERM");
  expect(await line()).toBe("stops");
  const sent = Date.now();
  child.kill("SIGINT");
  expect(await child.exited).toBe(1);
  expect(Date.now() - sent).toBeLessThan(5_000);
});

test("a stop that does not end before the limit exits with 1 at the limit", async () => {
  const { child, line } = await stoppable("never", 200);
  const sent = Date.now();
  child.kill("SIGTERM");
  expect(await line()).toBe("stops");
  expect(await child.exited).toBe(1);
  expect(Date.now() - sent).toBeGreaterThanOrEqual(200);
});
