import { parseArgs } from "node:util";
import { z } from "zod";
import { SCALES, SCENARIOS, SCHEMA_VERSION, type BenchmarkReport, type CliOptions, type LatencyStats, type ScenarioResult } from "./types.ts";

const count = z.int().nonnegative();
const duration = z.number().nonnegative();
const scenarioName = z.enum(SCENARIOS);
const scenarioResult = z.object({
  scenario: scenarioName,
  warmupSteps: count,
  measuredSteps: z.int().positive(),
  totalDurationMs: duration,
  frameCount: count,
  latency: z.object({
    samples: z.int().positive(),
    p50Ms: duration,
    p95Ms: duration,
    p99Ms: duration,
    maxMs: duration,
    meanMs: duration,
  }),
  nativeStats: z.object({
    nativeFrameCount: count,
    nativeLastFrameTimeMs: duration,
    nativeAverageFrameTimeMs: duration,
    cellsUpdated: count,
    averageCellsUpdated: z.number().nonnegative(),
    lastSceneTimeMs: duration,
    nativeRenderTimeMs: duration.optional(),
    nativeStdoutWriteTimeMs: duration.optional(),
  }),
  startRssBytes: count,
  peakRssBytes: count,
  externalCommits: count.optional(),
});

const scaleReport = z.object({
  scale: z.enum(SCALES),
  counts: z.object({
    repos: count,
    projects: count,
    issues: count,
    pullRequests: count,
    checkRuns: count,
    comments: count,
    agents: count,
    signals: count,
    reviewCandidates: count,
    backgroundCommits: z.boolean(),
  }),
  setupMs: duration,
  initialRenderMs: duration,
  scenarios: z.array(scenarioResult).min(1),
  peakRssBytes: count,
});

/** The file written by --out and read by --compare. */
export const benchmarkReportSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  gitSha: z.string().min(1),
  bunVersion: z.string().min(1),
  timestamp: z.iso.datetime(),
  terminal: z.object({ width: z.int().positive(), height: z.int().positive() }),
  scales: z.array(scaleReport).min(1),
});

/** Interpolate between adjacent sorted samples in milliseconds. An empty window has no percentiles. */
export function computeLatencyStats(samples: readonly number[]): LatencyStats {
  if (!samples.length) throw new Error("Expected at least one latency sample.");
  const sorted = samples.toSorted((a, b) => a - b);
  const round = (ms: number) => Math.round(ms * 1000) / 1000;
  function percentile(p: number) {
    const index = (sorted.length - 1) * p / 100;
    const low = sorted[Math.floor(index)]!;
    const high = sorted[Math.ceil(index)]!;
    return round(low + (high - low) * (index - Math.floor(index)));
  }
  return {
    samples: samples.length,
    p50Ms: percentile(50),
    p95Ms: percentile(95),
    p99Ms: percentile(99),
    maxMs: percentile(100),
    meanMs: round(samples.reduce((sum, ms) => sum + ms, 0) / samples.length),
  };
}

