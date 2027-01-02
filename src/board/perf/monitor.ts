import type { CliRenderer } from "@opentui/core";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { z } from "zod";
import {
  createPerfAccumulator, DEFAULT_SPAN_THRESHOLD_MS, DEFAULT_STALL_THRESHOLD_MS, DEFAULT_SUMMARY_INTERVAL_MS, perfLog,
} from "../../core/perf/log.ts";
import type { PerfRecord, SpanName } from "../../core/perf/schema.ts";
import { build } from "../../telemetry/process/build.ts";

type Renderer = Pick<CliRenderer, "on" | "off" | "getSchedulerState" | "setGatherStats" | "getStats" | "getNativeStats" | "resetStats" | "lastSceneTimeMs">;
type Options = { renderer: Renderer; databaseFile: string; summaryIntervalMs?: number };
type Context = { mode: () => string; itemCount: () => number };
const droppedFrame = z.object({ bytes: z.int().nonnegative(), limit: z.int().nonnegative() });
export type BoardPerf = ReturnType<typeof boardPerf>;
// 10 ms matches monitorEventLoopDelay resolution with low idle overhead; drift subtracts the expected interval to avoid sub-threshold false positives.
const tickMs = 10;

function loopStats(delay: ReturnType<typeof monitorEventLoopDelay>) {
  const ms = (ns: number) => delay.count && Number.isFinite(ns) ? ns / 1_000_000 : 0;
  return {
    count: delay.count,
    p50_ms: ms(delay.percentile(50)),
    p95_ms: ms(delay.percentile(95)),
    p99_ms: ms(delay.percentile(99)),
    max_ms: ms(delay.max),
    mean_ms: ms(delay.mean),
  };
}

function rendererStats(renderer: Renderer) {
  const stats = renderer.getStats();
  const native = renderer.getNativeStats();
  const finite = (value: number) => Number.isFinite(value) ? value : 0;
  return {
    fps: finite(stats.fps),
    frame_count: stats.frameCount,
    avg_frame_ms: finite(stats.averageFrameTime),
    min_frame_ms: finite(stats.minFrameTime),
    max_frame_ms: finite(stats.maxFrameTime),
    frame_callback_ms: finite(stats.frameCallbackTime),
    last_scene_ms: finite(renderer.lastSceneTimeMs),
    native_frame_count: native.nativeFrameCount,
    native_last_frame_us: finite(native.nativeLastFrameTime),
    native_avg_frame_us: finite(native.nativeAverageFrameTime),
    native_render_us: native.nativeRenderTime === undefined ? undefined : finite(native.nativeRenderTime),
    native_stdout_write_us: native.nativeStdoutWriteTime === undefined ? undefined : finite(native.nativeStdoutWriteTime),
    cells_updated: native.cellsUpdated,
    avg_cells_updated: finite(native.averageCellsUpdated),
  };
}

