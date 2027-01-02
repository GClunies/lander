import { expect, test } from "bun:test";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dataFolder, userDatabaseFile } from "../../../src/core/database.ts";
import { createPerfAccumulator, PERF_LOG_LIMIT_BYTES, perfLog } from "../../../src/core/perf/log.ts";
import { perfRecordSchema, spanNames } from "../../../src/core/perf/schema.ts";
import { scratchFolder } from "../../scratch.ts";

const envelope = { ts: "2026-06-01T00:00:00.000Z", session_id: "abc", pid: 12, build: "dev" };
const context = { ...envelope, mode: "list", item_count: 4 };
const stall = { ...context, kind: "stall", active_span: null, duration_ms: 60 } as const;
const span = { ...context, kind: "span", span: "db.reload", duration_ms: 30, threshold_ms: 25 } as const;
const dropped = { ...context, kind: "frame_dropped", bytes: 513, limit: 512 } as const;
const timing = { count: 1, p50_ms: 2, p95_ms: 2, p99_ms: 2, max_ms: 2 };
const summary = {
  ...envelope,
  kind: "summary",
  reason: "exit",
  window_ms: 1000,
  spans: { "memo.states": timing },
  event_loop_delay: { ...timing, mean_ms: 2 },
  stall_count: 1,
  frame_dropped_count: 1,
  renderer: {
    fps: 60, frame_count: 60, avg_frame_ms: 2, min_frame_ms: 1, max_frame_ms: 4, frame_callback_ms: 1, last_scene_ms: 2,
    native_frame_count: 60, native_last_frame_us: 100, native_avg_frame_us: 90, cells_updated: 4, avg_cells_updated: 2.5,
  },
  memory: { rss: 512, heapUsed: 128 },
} as const;

test("the log accepts each record kind and rejects invalid measurements and span names", () => {
  for (const record of [stall, span, dropped, summary]) expect(perfRecordSchema.parse(record)).toEqual(record);
  for (const name of spanNames) expect(perfRecordSchema.parse({ ...stall, active_span: name })).toMatchObject({ active_span: name });
  for (const record of [
    { ...stall, active_span: "other" },
    { ...stall, ts: "today" },
    { ...span, duration_ms: -1 },
    { ...dropped, bytes: 1.5 },
    { ...summary, spans: { other: timing } },
    { ...summary, renderer: { ...summary.renderer, fps: Infinity } },
  ]) expect(perfRecordSchema.safeParse(record).success).toBe(false);
});

test("the board appends one line per record beside the database, creating the data folder", () => {
  const home = scratchFolder("perf-");
  const log = perfLog(userDatabaseFile(home));
  expect(log.path).toBe(join(dataFolder(home), "board-perf.jsonl"));
  log.append(stall);
  log.append(span);
  expect(readFileSync(log.path, "utf8")).toBe(`${JSON.stringify(stall)}\n${JSON.stringify(span)}\n`);
});

test("trim leaves a missing log or a log at the limit alone, then keeps only complete recent lines in place", () => {
  const { path, append, trim } = perfLog(join(scratchFolder("perf-"), "lander.db"));
  trim();
  expect(existsSync(path)).toBe(false);
  const line = `${JSON.stringify(span).padEnd(999)}\n`;
  const full = line.repeat(PERF_LOG_LIMIT_BYTES / line.length);
  writeFileSync(path, full);
  expect(statSync(path).size).toBe(1_000_000);
  trim();
  expect(readFileSync(path, "utf8")).toBe(full);
  const inode = statSync(path).ino;
  append(dropped);
  trim();
  expect(statSync(path).ino).toBe(inode);
  expect(statSync(path).size).toBeLessThanOrEqual(500_000);
  const records = readFileSync(path, "utf8").trimEnd().split("\n").map((row) => JSON.parse(row));
  expect(records).toHaveLength(500);
  expect(records.at(-1)).toEqual(dropped);
});

test("flush reports nearest ranks per span, counts anomalies and starts an empty window", () => {
  const acc = createPerfAccumulator();
  for (let i = 4096; i > 0; i--) acc.recordSpan("db.reload", i);
  acc.recordSpan("memo.items", 1.23456);
  acc.recordFrameDropped();
  acc.recordStall();
  acc.recordStall();
  expect(acc.flush()).toEqual({
    spans: {
      "db.reload": { count: 4096, p50_ms: 2048, p95_ms: 3892, p99_ms: 4056, max_ms: 4096 },
      "memo.items": { count: 1, p50_ms: 1.23456, p95_ms: 1.23456, p99_ms: 1.23456, max_ms: 1.23456 },
    },
    stallCount: 2,
    frameDroppedCount: 1,
  });
  expect(acc.flush()).toEqual({ spans: {}, stallCount: 0, frameDroppedCount: 0 });
});

test("a long window samples both early and late spans deterministically but counts every span and keeps the exact maximum", () => {
  const acc = createPerfAccumulator();
  function window() {
    acc.recordSpan("memo.detail", 200_000);
    for (let i = 1; i < 100_000; i++) acc.recordSpan("memo.detail", i);
    return acc.flush().spans["memo.detail"];
  }
  const sample = window();
  expect(sample).toEqual(window());
  expect(sample?.count).toBe(100_000);
  expect(sample?.max_ms).toBe(200_000);
  expect(sample?.p50_ms).toBeGreaterThan(45_000);
  expect(sample?.p50_ms).toBeLessThan(55_000);
  expect(sample?.p99_ms).toBeGreaterThan(97_000);
});
