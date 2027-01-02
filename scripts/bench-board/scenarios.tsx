import { testRender } from "@opentui/solid";
import { join } from "node:path";
import { Board, boardRenderer } from "../../src/board/board.tsx";
import { loadConfig } from "../../src/core/config/load.ts";
import { connectDatabase, openUserDatabase } from "../../src/core/database.ts";
import type { HarnessAdapter, Status } from "../../src/harness/contract.ts";
import type { Control } from "../../src/telemetry/agent.ts";
import { scrollTag, startConcurrentWriter } from "./background.ts";
import { computeLatencyStats } from "./metrics.ts";
import { seedScaleHome } from "./seed.ts";
import type { NativeRenderSummary, ScaleName, ScaleReport, ScenarioName, ScenarioResult } from "./types.ts";

export const terminal = { width: 100, height: 30 };
type Setup = Awaited<ReturnType<typeof testRender>>;
type Seed = Awaited<ReturnType<typeof seedScaleHome>>;

function unexpected(): never {
  throw new Error("The benchmark cannot contact a harness or GitHub.");
}

const adapter: HarnessAdapter = {
  start: unexpected,
  resume: unexpected,
  deliver: unexpected,
  subagents: () => ({ subagents: false }),
  status() {
    const end = Promise.withResolvers<IteratorResult<Status>>();
    let first = true;
    return {
      [Symbol.asyncIterator]() {
        return {
          async next(): Promise<IteratorResult<Status>> {
            if (!first) return end.promise;
            first = false;
            return { done: false, value: { kind: "idle" } };
          },
          return() {
            end.resolve({ done: true, value: undefined });
            return end.promise;
          },
        };
      },
    };
  },
};

async function waitForText(setup: Setup, text: string) {
  for (const deadline = performance.now() + 30_000; ; await Bun.sleep(5)) {
    await setup.renderOnce();
    if (setup.captureCharFrame().includes(text)) return;
    if (performance.now() >= deadline) break;
  }
  throw new Error(`Board did not show ${text}:\n${setup.captureCharFrame()}`);
}

// OpenTUI reports microseconds. Its native averages include frames from before resetStats().
function frameMeter(setup: Setup) {
  const before = setup.getNativeStats().nativeFrameCount;
  let timeUs = 0;
  let cells = 0;
  // A database change can paint a frame between explicit renderOnce calls.
  setup.renderer.on("frame", () => {
    const frame = setup.getNativeStats();
    timeUs += frame.nativeLastFrameTime;
    cells += frame.cellsUpdated;
  });
  return (): NativeRenderSummary => {
    const frame = setup.getNativeStats();
    const nativeFrameCount = frame.nativeFrameCount - before;
    return {
      nativeFrameCount,
      nativeLastFrameTimeMs: frame.nativeLastFrameTime / 1000,
      nativeAverageFrameTimeMs: timeUs / nativeFrameCount / 1000,
      cellsUpdated: frame.cellsUpdated,
      averageCellsUpdated: cells / nativeFrameCount,
      lastSceneTimeMs: setup.renderer.lastSceneTimeMs,
      ...(frame.nativeRenderTime === undefined ? {} : { nativeRenderTimeMs: frame.nativeRenderTime / 1000 }),
      ...(frame.nativeStdoutWriteTime === undefined ? {} : { nativeStdoutWriteTimeMs: frame.nativeStdoutWriteTime / 1000 }),
    };
  };
}

type Step = () => Promise<void>;

async function measureWindow(setup: Setup, scenario: ScenarioName, warmup: Iterable<Step>, steps: Iterable<Step> | AsyncIterable<Step>, commits?: () => number): Promise<ScenarioResult> {
  let warmupSteps = 0;
  for (const step of warmup) {
    await step();
    warmupSteps++;
  }
  setup.renderer.resetStats();
  const meter = frameMeter(setup);
  const samples: number[] = [];
  const startRssBytes = process.memoryUsage().rss;
  let peakRssBytes = startRssBytes;
  const previous = commits?.() ?? 0;
  const start = performance.now();
  for await (const step of steps) {
    const sent = performance.now();
    await step();
    samples.push(performance.now() - sent);
    peakRssBytes = Math.max(peakRssBytes, process.memoryUsage().rss);
    // Yield between bursts so the board sees commits without pacing each keystroke with a timer.
    if (samples.length % 10 === 0) await Bun.sleep(0);
  }
  return {
    scenario,
    warmupSteps,
    measuredSteps: samples.length,
    totalDurationMs: performance.now() - start,
    frameCount: setup.renderer.getStats().frameCount,
    nativeStats: meter(),
    latency: computeLatencyStats(samples),
    startRssBytes,
    peakRssBytes,
    ...(commits && { externalCommits: commits() - previous }),
  };
}

