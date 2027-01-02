import type { SignalStep } from "../../core/signal.ts";
import { isFinal, type Stage } from "../../core/stage.ts";
import { trackerWords } from "../../core/sync/change.ts";
import type { StoredIssue } from "../../core/sync/values.ts";
import type { IssueDetail, NamedRun } from "../../core/work.ts";
import type { AgentState } from "../../telemetry/agent.ts";
import { actionLines, type ItemId } from "../form/action.ts";
import type { IssueClose } from "../form/close.ts";
import type { Stop } from "../form/fields.ts";
import { lifecycleItemId, listed, type MergeFailure, rerunItem, runShortName } from "../form/rerun.ts";
import { ago, capital, counted, type Hint, hintParts, type Line, line, needsMarks, outcomeParts, type Part, plain, popupMarker, widthOf, wrapParts } from "../lines.ts";
import type { Token } from "../theme/theme.ts";

/** A step of the Lifecycle: a step that signals stand under, or the start or the end of the agent, which give no signal. */
type Step = SignalStep | "agent" | "ended";

/** The name of each step. The PR step shows the number of the PR. */
const names: Record<Step, string> = {
  opened: "Opened",
  ready: "Ready",
  agent: "Agent",
  pr: "PR",
  ci: "CI",
  review: "Review",
  merged: "Merged",
  qa: "QA",
  done: "Done",
  ended: "Agent ended",
};
/** Each step, in the order of the work. */
const steps: readonly Step[] = ["opened", "ready", "agent", "pr", "ci", "review", "merged", "qa", "done", "ended"];
/** The steps of the folded line: the work of the agent, from its start to the done Issue. */
const folded = steps.slice(steps.indexOf("agent"), steps.indexOf("ended"));

/** The step where the work is in each stage, or null in a blocked and in a final stage, where the work is at no step. */
const currentSteps: Record<Stage["kind"], Step | null> = {
  blocked: null,
  ready: "ready",
  started: "agent",
  conflict: "pr",
  behind: "pr",
  ci: "ci",
  "in-review": "review",
  mergeable: "merged",
  merged: "qa",
  qa: "qa",
  "qa-check": "qa",
  "qa-failed": "qa",
  "qa-passed": "qa",
  "merge-ci": "qa",
  landed: null,
  "no-qa-rungs": null,
};

/**
 * The agent of an Issue that runs: its state when its harness gave one, whether it has a session, which a resume needs, and whether each of its
 * Issues is done.
 */
export type RunningAgent = { state: AgentState | undefined; session: boolean; allDone: boolean };
/** What the Lifecycle of an Issue shows: the Issue, its rows, and its agent while the agent runs. */
export type LifecycleRows = { stored: Pick<StoredIssue, "id" | "key" | "tracker" | "source" | "values">; detail: IssueDetail; agent: RunningAgent | undefined } & IssueClose;

type StepState = "done" | "now" | "todo";
type Mark = { glyph: string; color: Token };

/** The detail of an Issue with a stage: each one apart from a closed Issue that no agent has, which nobody works on. */
type Staged = Extract<IssueDetail, { stage: Stage }>;

/** The state of a step, from the stage of the Issue, its agent, and the end of its agent. */
function stateOf(step: Step, { detail: { stage, agent_id, ended }, close }: LifecycleRows): StepState {
  if (step === "opened") return "done";
  if (step === "ended") return ended === undefined ? "todo" : "done";
  if (stage === null) return "todo";
  if (isFinal(stage)) return step === "done" && close !== undefined ? "now" : "done";
  const current = currentSteps[stage.kind];
  if (current === null) return step === "agent" && agent_id !== null ? "done" : "todo";
  const ahead = steps.indexOf(step) - steps.indexOf(current);
  return ahead < 0 ? "done" : ahead === 0 ? "now" : "todo";
}