/** Measures one board until disposal. Only anomalies and window summaries go to disk, and a file error never interrupts the board. */
export function boardPerf({ renderer, databaseFile, summaryIntervalMs = DEFAULT_SUMMARY_INTERVAL_MS }: Options) {
  const log = databaseFile && databaseFile !== ":memory:" ? perfLog(databaseFile) : null;
  const session = { session_id: crypto.randomUUID(), pid: process.pid, build };
  const delay = monitorEventLoopDelay({ resolution: 10 });
  const counts = createPerfAccumulator();
  let context: Context | undefined;
  let disposed = false;
  let windowStart = performance.now();
  let lastTick = windowStart;
  let pendingInput: number | undefined;
  let pendingRepaint = false;
  let idleMs = 0;
  let pendingPalette = 0;
  let parent: { childMs: number } | undefined;
  let outerMs = 0;
  let blocking: { name: SpanName; selfMs: number; context: ReturnType<typeof snapshot> } | undefined;

  const envelope = () => ({ ...session, ts: new Date().toISOString() });
  const snapshot = () => ({ mode: context?.mode() ?? "list", item_count: context?.itemCount() ?? 0 });
  const anomaly = () => ({ ...envelope(), ...snapshot() });
  let anomalies = 0;
  function write(record: PerfRecord) {
    log?.append(record);
    if (record.kind === "summary" || ++anomalies === 50) {
      anomalies = 0;
      log?.trim();
    }
  }

  function recordSpan(span: SpanName, duration: number) {
    counts.recordSpan(span, duration);
    if (duration > DEFAULT_SPAN_THRESHOLD_MS) {
      write({ ...anomaly(), kind: "span", span, duration_ms: duration, threshold_ms: DEFAULT_SPAN_THRESHOLD_MS });
    }
  }

  function repainting() {
    if (!pendingRepaint) return false;
    // A pending resize keeps hasScheduledRender true through intervening frames.
    const state = renderer.getSchedulerState();
    return state.isRendering && !state.hasScheduledRender;
  }

  function frame() {
    if (repainting()) {
      // Native presentation can yield to the stall timer or finish before it runs.
      checkStall();
      pendingRepaint = false;
      // OpenTUI adds the completed frame's sample immediately after emitting "frame".
      queueMicrotask(() => {
        if (disposed) return;
        const duration = renderer.getStats().frameTimes.at(-1);
        if (duration !== undefined) recordSpan("board.repaint", duration);
      });
    }
    if (pendingInput === undefined) return;
    const duration = performance.now() - pendingInput;
    pendingInput = undefined;
    recordSpan("input.to_frame", duration);
  }

  function dropped(event: unknown) {
    const parsed = droppedFrame.safeParse(event);
    if (!parsed.success) return;
    counts.recordFrameDropped();
    write({ ...anomaly(), kind: "frame_dropped", ...parsed.data });
  }

  function checkStall() {
    const now = performance.now();
    const span = blocking;
    const measuredMs = outerMs;
    blocking = undefined;
    outerMs = 0;
    const elapsed = now - lastTick;
    const duration = Math.max(Math.max(0, elapsed - tickMs), measuredMs);
    lastTick = now;
    if (duration > DEFAULT_STALL_THRESHOLD_MS) {
      // A timer cannot run inside synchronous work. Attribute its delay to the largest contributor, not a short read just before the tick.
      const waiting = repainting() ? "board.repaint" : pendingInput !== undefined ? "input.to_frame" : pendingPalette ? "theme.palette" : null;
      const cause = span && span.selfMs >= Math.min(DEFAULT_STALL_THRESHOLD_MS / 2, duration / 4) ? span : undefined;
      counts.recordStall();
      write({ ...envelope(), ...(cause?.context ?? snapshot()), kind: "stall", duration_ms: duration, active_span: cause?.name ?? waiting });
      idleMs = 0;
    } else if (pendingInput !== undefined) {
      // A key with no visual effect must not be charged for the wait until the next scheduled repaint.
      const state = renderer.getSchedulerState();
      idleMs = state.isRendering || state.hasScheduledRender || state.isRunning ? 0 : idleMs + elapsed;
      if (idleMs >= 75) pendingInput = undefined;
    }
  }

  function summary(reason: "periodic" | "exit") {
    checkStall();
    const { spans, stallCount, frameDroppedCount } = counts.flush();
    const { rss, heapUsed } = process.memoryUsage();
    write({
      ...envelope(), kind: "summary", reason, window_ms: lastTick - windowStart, spans,
      stall_count: stallCount, frame_dropped_count: frameDroppedCount,
      event_loop_delay: loopStats(delay), renderer: rendererStats(renderer), memory: { rss, heapUsed },
    });
    if (reason === "periodic") {
      windowStart = lastTick;
      delay.reset();
      renderer.resetStats();
    }
  }

  renderer.setGatherStats(true);
  renderer.on("frame", frame);
  renderer.on("frame:dropped", dropped);
  delay.enable();
  const stallTimer = setInterval(checkStall, tickMs);
  const summaryTimer = setInterval(() => summary("periodic"), summaryIntervalMs);
  const trimTimer = log && setTimeout(log.trim, 5_000);

  return {
    setContext(current: Context) {
      context = current;
    },
    span<T>(name: SpanName, run: () => T): T {
      const outer = parent;
      const current = { childMs: 0 };
      parent = current;
      const start = performance.now();
      try {
        return run();
      } finally {
        const duration = performance.now() - start;
        parent = outer;
        if (outer) outer.childMs += duration;
        else outerMs += duration;
        const selfMs = duration - current.childMs;
        if (!blocking || selfMs > blocking.selfMs) blocking = { name, selfMs, context: snapshot() };
        if (name === "board.repaint") pendingRepaint = true;
        else recordSpan(name, duration);
      }
    },
    async spanAsync<T>(name: "theme.palette", run: () => Promise<T>): Promise<T> {
      pendingPalette++;
      const start = performance.now();
      try {
        return await run();
      } finally {
        pendingPalette--;
        if (!disposed) recordSpan(name, performance.now() - start);
      }
    },
    markInput() {
      pendingInput ??= performance.now();
      idleMs = 0;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      clearInterval(stallTimer);
      clearInterval(summaryTimer);
      if (trimTimer) clearTimeout(trimTimer);
      renderer.off("frame", frame);
      renderer.off("frame:dropped", dropped);
      summary("exit");
      delay.disable();
      renderer.setGatherStats(false);
    },
  };
}
