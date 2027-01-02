import { expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { benchmarkReportSchema, computeLatencyStats, formatCompareTable, parseCliArgs } from "../../scripts/bench-board/metrics.ts";
import { scratchFolder } from "../scratch.ts";

test("board latency percentiles interpolate between sorted measurements", () => {
  expect(computeLatencyStats([10, 0, 5])).toEqual({ samples: 3, p50Ms: 5, p95Ms: 9.5, p99Ms: 9.9, maxMs: 10, meanMs: 5 });
  expect(() => computeLatencyStats([])).toThrow();
});

test("board benchmark flags select distinct scenarios and reject typos", () => {
  const options = parseCliArgs(["--scale", "heavy", "--scenario", "db_reload,filter_type", "--scenario", "db_reload"]);
  expect(options.scale).toBe("heavy");
  expect(options.scenarios).toEqual(["db_reload", "filter_type"]);
  expect(() => parseCliArgs(["--scale", "huge"])).toThrow("--scale");
  expect(() => parseCliArgs(["--scenario", "scroll"])).toThrow("--scenario");
  expect(() => parseCliArgs(["--other"])).toThrow();
});

test("the board benchmark measures scrolling, compares a saved report and removes its scratch files", async () => {
  const folder = scratchFolder("bench-smoke-");
  const path = join(folder, "report.json");
  const run = (flag: string) => Bun.spawnSync({
    cmd: [process.execPath, "run", "bench:board", "--", "--scale", "small", "--scenario", "scroll_rapid,scroll_under_writes", flag, path],
    env: { ...process.env, TMPDIR: folder },
  });
  const first = run("--out");
  expect(first.exitCode, first.stderr.toString()).toBe(0);
  const report = benchmarkReportSchema.parse(await Bun.file(path).json());
  expect(report.schemaVersion).toBe(1);
  expect(report.gitSha).toMatch(/^[0-9a-f]+$/);
  expect(report.bunVersion).toBe(Bun.version);
  expect(Date.parse(report.timestamp)).toBeFinite();
  expect(report.scales).toHaveLength(1);
  const [scale] = report.scales;
  expect(scale?.scale).toBe("small");
  expect(scale?.counts.issues).toBe(10);
  expect(scale?.scenarios).toHaveLength(2);
  const writes = scale?.scenarios[1];
  if (!writes) throw new Error("No measurements under concurrent writes");
  expect(writes.scenario).toBe("scroll_under_writes");
  expect(writes.externalCommits).toBeGreaterThan(0);
  expect(writes.latency.samples).toBe(100);
  expect(writes.frameCount).toBeGreaterThan(writes.measuredSteps);
  const scroll = scale?.scenarios[0];
  if (!scroll) throw new Error("No scrolling measurements");
  expect(scroll.scenario).toBe("scroll_rapid");
  expect(scroll.measuredSteps).toBe(100);
  expect(scroll.latency.samples).toBe(100);
  const { p50Ms, p95Ms, p99Ms, maxMs } = scroll.latency;
  expect(p50Ms).toBeGreaterThanOrEqual(0);
  expect(p95Ms).toBeGreaterThanOrEqual(p50Ms);
  expect(p99Ms).toBeGreaterThanOrEqual(p95Ms);
  expect(maxMs).toBeFinite();
  expect(maxMs).toBeGreaterThanOrEqual(p99Ms);
  expect(scroll.frameCount).toBe(100);
  expect(scroll.nativeStats.nativeFrameCount).toBe(100);
  expect(scroll.peakRssBytes).toBeGreaterThan(0);
  const second = run("--compare");
  expect(second.exitCode, second.stderr.toString()).toBe(0);
  expect(second.stdout.toString()).toMatch(/delta[\s\S]*scroll_rapid/i);
  expect(readdirSync(folder)).toEqual(["report.json"]);

  const slower = structuredClone(report);
  slower.scales[0]!.scenarios[0]!.latency.p95Ms = 2 * p95Ms + 1;
  expect(formatCompareTable(report, slower)).toContain("REGRESSION");
  expect(formatCompareTable(slower, report)).toContain("IMPROVED");
  expect(formatCompareTable(report, report)).toContain("UNCHANGED");
}, 20_000);