/** What only the user can do on a stage, apart from what the agent asks. */
function yoursOf({ stage, merge, newest }: Staged, close: LifecycleRows["close"]): string | undefined {
  if (close !== undefined) return "close the Issue.";
  if (merge === "leave") return `merge PR ${newest?.number} on GitHub.`;
  if (stage.kind !== "merged" && stage.kind !== "qa-passed") return undefined;
  if (stage.waits?.kind === "yes") return `press y on its line in the list to allow the promotion to ${stage.next.rung.name}.`;
  return stage.waits?.kind === "approval" ? `approve promotion PR ${stage.waits.number} to ${stage.next.rung.name} on GitHub.` : undefined;
}

/** Whether the work went wrong at its current step. */
function isBad(stage: Stage): boolean {
  return stage.kind === "conflict" || stage.kind === "qa-failed" || ("failed" in stage && stage.failed);
}

/** The mark of what happens now, which tells who acts: nobody on a closed Issue that no agent has, the user, the agent after a failure, nobody when its agent does not run, the user who can start an agent, or else the agent or an outside fact. */
function nowMark({ detail, agent, close }: LifecycleRows): Mark {
  if (detail.stage === null) return { glyph: "⊘", color: "muted" };
  if (agent?.state?.kind === "needs_you") return { glyph: needsMarks[agent.state.reason].glyph, color: "warn" };
  if (yoursOf(detail, close) !== undefined) return { glyph: needsMarks.permission.glyph, color: "warn" };
  if (isBad(detail.stage)) return { glyph: "✕", color: "bad" };
  if (detail.stage.kind === "merge-ci" && agent === undefined) return { glyph: "◑", color: "muted" };
  if (agent === undefined && detail.agent_id !== null) return { glyph: "○", color: "muted" };
  return detail.stage.kind === "ready" ? { glyph: "◔", color: "accent" } : { glyph: "●", color: "good" };
}

const passedMark: Mark = { glyph: "✓", color: "good" };

/** The name of a run as a person says it: a workflow by its file with no folder and no suffix. */
function runName({ kind, name }: NamedRun): string {
  return kind === "workflow" ? runShortName(name) : name;
}

/** The names of the runs by their state, failures first, for example "release failed, checks and title passed". */
function runWords(runs: readonly NamedRun[]): string {
  return (["failed", "running", "queued", "missing", "passed"] as const)
    .flatMap((state) => {
      const named = [...new Set(runs.filter((run) => run.state === state).map(runName))];
      return named.length === 0 ? [] : [`${listed(named)} ${state === "missing" ? "not started" : state}`];
    })
    .join(", ");
}

/** What happened at a stage that is not final, as a sentence. */
function happened({ stage, newest, older_open }: Staged): string {
  const pr = `PR ${newest?.number}`;
  const base = newest?.base_branch ?? "the base branch";
  switch (stage.kind) {
    case "blocked":
      return `Blocked by ${listed(stage.blockers)}.`;
    case "ready":
      return "Ready. Nothing blocks it.";
    case "started":
      return newest === null ? "No PR yet." : `${pr} closed with no merge.${older_open ? " An older PR is still open." : ""}`;
    case "conflict":
      return `${pr} conflicts with ${stage.base}.`;
    case "behind":
      return `${pr} is behind ${stage.base}.`;
    case "ci":
      return stage.failed ? `CI failed on ${pr}: ${stage.reason}.` : `CI runs on ${pr}.`;
    case "in-review":
      return `${pr} is in review, ${stage.reason}.`;
    case "mergeable":
      return `${pr} is mergeable, ${stage.reason}.`;
    case "merged":
      return stage.waits === undefined || stage.waits.kind === "agent" ? `${pr} merged, ${stage.reason}.` : `${pr} merged.`;
    case "qa-passed":
      return stage.waits === undefined || stage.waits.kind === "agent" ? `${stage.reason}.` : `QA passed on ${stage.rung}.`;
    case "qa":
      return `${pr} is live on ${stage.rung}.`;
    case "qa-check":
      return `QA passed on ${stage.rung}.`;
    case "qa-failed":
      return `${capital(stage.reason)}.`;
    case "merge-ci": {
      if (!stage.failed) return `${pr} merged, and CI runs on ${base}.`;
      const failed = [...new Set((newest?.merge_runs ?? []).filter(({ state }) => state === "failed").map(runName))];
      return `The ${listed(failed)} ${failed.length === 1 ? "job" : "jobs"} failed on ${base} after the merge.`;
    }
    case "landed":
    case "no-qa-rungs":
      return `${pr} ${stage.kind === "landed" ? "merged, and " : ""}${stage.reason}.`;
  }
}

