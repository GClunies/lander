import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { percentile } from "../metrics/measure.ts";
import type { PerfRecord, SpanName } from "./schema.ts";

export const PERF_LOG_LIMIT_BYTES = 1_000_000;
export const DEFAULT_STALL_THRESHOLD_MS = 50;
export const DEFAULT_SPAN_THRESHOLD_MS = 25;
export const DEFAULT_SUMMARY_INTERVAL_MS = 5 * 60 * 1_000;

/** Above the byte limit, keep recent whole lines in place. */
function trimPerfLog(logFile: string) {
  const size = statSync(logFile, { throwIfNoEntry: false })?.size ?? 0;
  if (size <= PERF_LOG_LIMIT_BYTES) return;
  const tail = readFileSync(logFile).subarray(size - PERF_LOG_LIMIT_BYTES / 2);
  writeFileSync(logFile, tail.subarray(tail.indexOf("\n") + 1));
}

/** A best-effort JSONL log beside the database. No file is opened until the first write or trim. */
export function perfLog(databaseFile: string) {
  const path = join(dirname(databaseFile), "board-perf.jsonl");
  return {
    path,
    append(record: PerfRecord) {
      try {
        mkdirSync(dirname(path), { recursive: true });
        appendFileSync(path, `${JSON.stringify(record)}\n`);
      } catch {
        // A full or read-only disk must not stop the board.
      }
    },
    trim() {
      try {
        trimPerfLog(path);
      } catch {
        // Keep running even when the old log cannot be read or rewritten.
      }
    },
  };
}

const sampleLimit = 4_096;
const modulus = 2_147_483_647;
type Bucket = { count: number; max: number; samples: number[]; seed: number };
type Spans = Extract<PerfRecord, { kind: "summary" }>["spans"];

function sample(bucket: Bucket, durationMs: number): void {
  bucket.count++;
  bucket.max = Math.max(bucket.max, durationMs);
  if (bucket.count <= sampleLimit) {
    bucket.samples.push(durationMs);
    return;
  }
  // Reservoir sampling with a fixed Park-Miller sequence makes each window reproducible.
  bucket.seed = (bucket.seed * 48_271) % modulus;
  const index = Math.floor((bucket.seed / modulus) * bucket.count);
  if (index < sampleLimit) bucket.samples[index] = durationMs;
}

function summarize({ count, max, samples }: Bucket) {
  const rank = (p: number) => percentile(samples, p) ?? 0;
  return { count, max_ms: max, p50_ms: rank(50), p95_ms: rank(95), p99_ms: rank(99) };
}

/** Records durations in milliseconds and anomaly counts. Flush returns the window and starts an empty one. */
export function createPerfAccumulator() {
  const buckets = new Map<SpanName, Bucket>();
  let stallCount = 0;
  let frameDroppedCount = 0;
  return {
    recordSpan(name: SpanName, durationMs: number) {
      let bucket = buckets.get(name);
      if (!bucket) {
        bucket = { count: 0, max: 0, samples: [], seed: 1 };
        buckets.set(name, bucket);
      }
      sample(bucket, durationMs);
    },
    recordStall() {
      stallCount++;
    },
    recordFrameDropped() {
      frameDroppedCount++;
    },
    flush() {
      const spans: Spans = {};
      for (const [name, bucket] of buckets) spans[name] = summarize(bucket);
      const result = { spans, stallCount, frameDroppedCount };
      buckets.clear();
      stallCount = 0;
      frameDroppedCount = 0;
      return result;
    },
  };
}
