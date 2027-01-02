import { z } from "zod";

export const spanNames = [
  "db.reload",
  "db.data_version",
  "memo.items",
  "memo.states",
  "memo.column_widths",
  "memo.detail",
  "input.to_frame",
  "board.repaint",
  "theme.palette",
] as const;

const spanNameSchema = z.enum(spanNames);
export type SpanName = z.infer<typeof spanNameSchema>;

const count = z.number().int().nonnegative();
const measure = z.number().nonnegative();
const envelope = z.object({
  ts: z.iso.datetime(),
  session_id: z.string().min(1),
  pid: z.number().int().positive(),
  build: z.string().min(1),
});
const anomaly = envelope.extend({ mode: z.string().min(1), item_count: count });
const spanSummarySchema = z.object({
  count,
  p50_ms: measure,
  p95_ms: measure,
  p99_ms: measure,
  max_ms: measure,
});
const rendererStatsSummarySchema = z.object({
  fps: measure,
  frame_count: count,
  avg_frame_ms: measure,
  min_frame_ms: measure,
  max_frame_ms: measure,
  frame_callback_ms: measure,
  last_scene_ms: measure,
  native_frame_count: count,
  native_last_frame_us: measure,
  native_avg_frame_us: measure,
  native_render_us: measure.optional(),
  native_stdout_write_us: measure.optional(),
  cells_updated: count,
  avg_cells_updated: measure,
});

/** One line of the board performance log. A summary lists only spans seen during its window. */
export const perfRecordSchema = z.discriminatedUnion("kind", [
  anomaly.extend({ kind: z.literal("stall"), duration_ms: measure, active_span: spanNameSchema.nullable() }),
  anomaly.extend({ kind: z.literal("span"), span: spanNameSchema, duration_ms: measure, threshold_ms: measure }),
  anomaly.extend({ kind: z.literal("frame_dropped"), bytes: count, limit: count }),
  envelope.extend({
    kind: z.literal("summary"),
    reason: z.enum(["periodic", "exit"]),
    window_ms: measure,
    spans: z.partialRecord(spanNameSchema, spanSummarySchema),
    event_loop_delay: spanSummarySchema.extend({ mean_ms: measure }),
    stall_count: count,
    frame_dropped_count: count,
    renderer: rendererStatsSummarySchema,
    memory: z.object({ rss: count, heapUsed: count }),
  }),
]);
export type PerfRecord = z.infer<typeof perfRecordSchema>;