/** Who acts next at the stage while the agent does not wait for the user, as a sentence, or none when `happened` says it. */
function actor({ stage, merge, newest, agent_id, older_open }: Staged, agent: RunningAgent | undefined): string {
  if (agent === undefined && agent_id !== null) return isFinal(stage) ? "" : "No agent runs on it.";
  switch (stage.kind) {
    case "blocked":
      return agent_id === null ? "An agent can start when each one merges or closes." : "No PR yet. Its agent runs.";
    case "ready":
      return "";
    case "started":
      return newest === null ? "The agent works." : older_open ? "" : "The agent works on it.";
    case "conflict":
    case "behind":
      return "The agent updates the branch.";
    case "in-review":
      return "The agent answers.";
    case "mergeable":
      return merge === "auto" ? "The agent turns on auto-merge, and then GitHub decides the merge." : "The agent asks you about the merge.";
    case "merged":
    case "qa-passed":
      return stage.waits === undefined ? "Lander tells the agent when it is live." : "The agent promotes it, and Lander tells it when it is live.";
    case "qa":
      return "The agent runs QA.";
    case "qa-check":
      return "Lander runs the QA check.";
    case "qa-failed":
      return "The agent works on it.";
    case "ci":
    case "merge-ci":
      return stage.failed ? "The agent works on it." : "The agent waits for it.";
    case "landed":
    case "no-qa-rungs":
      return agent?.allDone === true ? "The agent ends its work." : agent === undefined ? "" : "The agent works on its other Issues.";
  }
}

/** What the agent needs from the user for each reason, and what `t` does then. */
const needs: Record<Extract<AgentState, { kind: "needs_you" }>["reason"], { text: string; does: string }> = {
  question: { text: "the agent asks a question.", does: "answer in the agent tab" },
  permission: { text: "the agent asks for a permission.", does: "answer in the agent tab" },
  auth: { text: "the agent needs a sign-in.", does: "sign in in the agent tab" },
  stuck: { text: "the agent stopped.", does: "go to the agent tab" },
  lost: { text: "Lander lost contact with the agent.", does: "resume the agent" },
};

/** The sentence of the Lifecycle: its mark, what happens now and who acts, and the key that acts on it. */
function sentence(rows: LifecycleRows, now: number): { mark: Mark; text: Part[]; hint: Hint | undefined } {
  const { stored, detail, agent } = rows;
  const closed = `Closed in ${trackerWords[stored.tracker]}`;
  if (detail.stage === null) return { mark: nowMark(rows), text: [{ text: detail.ended === undefined ? `${closed} with no agent.` : `${closed}. Its agent ended.` }], hint: undefined };
  const { stage, done_at, newest } = detail;
  const need = agent?.state?.kind === "needs_you" ? agent.state.reason : undefined;
  const final = isFinal(stage);
  // Telemetry ends the agent of such an Issue, so nobody works on it.
  const left = stored.values.state === "closed" && newest === null;
  const waits: Mark | undefined = final && rows.close === undefined ? passedMark : left ? { glyph: "⊘", color: "muted" } : stage.kind === "blocked" ? { glyph: "○", color: "warn" } : undefined;
  const mark = need === undefined && waits !== undefined ? waits : nowMark(rows);
  const age = ago(done_at, now);
  const what = plain(final ? `Done${age === "" ? "" : age === "now" ? " now" : ` ${age} ago`}. ${happened(detail)}` : left ? `${closed} with no PR.` : happened(detail));
  const does = need === undefined ? "go to the agent tab" : need === "lost" && agent?.session === false ? "remove the agent, which has no session" : needs[need].does;
  const hint: Hint | undefined = agent !== undefined ? ["t", does] : stage.kind === "ready" ? ["⇧enter", "start an agent"] : undefined;
  const yours = need === undefined ? yoursOf(detail, rows.close) : needs[need].text;
  const who = left || yours !== undefined ? "" : actor(detail, agent);
  const text: Part[] = yours === undefined
    ? [{ text: what, color: isBad(stage) ? "bad" : "text" }, { text: who === "" ? "" : ` ${who}` }]
    : [{ text: `Needs you: ${yours}`, color: "warn" }, { text: ` ${what}` }];
  if (rows.closing !== undefined) text.push({ text: " Lander closes the Issue." });
  if (rows.closing === "pending") text.push({ text: "  " }, ...outcomeParts("pending"));
  return { mark, text, hint };
}

