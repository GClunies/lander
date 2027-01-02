import { expect, test } from "bun:test";
import { createTestRenderer } from "@opentui/core/testing";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { boardPerf } from "../../src/board/perf/monitor.ts";
import { perfRecordSchema } from "../../src/core/perf/schema.ts";
import { scratchFolder } from "../scratch.ts";

async function session(summaryIntervalMs = 300_000) {
  const folder = scratchFolder("lander-perf-");
  const file = join(folder, "board-perf.jsonl");
  const setup = await createTestRenderer({ width: 20, height: 5 });
  const { renderer } = setup;
  const listeners = () => [renderer.listenerCount("frame"), renderer.listenerCount("frame:dropped")];
  const before = listeners();
  const perf = boardPerf({ renderer, databaseFile: join(folder, "lander.db"), summaryIntervalMs });
  const records = () => readFileSync(file, "utf8").trimEnd().split("\n").map((line) => perfRecordSchema.parse(JSON.parse(line)));
  return { perf, file, setup, renderer, listeners, before, records, async [Symbol.asyncDispose]() {
    perf.dispose();
    await setup.dispose();
  } };
}

test("a stall names the blocking child, while slow spans include child time and the summary counts fast spans too", async () => {
  await using run = await session();
  const { perf } = run;
  let mode = "filter";
  let count = 23;
  perf.setContext({ mode: () => mode, itemCount: () => count });
  expect(perf.span("db.reload", () => 42)).toBe(42);
  expect(existsSync(run.file)).toBe(false);
  perf.span("memo.states", () => {
    perf.span("memo.items", () => Bun.sleepSync(39));
    mode = "list";
    count = 42;
    Bun.sleepSync(20);
  });
  await Bun.sleep(40);
  perf.dispose();
  const records = run.records();
  expect(records.filter((r) => r.kind === "span").map((r) => r.span)).toEqual(["memo.items", "memo.states"]);
  expect(records.find((r) => r.kind === "stall")).toMatchObject({ active_span: "memo.items", mode: "filter", item_count: 23 });
  expect(records.at(-1)).toMatchObject({ reason: "exit", stall_count: 1, spans: { "db.reload": { count: 1 } } });
});

test("stall detection counts a continuous turn across boundaries and ignores sub-threshold pauses after idle", async () => {
  await using run = await session();
  const block = (ms: number) => {
    const until = performance.now() + ms;
    while (performance.now() < until) { /* Keep the main thread busy for the specified interval. */ }
  };
  run.perf.span("db.reload", () => block(28));
  block(35);
  await Bun.sleep(30);
  run.perf.span("memo.items", () => block(26));
  run.perf.span("memo.states", () => block(26));
  await Bun.sleep(30);
  block(45);
  await Bun.sleep(21);
  block(48);
  await Bun.sleep(30);
  run.perf.dispose();
  const stalls = run.records().filter((r) => r.kind === "stall");
  expect(stalls).toHaveLength(2);
  expect(stalls[0]?.active_span).toBe("db.reload");
  expect(stalls[1]?.active_span).toMatch(/^memo\.(items|states)$/);
});

test("idle stalls have no span, and palette waits cover both resolution and rejection", async () => {
  await using run = await session();
  const { perf } = run;
  Bun.sleepSync(68);
  await Bun.sleep(40);
  const pending = perf.spanAsync("theme.palette", async () => {
    Bun.sleepSync(95);
    await Bun.sleep(40);
    return 7;
  });
  expect(await pending).toBe(7);
  await expect(perf.spanAsync("theme.palette", async () => { throw new Error("failed"); })).rejects.toThrow("failed");
  perf.dispose();
  const records = run.records();
  expect(records.filter((r) => r.kind === "stall").map((r) => r.active_span)).toEqual([null, "theme.palette"]);
  expect(records.find((r) => r.kind === "span")).toMatchObject({ span: "theme.palette", threshold_ms: 25 });
  expect(records.at(-1)).toMatchObject({ spans: { "theme.palette": { count: 2 } } });
});

