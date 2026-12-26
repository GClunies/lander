import type { HarnessName } from "../config/user-file.ts";
import type { HistoryState, NeedsYouReason, ResumeStarter } from "./history.ts";

/** A time range in milliseconds since the epoch: from its start, which is part of it, to its end, which is not. */
export type Range = { readonly from: number; readonly to: number };

/**
 * One Issue or request of an agent: the time when it was done, or null while it is not done or when Lander has no time of it, and whether
 * its agent ended before it was done.
 */
export type Item = { readonly done_at: number | null; readonly given_up: boolean };

/**
 * What Lander keeps of one agent for `lander metrics`. The end is the time of its end with whether the end removed the PRs and the QA runs
 * of its work, `running` while it runs, or `unknown` for a review agent of a PR that does not run, because Lander keeps no time of the end
 * of a review. The start is null for an agent from before migration 4. The items are its Issues and requests: one for each row of `work`
 * that it keeps, and one for each end row of an Issue. Its states are oldest first.
 */
export type AgentFacts = {
  readonly id: number;
  readonly repo: string;
  readonly harness: HarnessName;
  readonly started_at: number | null;
  readonly end: { readonly at: number; readonly removed: boolean } | "running" | "unknown";
  readonly items: readonly Item[];
  readonly states: readonly (HistoryState & { readonly at: number })[];
  readonly resumes: readonly { readonly at: number; readonly started_by: ResumeStarter }[];
  readonly qa_failures: readonly { readonly reported_at: number; readonly fixed: boolean }[];
  readonly merged: readonly { readonly opened_at: number; readonly merged_at: number | null }[];
};

/** Where the time of an agent went: in a harness turn, waiting for a fact, in needs you by its reason, or not observed by telemetry. */
export type TimeKind = "turn" | "waiting" | NeedsYouReason | "unobserved";

/** The milliseconds of each kind of time. */
export type Time = Readonly<Record<TimeKind, number>>;

/** The median, the 90th percentile, and the maximum of a set of durations, or undefined for no duration. */
export type Spread = { readonly p50: number; readonly p90: number; readonly max: number } | undefined;

/** The measures of a set of agents in a range. Each event counts at its own time, and each time in a state counts only inside the range. */
export type Measures = {
  readonly agents: { readonly ended: number; readonly running: number; readonly duration: Spread };
  readonly stops: Readonly<Record<NeedsYouReason, number>>;
  readonly resumes: Readonly<Record<ResumeStarter, number>>;
  readonly time: Time;
  /** The time by the name of the stage of the line that decided the state, with null for no stage, for each stage with time. */
  readonly stages: ReadonlyMap<string | null, Time>;
  readonly qa: { readonly failed: number; readonly fixed: number; readonly unfixed: number };
  readonly pull_requests: { readonly merged: number; readonly open_to_merge: Spread };
  readonly outcome: { readonly done: number; readonly given_up: number; readonly running: number };
};

/** The measures of the agents of one harness in one Repo, or of each agent of the harness when the Repo is null. */
export type Group = { readonly harness: HarnessName; readonly repo: string | null; readonly measures: Measures };

/**
 * What the measures do not count: the agents in the range with no state rows, the agents in the range whose end removed their PRs and QA
 * runs, at any time, the merged PRs with no merge time, the agents that ended in the range with no start time, and the review agents in
 * the range that do not run, whose end Lander does not keep.
 */
export type Notes = {
  readonly no_states: number;
  readonly removed: number;
  readonly no_merge_time: number;
  readonly no_start: number;
  readonly reviews: number;
};

/** The measures of each harness and of each of its Repos, and what they do not count. */
export type Report = { readonly groups: readonly Group[]; readonly notes: Notes };

const timeKinds: readonly TimeKind[] = ["turn", "waiting", "question", "permission", "auth", "stuck", "lost", "unobserved"];

/** The value of the nearest rank for the percentile `p` from 1 to 100, or undefined for no value. */
export function percentile(values: readonly number[], p: number): number | undefined {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.ceil((p / 100) * sorted.length) - 1];
}