/** The name of a step, with the number of the newest PR on the PR step. */
function nameOf(step: Step, { newest }: IssueDetail): string {
  return step === "pr" && newest !== null ? `PR ${newest.number}` : names[step];
}

/** The runs that the merge started and the rungs, each with the glyph of its state, for example "release ✓ · dev ✓ · prod ◑". */
function markedRuns(runs: readonly NamedRun[]): Part[] {
  const marks: Record<NamedRun["state"], Mark> = { passed: passedMark, failed: { glyph: "✕", color: "bad" }, running: { glyph: "◑", color: "text" }, queued: { glyph: "○", color: "faint" }, missing: { glyph: "○", color: "faint" } };
  return runs.flatMap((run, at): Part[] => [...(at === 0 ? [] : [{ text: " · ", color: "faint" as const }]), { text: `${plain(runName(run))} ` }, { text: marks[run.state].glyph, color: marks[run.state].color }]);
}

const short = (sha: string) => sha.slice(0, 7);

/** Why the agent ended. */
const endWords: Record<NonNullable<IssueDetail["ended"]>["reason"], string> = {
  done: "its work is done",
  upgrade: "at an upgrade of Lander",
  by_hand: "you ended it",
  closed: "the Issue closed with no PR",
  deleted: "the Issue was deleted",
};

/** What a step that the work reached holds now, in a few words, from the rows that decide the stage. */
function summaryOf(step: Step, { stored, detail }: LifecycleRows): Part[] {
  const { stage, newest, ended, blockers } = detail;
  const text = (words: string): Part[] => [{ text: plain(words) }];
  if (step === "ended") return text(ended === undefined ? "" : endWords[ended.reason]);
  if (step === "opened" || stage === null) return text(`in ${trackerWords[stored.tracker]}, ${stored.tracker === "linear" ? "team " : ""}${stored.source}`);
  switch (step) {
    case "ready":
      return text(blockers.length === 0 ? "nothing blocks it" : `blocked by ${listed(blockers)}`);
    case "agent":
      return text("the agent started");
    case "pr":
      return newest === null ? [] : text(`head commit ${short(newest.head_sha)}`);
    case "ci":
      return text(runWords(newest?.ci ?? []));
    case "review":
      return text(stage.kind === "in-review" ? stage.reason : (newest?.threads ?? 0) === 0 ? "no review thread" : counted(newest?.threads ?? 0, "review thread"));
    case "merged":
      return text(newest?.merge_sha ? `${short(newest.merge_sha)} is on ${newest.base_branch ?? "the base branch"}` : stage.kind === "mergeable" ? `mergeable, ${stage.reason}` : "");
    case "qa": {
      const runs = [...(newest?.merge_runs ?? []), ...(newest?.rungs ?? [])];
      return runs.length > 0 ? markedRuns(runs) : text(stage.kind === "no-qa-rungs" ? "the Repo has no QA rungs" : stage.reason);
    }
    case "done":
      return text(stage.reason);
  }
}