/** Select each requested scenario once, defaulting to all. Throw on invalid flags or values. */
export function parseCliArgs(argv: readonly string[]): CliOptions {
  const { values } = parseArgs({
    args: argv.slice(argv[0] === "--" ? 1 : 0),
    options: {
      scale: { type: "string", multiple: true },
      scenario: { type: "string", multiple: true },
      out: { type: "string" },
      compare: { type: "string" },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  const options: CliOptions = { help: values.help, scenarios: [] };
  for (const name of values.scale ?? []) {
    const scale = z.enum([...SCALES, "all"]).safeParse(name);
    if (!scale.success) throw new Error(`Invalid --scale '${name}'. Choose ${SCALES.join(", ")} or all.`);
    options.scale = scale.data;
  }
  for (const name of ["out", "compare"] as const) {
    const path = values[name];
    if (path === "") throw new Error(`Expected a path after --${name}.`);
    if (path !== undefined) options[name] = path;
  }
  const names = (values.scenario ?? ["all"]).flatMap((value) => value.split(",").map((part) => part.trim()));
  for (const name of names) {
    if (name === "all") continue;
    const scenario = scenarioName.safeParse(name);
    if (!scenario.success) throw new Error(`Invalid --scenario '${name}'. Choose ${SCENARIOS.join(", ")} or all.`);
    if (!options.scenarios.includes(scenario.data)) options.scenarios.push(scenario.data);
  }
  if (names.includes("all")) options.scenarios = [...SCENARIOS];
  return options;
}

function table(header: string[], rows: string[][]): string {
  const widths = header.map((title, i) => Math.max(title.length, ...rows.map((row) => row[i]!.length)));
  return [header, ...rows].map((row) => row.map((cell, i) => cell.padEnd(widths[i]!)).join("  ").trimEnd()).join("\n");
}

const bytesPerMb = 1024 * 1024;

/** Show the run environment and one row per measurement window, with latency in milliseconds. */
export function formatReportTable(report: BenchmarkReport): string {
  const { gitSha, bunVersion, timestamp, terminal } = report;
  return [
    `Git ${gitSha}  Bun ${bunVersion}  ${timestamp}  Terminal ${terminal.width}x${terminal.height}`,
    ...report.scales.map(({ scale, scenarios }) => {
      const rows = scenarios.map(({ scenario, measuredSteps, latency, frameCount, nativeStats, peakRssBytes }) => [
        scenario, String(measuredSteps), ...[latency.p50Ms, latency.p95Ms, latency.p99Ms, latency.maxMs].map((ms) => ms.toFixed(3)),
        String(frameCount), nativeStats.nativeAverageFrameTimeMs.toFixed(3), (peakRssBytes / bytesPerMb).toFixed(1),
      ]);
      return `${scale}\n${table(["Scenario", "Steps", "p50 ms", "p95 ms", "p99 ms", "max ms", "Frames", "Native avg ms", "Peak RSS MB"], rows)}`;
    }),
  ].join("\n\n");
}

function byScenario(report: BenchmarkReport) {
  const entries = new Map<string, ScenarioResult>();
  for (const { scale, scenarios } of report.scales) {
    for (const result of scenarios) entries.set(`${scale} / ${result.scenario}`, result);
  }
  return entries;
}

function verdict(before: number, after: number) {
  // Compare integer microseconds so a change exactly on either threshold stays unchanged.
  const baseline = Math.round(before * 1000);
  const delta = Math.round(after * 1000) - baseline;
  if (Math.abs(delta) <= Math.max(500, baseline / 10)) return "UNCHANGED";
  return delta > 0 ? "REGRESSION" : "IMPROVED";
}

function deltaRow(label: string, before: number, after: number) {
  const delta = after - before;
  const sign = delta >= 0 ? "+" : "";
  const percent = before === 0 ? "n/a" : `${sign}${(100 * delta / before).toFixed(1)}%`;
  return [label, before.toFixed(3), after.toFixed(3), `${sign}${delta.toFixed(3)}`, percent];
}

/** Compare matching windows by p95 and list windows missing from either run. */
export function formatCompareTable(baseline: BenchmarkReport, current: BenchmarkReport): string {
  const before = byScenario(baseline);
  const after = byScenario(current);
  const sections = [`Delta: ${baseline.gitSha} -> ${current.gitSha} (p95 change over 10% and 0.5 ms)`];
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    const a = before.get(key);
    const b = after.get(key);
    if (!a || !b) {
      sections.push(`${key}: only in ${a ? "baseline" : "current"}`);
      continue;
    }
    const rows = [
      deltaRow("p50 ms", a.latency.p50Ms, b.latency.p50Ms),
      deltaRow("p95 ms", a.latency.p95Ms, b.latency.p95Ms),
      deltaRow("p99 ms", a.latency.p99Ms, b.latency.p99Ms),
      deltaRow("max ms", a.latency.maxMs, b.latency.maxMs),
      deltaRow("Peak RSS MB", a.peakRssBytes / bytesPerMb, b.peakRssBytes / bytesPerMb),
    ];
    sections.push(`${key}: ${verdict(a.latency.p95Ms, b.latency.p95Ms)}\n${table(["Metric", "Baseline", "Current", "Delta", "Delta %"], rows)}`);
  }
  return sections.join("\n\n");
}