function spread(values: readonly number[]): Spread {
  const [p50, p90, max] = [50, 90, 100].map((p) => percentile(values, p));
  return p50 === undefined || p90 === undefined || max === undefined ? undefined : { p50, p90, max };
}

const within = (at: number, { from, to }: Range) => at >= from && at < to;

/** The milliseconds of the period from `start` to `end` that are inside the range. */
function overlap(start: number, end: number, { from, to }: Range): number {
  return Math.max(0, Math.min(end, to) - Math.max(start, from));
}

/** The time of the end of the agent, now while it runs, or undefined when Lander keeps no time of its end. */
function endOf({ end }: AgentFacts, now: number): number | undefined {
  return end === "running" ? now : end === "unknown" ? undefined : end.at;
}

/** The time from the start of the agent to its end, or to now while it runs, or undefined when Lander knows neither its start nor its end. */
function lifetime(agent: AgentFacts, now: number): { start: number; end: number } | undefined {
  const end = endOf(agent, now);
  const start = agent.started_at ?? (agent.end === "running" ? undefined : end);
  return start === undefined || end === undefined ? undefined : { start, end };
}

/**
 * The periods of the states of the agent: each state runs from its row to the next row, or to the end of the agent. The time from the start
 * to the first row is not observed. With no time of the end, the newest state has no period. An agent with no state row has no period.
 */
function periods(agent: AgentFacts, now: number): { start: number; end: number; kind: TimeKind; stage: string | null }[] {
  const end = endOf(agent, now);
  const cut = (at: number) => (end === undefined ? at : Math.min(at, end));
  const [first] = agent.states;
  if (first === undefined) return [];
  const { started_at } = agent;
  const lead = started_at !== null && started_at < first.at ? [{ start: started_at, end: cut(first.at), kind: "unobserved" as const, stage: null }] : [];
  const states = agent.states.flatMap((state, index) => {
    const next = agent.states[index + 1]?.at ?? end;
    return next === undefined ? [] : [{ start: state.at, end: cut(next), kind: state.kind === "needs_you" ? state.reason : state.kind, stage: state.stage }];
  });
  return [...lead, ...states];
}

const noTime = (): Record<TimeKind, number> => ({ turn: 0, waiting: 0, question: 0, permission: 0, auth: 0, stuck: 0, lost: 0, unobserved: 0 });

/** The time of each kind of the agent inside the range. */
export function timeOf(agent: AgentFacts, range: Range, now: number): Time {
  const time = noTime();
  for (const { start, end, kind } of periods(agent, now)) time[kind] += overlap(start, end, range);
  return time;
}

/** Each time of an event of the agent: its start, each state, each resume, each QA failure, each merge, and each Issue or request done. */
function eventsOf({ started_at, states, resumes, qa_failures, merged, items }: AgentFacts): number[] {
  return [
    ...(started_at === null ? [] : [started_at]),
    ...states.map(({ at }) => at),
    ...resumes.map(({ at }) => at),
    ...qa_failures.map(({ reported_at }) => reported_at),
    ...merged.flatMap(({ merged_at }) => (merged_at === null ? [] : [merged_at])),
    ...items.flatMap(({ done_at }) => (done_at === null ? [] : [done_at])),
  ];
}

/** Whether the agent shows in the range: its lifetime overlaps the range, or one of its events is in the range. */
function touches(agent: AgentFacts, range: Range, now: number): boolean {
  const life = lifetime(agent, now);
  return (life !== undefined && life.start < range.to && life.end >= range.from) || eventsOf(agent).some((at) => within(at, range));
}

/** The agents that ended in the range, each with its end. */
function endedIn(agents: readonly AgentFacts[], range: Range): { agent: AgentFacts; end: { at: number; removed: boolean } }[] {
  return agents.flatMap((agent) => (typeof agent.end === "object" && within(agent.end.at, range) ? [{ agent, end: agent.end }] : []));
}

/** The entries into needs you in the range by reason: a needs-you row counts when the newest row before it that telemetry observed is not needs you. */
function stopsOf(agents: readonly AgentFacts[], range: Range): Record<NeedsYouReason, number> {
  const stops = { question: 0, permission: 0, auth: 0, stuck: 0, lost: 0 };
  for (const { states } of agents) {
    let last: HistoryState["kind"] | undefined;
    for (const state of states) {
      if (state.kind === "needs_you" && last !== "needs_you" && within(state.at, range)) stops[state.reason] += 1;
      if (state.kind !== "unobserved") last = state.kind;
    }
  }
  return stops;
}