/** The time of a step that the work reached: the start, the end, or the done time of its row, the first signal of the Issue for Opened, and else the newest signal of the step, or for QA a later QA report, which gives no signal. */
function timeOf(step: Step, { started_at, done_at, ended, newest }: IssueDetail, own: IssueDetail["signals"]): number | null {
  if (step === "agent") return started_at;
  if (step === "done") return done_at;
  if (step === "ended") return ended?.ended_at ?? null;
  const at = own.at(step === "opened" ? 0 : -1)?.observed_at ?? null;
  return step === "qa" && newest !== null && newest.qa_at !== null ? Math.max(newest.qa_at, at ?? 0) : at;
}

const dayFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });
const timeFormat = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });
/** The cells of the glyph and the name of a step, of the date, and of the date with the time and the space after it. */
const nameWidth = 16;
const dateWidth = 7;
const whenWidth = dateWidth + 7;

/** The rows of the open Lifecycle: each step with its time and its summary, then its signals, oldest first. A date shows where the day changes from the row above. */
function stepLines(rows: LifecycleRows, size: number): Line[] {
  const { detail } = rows;
  let day = "";
  const when = (time: number | null, color: Token): Part[] => {
    if (time === null) return [{ text: " ".repeat(whenWidth) }];
    const shown = dayFormat.format(time);
    const date = shown === day ? "" : shown;
    day = shown;
    return [{ text: date.padEnd(dateWidth), color: "faint" }, { text: `${timeFormat.format(time)}  `, color }];
  };
  /** The parts from the column of the summary on, after the lead on their first line. */
  const row = (lead: Part[], parts: Part[]) => wrapParts(parts, size - nameWidth - whenWidth - 1).map((shown, at) => line([...(at === 0 ? lead : [{ text: " ".repeat(nameWidth + whenWidth) }]), ...shown], size));
  return steps.flatMap((step) => {
    const own = detail.signals.filter((signal) => signal.step === step);
    const state = stateOf(step, rows);
    const todo = state === "todo";
    const { glyph, color } = state === "now" ? nowMark(rows) : todo ? { glyph: "○", color: "faint" as const } : passedMark;
    const head: Part[] = [{ text: "  " }, { text: glyph, color }, { text: ` ${nameOf(step, detail)}`.padEnd(nameWidth - 3), color: todo ? "faint" : "text" }];
    return [
      ...row([...head, ...when(todo ? null : timeOf(step, detail, own), "muted")], todo ? [] : summaryOf(step, rows)),
      ...own.flatMap((signal) => row([{ text: " ".repeat(nameWidth) }, ...when(signal.observed_at, "faint")], [{ text: plain(signal.fact), color: "faint" }])),
    ];
  });
}

function failureLines({ sentence, pending, runs }: MergeFailure, selected: boolean, size: number): Line[] {
  const lead: Part[] = [selected ? { text: "› ", color: "accent", bold: true } : { text: "  " }, { text: "✕", color: "bad" }, { text: " " }];
  const words: Part[] = [{ text: plain(sentence), color: "bad" }];
  if (runs.length === 0) words.push({ text: "  " }, ...outcomeParts("pending"));
  const parts = wrapParts(words, size - 5);
  if (runs.length > 0 && pending.length > 0) parts.push(...wrapParts([{ text: `${plain(listed(pending.map(runName)))}  ` }, ...outcomeParts("pending")], size - 5));
  for (const run of runs) {
    if (!run.rerun?.reason) continue;
    const name = runs.length + pending.length > 1 ? `${runName(run)}: ` : "";
    parts.push(...wrapParts([...outcomeParts("failed"), { text: `  ${plain(name + run.rerun.reason)}`, color: "muted" }], size - 5));
  }
  return parts.map((row, at) => line([...(at === 0 ? lead : [{ text: "    " }]), ...row], size, selected));
}

/**
 * The Lifecycle of an Issue, `size` cells wide. The first line of `head` is its heading with the count of the steps that the work reached
 * and of the signals. Then comes the line of the steps with the marker of an open blocker, and the sentence of what happens now and who acts,
 * with its key beside it, or under it when it does not fit. `steps` has each step with its signals while the section is `open`. `selected`
 * marks the heading or the item. When QA offers a re-run or Done offers a close, `now` holds its sentence and actions apart from the heading.
 */