async function runScenario(setup: Setup, seed: Seed, scenario: ScenarioName) {
  const { mockInput: input } = setup;
  const key = (name: string): Step => async () => {
    if (name === "enter") input.pressEnter();
    else if (name === "esc") input.pressEscape();
    else input.pressKey(name);
    await setup.renderOnce();
  };
  switch (scenario) {
    case "scroll_rapid":
    case "scroll_under_writes": {
      const scroll = (stride: number, count: number) => Array.from({ length: count }, (_, i) => key(i % (2 * stride) < stride ? "j" : "k"));
      await using active = scenario === "scroll_under_writes" ? await startConcurrentWriter(seed.dbPath, 40) : undefined;
      async function* bursts() {
        const steps = scroll(Math.min(50, seed.counts.issues), 100);
        yield* steps.slice(0, 10);
        // A fast run can finish before the first database poll. Wait outside key latency samples.
        if (active) {
          active.markNextCommit(seed.firstIssueId);
          await waitForText(setup, scrollTag);
        }
        yield* steps.slice(10);
      }
      return await measureWindow(setup, scenario, scroll(5, 10), bursts(), active?.commitCount);
    }
    case "filter_type": {
      function* filters(queries: string[]) {
        for (const query of queries) {
          yield key("/");
          for (const ch of query) yield key(ch);
          if (!setup.captureCharFrame().includes(`/${query}▏`)) throw new Error("Board filter did not receive the query.");
          yield key("esc");
        }
      }
      const queries = ["invoice", "export", "retry"];
      return measureWindow(setup, scenario, filters(["invoice"]), filters([...queries, ...queries]));
    }
    case "detail_toggle": {
      const selectedIssue = () => /^ › +(?:#\d+|\S+-\d+) /m.test(setup.captureCharFrame());
      function* nextIssue() {
        for (let i = 0; i < terminal.height; i++) {
          yield key("j");
          if (selectedIssue()) return;
        }
        throw new Error("No Issue selected on the board.");
      }
      if (!selectedIssue()) for (const step of nextIssue()) await step();
      function* details(count: number) {
        for (let i = 0; i < count; i++) {
          yield key("enter");
          if (!setup.captureCharFrame().includes("━".repeat(terminal.width - 3))) throw new Error("Issue detail did not open.");
          for (const ch of "jjjjkkkk") yield key(ch);
          yield key("esc");
          if (!selectedIssue()) throw new Error("Issue detail did not close.");
          yield* nextIssue();
        }
      }
      return measureWindow(setup, scenario, details(1), details(5));
    }
    case "db_reload": {
      using external = connectDatabase(seed.dbPath);
      const rename = external.query("UPDATE issue SET title = ? WHERE id = ?");
      const signal = external.query(`INSERT INTO signal (source_id, step, observed_at, issue_id, origin, fact, url)
        SELECT ?, 'opened', ?, id, CASE tracker WHEN 'linear' THEN 'Linear' ELSE 'GitHub' END, ?, url FROM issue WHERE id = ?`);
      const commit = external.transaction((tag: string) => {
        rename.run(`${tag} ${seed.firstIssueTitle}`, seed.firstIssueId);
        signal.run(tag, Date.now(), tag, seed.firstIssueId);
      });
      let revision = 0;
      const reload: Step = async () => {
        const tag = `[rev ${++revision}]`;
        commit(tag);
        await waitForText(setup, tag);
      };
      return await measureWindow(setup, scenario, [reload], Array.from({ length: 8 }, () => reload), () => revision);
    }
  }
}

async function runInFreshHome(home: string, scale: ScaleName, name: ScenarioName) {
  const seed = await seedScaleHome(home, scale);
  const { configFile, counts, setupMs } = seed;
  const config = await loadConfig(configFile);
  using db = openUserDatabase(home);
  const control: Control = {
    config, home, db, adapterFor: () => adapter, faultsOf: unexpected, closeTab: unexpected,
    github: { get: unexpected, post: unexpected, graphql: unexpected }, now: Date.now,
  };
  await using _background = counts.backgroundCommits ? await startConcurrentWriter(seed.dbPath, 1000) : undefined;
  const start = performance.now();
  await using setup = await testRender(
    () => <Board telemetry={() => () => undefined} configFile={configFile} control={control} focus={unexpected} close={unexpected} />,
    { ...boardRenderer, ...terminal, kittyKeyboard: true, gatherStats: true, maxStatSamples: 1000, nativeSceneVerify: false },
  );
  await waitForText(setup, seed.firstIssueKey);
  const initialRenderMs = performance.now() - start;
  return { counts, setupMs, initialRenderMs, result: await runScenario(setup, seed, name) };
}

/** Seed a fresh home and mount a clean board per scenario. Reject on setup, interaction or rendering failure. */
export async function runScale(home: string, scale: ScaleName, names: ScenarioName[]): Promise<ScaleReport> {
  const runs = [];
  for (const name of names) runs.push(await runInFreshHome(join(home, name), scale, name));
  const { counts, setupMs, initialRenderMs } = runs[0]!;
  const scenarios = runs.map((run) => run.result);
  return { scale, counts, setupMs, initialRenderMs, scenarios, peakRssBytes: Math.max(...scenarios.map((s) => s.peakRssBytes)) };
}