test("a frame measures from the first input, forgets idle input, and counts only valid dropped frames", async () => {
  await using run = await session();
  const { perf, renderer } = run;
  perf.markInput();
  Bun.sleepSync(32);
  perf.markInput();
  await run.setup.renderOnce();
  perf.markInput();
  await Bun.sleep(150);
  await run.setup.renderOnce();
  renderer.setFrameCallback(async () => { await Bun.sleep(120); });
  perf.markInput();
  await run.setup.renderOnce();
  renderer.emit("frame:dropped", { bytes: -1, limit: 100 });
  renderer.emit("frame:dropped", { bytes: 120, limit: 100, content: "not logged" });
  perf.dispose();
  const records = run.records();
  const inputs = records.filter((r) => r.kind === "span");
  expect(inputs.map((r) => r.span)).toEqual(["input.to_frame", "input.to_frame"]);
  expect(inputs[1]?.threshold_ms).toBe(25);
  expect(inputs[1]?.duration_ms).toBeGreaterThanOrEqual(120);
  expect(records.find((r) => r.kind === "frame_dropped")).toMatchObject({ bytes: 120, limit: 100 });
  expect(readFileSync(run.file, "utf8")).not.toContain("not logged");
  expect(records.at(-1)).toMatchObject({ frame_dropped_count: 1, spans: { "input.to_frame": { count: 2 } } });
});

test("a repaint measures the draw once, excluding resize debounce and intervening frames", async () => {
  await using run = await session();
  const { renderer, perf } = run;
  await run.setup.flush();
  await renderer.idle();
  const repaint = () => perf.span("board.repaint", () => {
    renderer.requestResize(20, 6);
    renderer.requestResize(20, 5);
  });
  repaint();
  await renderer.idle();
  let draws = 0;
  renderer.addPostProcessFn(() => {
    if (++draws === 2) Bun.sleepSync(65);
  });
  repaint();
  renderer.requestRender();
  await renderer.idle();
  perf.dispose();
  const records = run.records();
  expect(draws).toBe(2);
  const slow = records.filter((r) => r.kind === "span");
  expect(slow.map((r) => r.span)).toEqual(["board.repaint"]);
  expect(slow[0]?.duration_ms).toBeGreaterThanOrEqual(65);
  expect(records.filter((r) => r.kind === "stall")).toMatchObject([{ active_span: "board.repaint" }]);
  expect(records.at(-1)).toMatchObject({ spans: { "board.repaint": { count: 2, max_ms: slow[0]?.duration_ms } } });
});

test("periodic summaries start a fresh window, and disposal stops events and writes one exit summary", async () => {
  await using run = await session(100);
  run.perf.span("db.reload", () => 1);
  await run.setup.renderOnce();
  await Bun.sleep(140);
  run.perf.dispose();
  run.perf.dispose();
  expect(run.listeners()).toEqual(run.before);
  await Bun.sleep(110);
  const summaries = run.records().filter((r) => r.kind === "summary");
  expect(summaries[0]).toMatchObject({ reason: "periodic", spans: { "db.reload": { count: 1 } } });
  expect(summaries[0]?.event_loop_delay.count).toBeGreaterThan(0);
  expect(summaries[0]?.renderer.frame_count).toBeGreaterThan(0);
  expect(summaries[0]?.memory.rss).toBeGreaterThan(0);
  expect(summaries.slice(1)).toMatchObject([{ reason: "exit", spans: {} }]);
});

test("an oversized log is untouched on startup, then trimmed on exit", async () => {
  const folder = scratchFolder("lander-trim-");
  const file = join(folder, "board-perf.jsonl");
  writeFileSync(file, "{}\n".repeat(350_000));
  await using setup = await createTestRenderer({});
  const perf = boardPerf({ renderer: setup.renderer, databaseFile: join(folder, "lander.db") });
  expect(statSync(file).size).toBe(1_050_000);
  perf.dispose();
  expect(statSync(file).size).toBeLessThanOrEqual(500_000);
});