function stagesOf(agents: readonly AgentFacts[], range: Range, now: number): Map<string | null, Time> {
  const stages = new Map<string | null, Record<TimeKind, number>>();
  for (const { start, end, kind, stage } of agents.flatMap((agent) => periods(agent, now))) {
    const time = overlap(start, end, range);
    if (time === 0) continue;
    const sum = stages.get(stage) ?? noTime();
    sum[kind] += time;
    stages.set(stage, sum);
  }
  return stages;
}

function measure(agents: readonly AgentFacts[], range: Range, now: number): Measures {
  const ended = endedIn(agents, range);
  const running = agents.filter((agent) => {
    const life = lifetime(agent, now);
    return life !== undefined && life.start < range.to && (agent.end === "running" || life.end >= range.to);
  });
  const failures = agents.flatMap(({ qa_failures }) => qa_failures.filter(({ reported_at }) => within(reported_at, range)));
  const merged = agents.flatMap(({ merged }) => merged.flatMap(({ opened_at, merged_at }) => (merged_at !== null && within(merged_at, range) ? [merged_at - opened_at] : [])));
  const time = noTime();
  for (const own of agents.map((agent) => timeOf(agent, range, now))) for (const kind of timeKinds) time[kind] += own[kind];
  const resumes = { user: 0, telemetry: 0 };
  for (const { at, started_by } of agents.flatMap((agent) => agent.resumes)) if (within(at, range)) resumes[started_by] += 1;
  return {
    agents: {
      ended: ended.length,
      running: running.length,
      duration: spread(ended.flatMap(({ agent, end }) => (agent.started_at === null ? [] : [end.at - agent.started_at]))),
    },
    stops: stopsOf(agents, range),
    resumes,
    time,
    stages: stagesOf(agents, range, now),
    qa: { failed: failures.length, fixed: failures.filter(({ fixed }) => fixed).length, unfixed: failures.filter(({ fixed }) => !fixed).length },
    pull_requests: { merged: merged.length, open_to_merge: spread(merged) },
    outcome: {
      done: agents.flatMap((agent) => agent.items).filter(({ done_at }) => done_at !== null && within(done_at, range)).length,
      given_up: ended.flatMap(({ agent }) => agent.items.filter(({ given_up }) => given_up)).length,
      running: running.flatMap((agent) => agent.items).filter(({ done_at }) => done_at === null || done_at >= range.to).length,
    },
  };
}

/**
 * The report of the agents in the range: for each harness, in the order of `harnesses`, one group for each of its Repos with an agent that
 * shows in the range, by name, and then one group for the harness, also with no agent. An agent that shows in no part of the range changes
 * nothing. `now` ends the time of each agent that runs.
 */
export function report(agents: readonly AgentFacts[], harnesses: readonly HarnessName[], range: Range, now: number): Report {
  const shown = agents.filter((agent) => touches(agent, range, now));
  const groups = harnesses.flatMap((harness) => {
    const own = shown.filter((agent) => agent.harness === harness);
    const repos = [...new Set(own.map(({ repo }) => repo))].toSorted();
    return [...repos.map((repo) => ({ harness, repo, measures: measure(own.filter((agent) => agent.repo === repo), range, now) })), { harness, repo: null, measures: measure(own, range, now) }];
  });
  const ended = endedIn(shown, range);
  return {
    groups,
    notes: {
      no_states: shown.filter(({ end, states }) => end !== "unknown" && states.length === 0).length,
      removed: shown.filter(({ end }) => typeof end === "object" && end.removed).length,
      no_merge_time: shown.reduce((total, { merged }) => total + merged.filter(({ merged_at }) => merged_at === null).length, 0),
      no_start: ended.filter(({ agent }) => agent.started_at === null).length,
      reviews: shown.filter(({ end }) => end === "unknown").length,
    },
  };
}
