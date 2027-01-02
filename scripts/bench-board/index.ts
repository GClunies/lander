import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { benchmarkReportSchema, formatCompareTable, formatReportTable, parseCliArgs } from "./metrics.ts";
import { type BenchmarkReport, SCALES, SCENARIOS, SCHEMA_VERSION } from "./types.ts";

async function main() {
  const options = parseCliArgs(process.argv.slice(2));
  if (options.help) {
    console.log(`bun run bench:board [--scale ${SCALES.join("|")}|all] [--scenario <name>] [--out <file>] [--compare <baseline>]
Scenarios: ${SCENARIOS.join(", ")}, all. Repeat --scenario or separate names with commas.
Defaults: all scenarios at the small scale, or the scales in the baseline.`);
    return;
  }
  const baseline = options.compare === undefined ? undefined : benchmarkReportSchema.parse(await Bun.file(options.compare).json());
  const scales = options.scale === "all" ? SCALES : options.scale ? [options.scale] : baseline?.scales.map(({ scale }) => scale) ?? ["small" as const];
  const git = Bun.spawnSync(["git", "rev-parse", "--short", "HEAD"]);
  if (!git.success) throw new Error(git.stderr.toString());
  const scratch = join(tmpdir(), `lander-bench-${process.pid}-${crypto.randomUUID()}`);
  mkdirSync(scratch);
  const cleanup = () => rmSync(scratch, { recursive: true, force: true });
  process.on("exit", cleanup);
  process.once("SIGINT", () => process.exit(130));
  process.once("SIGTERM", () => process.exit(143));
  try {
    process.env.XDG_DATA_HOME = join(scratch, "xdg-data");
    const { runScale, terminal } = await import("./scenarios.tsx");
    const report: BenchmarkReport = {
      schemaVersion: SCHEMA_VERSION,
      gitSha: git.stdout.toString().trim(),
      bunVersion: Bun.version,
      timestamp: new Date().toISOString(),
      terminal,
      scales: [],
    };
    for (const scale of scales) report.scales.push(await runScale(join(scratch, scale), scale, options.scenarios));
    console.log(formatReportTable(report));
    if (options.out !== undefined) {
      mkdirSync(dirname(options.out), { recursive: true });
      await Bun.write(options.out, `${JSON.stringify(report, null, 2)}\n`);
    }
    if (baseline) console.log(formatCompareTable(baseline, report));
  } finally {
    process.off("exit", cleanup);
    cleanup();
  }
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