export function lifecycleLines(rows: LifecycleRows, open: boolean, selected: Stop, now: number, size: number): { head: Line[]; now: Line[]; item: ItemId | undefined; steps: Line[] } {
  const { detail, close } = rows;
  const reached = steps.filter((step) => stateOf(step, rows) !== "todo").length;
  const count = `${reached === steps.length ? "" : `${reached} of `}${counted(steps.length, "step")} · ${counted(detail.signals.length, "signal")}`;
  const headingSelected = selected === "lifecycle";
  const title: Part[] = [popupMarker(headingSelected), { text: open ? "▾" : "▸", color: "muted" }, { text: " Lifecycle", color: "accent", bold: true }];
  const headed: Part[] = [...title, { text: " ".repeat(Math.max(2, size - 1 - widthOf(title) - count.length)) }, { text: count, color: "faint" }];
  const heading = line(headed.map((part) => ({ ...part, button: { key: "return", item: "lifecycle" } })), size, headingSelected);

  const cells = folded.flatMap((step, at): Part[] => {
    const state = stateOf(step, rows);
    const name = nameOf(step, detail);
    const { glyph, color } = state === "now" ? nowMark(rows) : passedMark;
    const cell: Part = state === "todo" ? { text: `· ${name}`, color: "faint", whole: true } : state === "now" ? { text: `${glyph} ${name}`, color, bold: true, whole: true } : { text: ` ${name}`, whole: true };
    return [...(at === 0 ? [] : [{ text: " ›", color: "faint" as const, whole: true }, { text: " " }]), ...(state === "done" ? [{ text: glyph, color }] : []), cell];
  });
  const blocked: Part[] = detail.blockers.length > 0 ? [{ text: "  " }, { text: "blocked", color: "warn", whole: true }] : [];
  const strip = wrapParts([...cells, ...blocked], size - 3).map((parts) => line([{ text: "  " }, ...parts], size));
  if (!open && detail.ended !== undefined && detail.newest !== null) {
    const progress = runWords(detail.newest.merge_runs.filter(({ state }) => state !== "failed"));
    if (progress !== "") strip.push(...wrapParts([{ text: `QA: ${plain(progress)}`, color: "muted" }], size - 5).map((parts) => line([{ text: "    " }, ...parts], size)));
  }

  const expanded = open ? [line([], size), ...stepLines(rows, size)] : [];
  const rerun = rerunItem(rows.stored, detail, rows.agent);
  if (rerun !== undefined) {
    const itemSelected = selected === lifecycleItemId;
    const itemLines = failureLines(rerun.failure, itemSelected, size);
    if (rerun.actions !== undefined) itemLines.push(...actionLines(rerun.actions, itemSelected, size));
    return { head: [heading, ...strip], now: itemLines, item: rerun.id, steps: expanded };
  }

  const { mark, text, hint } = sentence(rows, now);
  const room = size - 5;
  const said = wrapParts(text, room);
  const key = hint === undefined ? [] : hintParts([hint]);
  const gap = room - widthOf(said.at(-1) ?? []) - widthOf(key);
  const beside = key.length > 0 && gap >= 2;
  const chosen = selected === close?.id;
  const lead = [popupMarker(chosen), { text: mark.glyph, color: mark.color }, { text: " " }];
  const words = said.map((parts, at) =>
    line([...(at === 0 ? lead : [{ text: "    " }]), ...parts, ...(beside && at === said.length - 1 ? [{ text: " ".repeat(gap) }, ...key] : [])], size, chosen),
  );
  if (key.length > 0 && !beside) words.push(line([{ text: "    " }, ...key], size, chosen));
  if (close === undefined) return { head: [heading, ...strip, ...words], now: [], item: undefined, steps: expanded };
  return { head: [heading, ...strip], now: [...words, ...actionLines(close, chosen, size)], item: close.id, steps: expanded };
}
