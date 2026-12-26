import { expect, test } from "bun:test";
import * as fc from "fast-check";
import type { HistoryState } from "../../src/core/metrics/history.ts";
import { type AgentFacts, percentile, report, timeOf } from "../../src/core/metrics/measure.ts";

const now = 10_000;

const state: fc.Arbitrary<HistoryState> = fc.oneof(
  fc.record({ kind: fc.constantFrom("turn" as const, "waiting" as const), reason: fc.constant(null), stage: fc.constantFrom(null, "started" as const, "ci" as const) }),
  fc.record({ kind: fc.constant("needs_you" as const), reason: fc.constantFrom("question" as const, "permission" as const, "auth" as const, "stuck" as const, "lost" as const), stage: fc.constantFrom(null, "qa" as const) }),
  fc.record({ kind: fc.constant("unobserved" as const), reason: fc.constant(null), stage: fc.constant(null) }),
);

/** An agent of the harness claude in the Repo data that starts at or after `earliest`, with its state rows from its start on, and its end or none. */
function agentFrom(earliest: number, latest: number): fc.Arbitrary<AgentFacts & { started_at: number }> {
  return fc
    .record({
      id: fc.integer({ min: 1, max: 1_000 }),
      started_at: fc.integer({ min: earliest, max: latest }),
      offsets: fc.array(fc.tuple(fc.integer({ min: 0, max: 1_000 }), state), { maxLength: 6 }),
      length: fc.option(fc.integer({ min: 0, max: 1_000 }), { nil: undefined }),
      removed: fc.boolean(),
      items: fc.array(fc.tuple(fc.option(fc.integer({ min: 0, max: 1_000 }), { nil: null }), fc.boolean()), { maxLength: 3 }),
    })
    .map(({ id, started_at, offsets, length, removed, items }) => ({
      id,
      repo: "data",
      harness: "claude",
      started_at,
      end: length === undefined ? "running" : { at: started_at + length, removed },
      items: items.map(([offset, given_up]) => ({ done_at: offset === null ? null : started_at + offset, given_up: offset === null && given_up })),
      states: offsets.map(([offset, each]) => ({ ...each, at: started_at + offset })).toSorted((a, b) => a.at - b.at),
      resumes: offsets.map(([offset]) => ({ at: started_at + offset, started_by: offset % 2 === 0 ? "user" : "telemetry" })),
      qa_failures: offsets.map(([offset]) => ({ reported_at: started_at + offset, fixed: offset % 3 === 0 })),
      merged: offsets.map(([offset]) => ({ opened_at: started_at, merged_at: started_at + offset })),
    }));
}

const range = fc.tuple(fc.integer({ min: 0, max: now }), fc.integer({ min: 0, max: now })).map(([a, b]) => ({ from: Math.min(a, b), to: Math.max(a, b) }));

test("the percentile is the value of the nearest rank: at least p percent of the values are at most it, and fewer are below it", () => {
  fc.assert(
    fc.property(fc.array(fc.integer({ min: 0, max: 100 }), { minLength: 1, maxLength: 30 }), fc.integer({ min: 1, max: 100 }), (values, p) => {
      const value = percentile(values, p);
      const rank = Math.ceil((p / 100) * values.length);
      expect(values).toContain(value as number);
      expect(values.filter((each) => each <= (value as number)).length).toBeGreaterThanOrEqual(rank);
      expect(values.filter((each) => each < (value as number)).length).toBeLessThan(rank);
    }),
  );
  expect(percentile([], 50)).toBeUndefined();
  expect([50, 90, 100].map((p) => percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], p))).toEqual([5, 9, 10]);
});

test("the time of an agent with state rows, over each kind, is the part of its life from its start to its end, or to now, that is inside the range", () => {
  fc.assert(
    fc.property(agentFrom(0, 5_000), range, (agent, cut) => {
      fc.pre(agent.states.length > 0);
      const end = agent.end === "running" ? now : typeof agent.end === "object" ? agent.end.at : now;
      const life = Math.max(0, Math.min(end, cut.to) - Math.max(agent.started_at, cut.from));
      const time = Object.values(timeOf(agent, cut, now));
      expect(time.every((each) => each >= 0)).toBe(true);
      expect(time.reduce((a, b) => a + b, 0)).toBe(life);
    }),
  );
});

test("an agent that started and ended before the range, with each of its rows, changes no measure and no note of the range", () => {
  fc.assert(
    fc.property(fc.array(agentFrom(4_000, 8_000), { maxLength: 4 }), agentFrom(0, 1_000), (inside, before) => {
      const ended = { ...before, id: 0, end: typeof before.end === "object" ? before.end : { at: before.started_at + 1_000, removed: false } };
      const shown = { from: 3_000, to: 9_000 };
      expect(report([...inside, ended], ["claude", "flywheel"], shown, now)).toEqual(report(inside, ["claude", "flywheel"], shown, now));
    }),
  );
});

test("the time of a review agent whose end Lander does not keep counts each state up to the next row and not its newest state, and a review that runs counts its newest state up to now", () => {
  const review: AgentFacts = {
    id: 1,
    repo: "data",
    harness: "claude",
    started_at: 0,
    end: "unknown",
    items: [],
    states: [
      { kind: "turn", reason: null, stage: null, at: 1_000 },
      { kind: "needs_you", reason: "question", stage: null, at: 3_000 },
    ],
    resumes: [],
    qa_failures: [],
    merged: [],
  };
  const all = { from: 0, to: now };
  expect(timeOf(review, all, now)).toMatchObject({ unobserved: 1_000, turn: 2_000, question: 0 });
  expect(timeOf({ ...review, end: "running" }, all, now)).toMatchObject({ unobserved: 1_000, turn: 2_000, question: 7_000 });
});
