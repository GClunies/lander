import { expect, test } from "bun:test";
import { RateLimited } from "../../../src/telemetry/github.ts";
import { pollWarnings } from "../../../src/telemetry/process/background.ts";
import { schedule } from "../../../src/telemetry/process/schedule.ts";

const second = 1_000;

/** A fake clock: each `sleep` ends when `advance` moves the time to its end. */
function fakeClock() {
  let time = 0;
  const timers: { at: number; resolve: () => void }[] = [];
  /** The time of each sleep, in its order. */
  const sleeps: number[] = [];
  return {
    now: () => time,
    sleeps,
    sleep: (ms: number) => {
      sleeps.push(ms);
      return new Promise<void>((resolve) => timers.push({ at: time + ms, resolve }));
    },
    /** Moves the time to `to`, and ends each sleep on the way at its time, earliest first, after each step that runs waits. */
    async advance(to: number) {
      for (;;) {
        await new Promise((resolve) => setImmediate(resolve));
        timers.sort((a, b) => a.at - b.at);
        const [next] = timers;
        if (next === undefined || next.at > to) break;
        timers.shift();
        time = next.at;
        next.resolve();
      }
      time = to;
    },
  };
}

type Clock = ReturnType<typeof fakeClock>;
type Span = { name: string; start: number; end: number };

/**
 * A schedule on the fake clock whose round `n`, from 0, runs the steps that `stepsOf(n)` gives, each for its seconds, and records the
 * start and the end of each round in `spans`.
 */
function scheduleOn(
  clock: Clock,
  {
    name,
    period,
    stepsOf,
    lines = [],
  }: {
    name: string;
    period: number;
    stepsOf: (round: number) => readonly (readonly [string, number])[];
    lines?: string[];
  },
) {
  const spans: Span[] = [];
  const warnings = pollWarnings((line) => lines.push(line), () => undefined, clock.now);
  const scheduled = schedule({
    name,
    period,
    rounds: warnings,
    now: clock.now,
    sleep: clock.sleep,
    signal: new AbortController().signal,
    round: async (step) => {
      const start = clock.now();
      for (const [stepName, seconds] of stepsOf(spans.length)) await step(stepName, () => clock.sleep(seconds * second));
      spans.push({ name, start, end: clock.now() });
    },
  });
  void scheduled.run();
  return { scheduled, spans, starts: () => spans.map(({ start }) => start / second) };
}

test("a poll starts 30 seconds after the start of the poll before, and at once after a poll that took longer than 30 seconds", async () => {
  const clock = fakeClock();
  const durations = [10, 41, 5, 5];
  const { starts } = scheduleOn(clock, { name: "The poll", period: 30 * second, stepsOf: (round) => [["pollIssues", durations[round] ?? 5]] });
  await clock.advance(110 * second);
  expect(starts()).toEqual([0, 30, 71, 101]);
  // The poll that took 41 seconds is followed by no sleep: each sleep is a step of a poll or a wait for its schedule.
  expect(clock.sleeps).toEqual([10_000, 20_000, 41_000, 5_000, 25_000, 5_000, 25_000]);
});

test("the read of the review queue and the options runs once every 5 minutes, and the polls keep their schedule of 30 seconds while it runs", async () => {
  const clock = fakeClock();
  const polls = scheduleOn(clock, { name: "The poll", period: 30 * second, stepsOf: () => [["pollIssues", 4], ["pollPullRequests", 6]] });
  const reads = scheduleOn(clock, { name: "The read", period: 300 * second, stepsOf: () => [["pollReviewQueue", 40], ["pollOptions", 20]] });
  await clock.advance(980 * second);
  expect(reads.starts()).toEqual([0, 300, 600, 900]);
  expect(polls.starts()).toEqual(Array.from({ length: 33 }, (_, index) => index * 30));
});

test("a poll that takes longer than its schedule writes one warning with its slowest step, no second line while slow polls repeat, and one line when they stop", async () => {
  const clock = fakeClock();
  const lines: string[] = [];
  const durations = [41, 45, 50, 10, 10];
  scheduleOn(clock, {
    name: "The poll of the Issues and PRs",
    period: 30 * second,
    lines,
    stepsOf: (round) => [["pollIssues", 6], ["pollPullRequests", (durations[round] ?? 10) - 6]],
  });
  await clock.advance(200 * second);
  const warning = "The poll of the Issues and PRs took 41 seconds, longer than its schedule of 30 seconds. Its slowest step was pollPullRequests, with 35 seconds.";
  expect(lines).toEqual([warning, `stopped after 2 more polls: ${warning}`]);
});

test("a wake ends the wait for the next round at once, and a wake during a round starts the next round at once after it", async () => {
  const clock = fakeClock();
  const { scheduled, starts } = scheduleOn(clock, { name: "The poll", period: 30 * second, stepsOf: () => [["pollIssues", 5]] });
  await clock.advance(10 * second);
  scheduled.wake();
  await clock.advance(12 * second);
  scheduled.wake();
  await clock.advance(50 * second);
  expect(starts()).toEqual([0, 10, 15, 45]);
});

test("a round that a GitHub rate limit stops waits until the limit ends, and then runs again", async () => {
  const clock = fakeClock();
  const lines: string[] = [];
  const limited = new RateLimited(60 * second);
  let tries = 0;
  const spans: Span[] = [];
  const polls = schedule({
    name: "The poll",
    period: 30 * second,
    rounds: pollWarnings((line) => lines.push(line), () => undefined, clock.now),
    now: clock.now,
    sleep: clock.sleep,
    signal: new AbortController().signal,
    round: async (step) => {
      const start = clock.now();
      tries += 1;
      await step("pollIssues", () => clock.sleep(2 * second));
      if (tries === 1) throw limited;
      spans.push({ name: "The poll", start, end: clock.now() });
    },
  });
  void polls.run();
  await clock.advance(70 * second);
  expect(lines).toEqual([limited.message]);
  // The round that the limit stopped at 2 seconds is followed by no round until the limit ends at 60 seconds.
  expect(tries).toBe(2);
  expect(spans.map(({ start }) => start / second)).toEqual([60]);
});

test("a round that a GitHub rate limit stops after the stop ends the schedule at once, with no warning", async () => {
  const clock = fakeClock();
  const lines: string[] = [];
  const stop = new AbortController();
  const stopped = schedule({
    name: "The poll",
    period: 30 * second,
    rounds: pollWarnings((line) => lines.push(line), () => undefined, clock.now),
    now: clock.now,
    sleep: clock.sleep,
    signal: stop.signal,
    round: async (step) => {
      await step("pollIssues", () => clock.sleep(2 * second));
      throw new RateLimited(60 * second);
    },
  });
  const ran = stopped.run();
  await clock.advance(1 * second);
  stop.abort();
  await clock.advance(2 * second);
  expect(await Promise.race([ran.then(() => "ended"), clock.advance(3 * second).then(() => "runs")])).toBe("ended");
  expect(lines).toEqual([]);
});

test("a round that throws another error stops the schedule with the error", async () => {
  const clock = fakeClock();
  const broken = schedule({
    name: "The poll",
    period: 30 * second,
    rounds: pollWarnings(() => undefined, () => undefined, clock.now),
    now: clock.now,
    sleep: clock.sleep,
    signal: new AbortController().signal,
    round: () => Promise.reject(new Error("The database is gone.")),
  });
  await expect(broken.run()).rejects.toThrow("The database is gone.");
});
