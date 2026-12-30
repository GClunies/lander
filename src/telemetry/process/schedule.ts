import { RateLimited } from "../github.ts";
import type { Rounds } from "./background.ts";

/** Runs one named step of a round and times it. */
type Step = (name: string, run: () => unknown) => Promise<void>;

/** A schedule of rounds of telemetry, for example the poll of the Issues and PRs. */
type Schedule = {
  /** Ends the wait for the next round at once, and when a round runs, the next round starts at once after it. */
  readonly wake: () => void;
  /**
   * Runs the rounds until `signal` aborts, starts no round after that, and rejects with each error of a round that is not `RateLimited`.
   * A round that a rate limit stops after the abort ends the schedule at once, with no warning and no wait for the limit.
   */
  readonly run: () => Promise<void>;
};

/**
 * Gives a schedule that runs `round` every `period` milliseconds, from the start of one round to the start of the next, and a round
 * that takes longer than `period` is followed by the next round at once. Each schedule runs beside the others, so a long round of one
 * never delays a round of another. After each complete round, it ends the round in `rounds`, and when the round took longer than
 * `period`, it warns first with the duration and the slowest step, with `name` as the key, so a run of slow rounds writes one line and
 * one stop line. When GitHub limits the rate, it warns, starts the round again in `rounds`, waits until the limit ends, and runs the
 * round again, because the round is not complete.
 */
export function schedule({
  name,
  period,
  round,
  rounds,
  now,
  sleep,
  signal,
}: {
  /** The round as its warning names it, for example "The poll of the Issues and PRs". */
  readonly name: string;
  readonly period: number;
  readonly round: (step: Step) => Promise<void>;
  readonly rounds: Rounds;
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
  readonly signal: AbortSignal;
}): Schedule {
  /** Whether a wake came since the start of the round that runs or ran last. */
  let woken = false;
  let endWait: () => void = () => undefined;
  const seconds = (ms: number) => `${Math.round(ms / 1000)} seconds`;
  /** Runs one round and gives its start, or gives undefined after the stop. */
  const complete = async () => {
    if (signal.aborted) return undefined;
    const started = now();
    woken = false;
    const steps: { name: string; took: number }[] = [];
    await round(async (stepName, run) => {
      const stepStarted = now();
      await run();
      steps.push({ name: stepName, took: now() - stepStarted });
    });
    const took = now() - started;
    if (took > period) {
      const slowest = steps.reduce((slower, next) => (next.took > slower.took ? next : slower));
      rounds.warn(`${name} took ${seconds(took)}, longer than its schedule of ${seconds(period)}. Its slowest step was ${slowest.name}, with ${seconds(slowest.took)}.`, name);
    }
    rounds.endPoll();
    return started;
  };
  return {
    wake() {
      woken = true;
      endWait();
    },
    async run() {
      for (;;) {
        let started: number | undefined;
        try {
          started = await complete();
        } catch (error) {
          if (!(error instanceof RateLimited)) throw error;
          if (signal.aborted) return;
          rounds.warn(error.message);
          rounds.retryPoll();
          await sleep(error.until - now());
          continue;
        }
        if (started === undefined) return;
        const left = started + period - now();
        if (woken || left <= 0) continue;
        await new Promise<void>((resolve) => {
          endWait = resolve;
          void sleep(left).then(resolve);
        });
        endWait = () => undefined;
      }
    },
  };
}
