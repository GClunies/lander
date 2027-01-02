import type { z } from "zod";
import type { benchmarkReportSchema } from "./metrics.ts";

export const SCHEMA_VERSION = 1;
export const SCALES = ["small", "heavy", "stress"] as const;
export const SCENARIOS = ["scroll_rapid", "filter_type", "detail_toggle", "db_reload", "scroll_under_writes"] as const;

export type ScaleName = (typeof SCALES)[number];
export type ScenarioName = (typeof SCENARIOS)[number];
export type BenchmarkReport = z.infer<typeof benchmarkReportSchema>;
export type ScaleReport = BenchmarkReport["scales"][number];
export type SeedCounts = ScaleReport["counts"];
export type ScenarioResult = ScaleReport["scenarios"][number];
export type LatencyStats = ScenarioResult["latency"];
export type NativeRenderSummary = ScenarioResult["nativeStats"];

export type CliOptions = {
  scale?: ScaleName | "all";
  scenarios: ScenarioName[];
  out?: string;
  compare?: string;
  help: boolean;
};
