import { expect, test } from "bun:test";
import type { MergeAction } from "../../../src/core/merge.ts";
import type { Climb, Stage } from "../../../src/core/stage.ts";
import { type AgentFacts, type AgentState, agentState, canResume, type Contact, type Subject } from "../../../src/telemetry/agent.ts";

const climb: Climb = { pull_request_id: 1, commit: "abc1234", rung: { id: 1, name: "dev" } };
const stages = {
  ready: { kind: "ready", reason: "no agent yet" },
  blocked: { kind: "blocked", blockers: ["#169"], reason: "blocked by #169" },
  started: { kind: "started", reason: "the agent has opened no PR" },
  conflict: { kind: "conflict", pull_request_id: 1, base: "develop", reason: "conflicts with develop" },
  behind: { kind: "behind", pull_request_id: 1, base: "develop", reason: "behind develop, and the Repo requires an up-to-date branch" },
  ci: { kind: "ci", failed: false, reason: "waiting for CI: check test is running" },
  ciFailed: { kind: "ci", failed: true, reason: "check test failed" },
  mergeCi: { kind: "merge-ci", failed: false, reason: "waiting for the workflow runs that the merge starts" },
  mergeCiFailed: { kind: "merge-ci", failed: true, reason: "workflow release.yml failed on the merge commit" },
  inReview: { kind: "in-review", reason: "a thread waits for its answer" },
  mergeable: { kind: "mergeable", pull_request_id: 1, reason: "approved by alice" },
  merged: { kind: "merged", next: climb, reason: "waiting for dev" },
  qa: { kind: "qa", rung: "dev", climb, reason: "waiting for the QA report on dev" },
  qaCheck: { kind: "qa-check", rung: "dev", climb, check: { qa_run_id: 1, command: "./check.sh" }, reason: "QA passed on dev, waiting for the QA check" },
  qaFailed: { kind: "qa-failed", rung: "dev", reason: "QA failed on dev" },
  qaPassed: { kind: "qa-passed", rung: "dev", next: { ...climb, rung: { id: 2, name: "prod" } }, reason: "QA passed on dev" },
} satisfies Record<string, Stage>;

/** The subject of an Issue in the stage. The merge action is null for each stage other than mergeable. */
const work = (stage: Stage, merge: MergeAction["kind"] | null = null, olderOpen = false): Subject => ({ kind: "work", stage, olderOpen, merge });
const idle: Contact = { kind: "idle" };
/** An agent that took its first prompt, has each fact, and that telemetry cannot resume. */
const settled: AgentFacts = { contact: idle, firstPrompt: true, undelivered: false, resumable: false };
const working: AgentState = { kind: "working" };
const needsYou = (reason: Extract<AgentState, { kind: "needs_you" }>["reason"]): AgentState => ({ kind: "needs_you", reason });

test.each<{ name: string; facts: Partial<AgentFacts>; subject: Subject; state: AgentState }>([
  { name: "a turn that runs in a stage that waits for the agent", facts: { contact: { kind: "working" } }, subject: work(stages.started), state: working },
  { name: "idle while CI runs", facts: {}, subject: work(stages.ci), state: working },
  { name: "idle and mergeable when the fact tells it to turn on auto-merge, from merge = auto, a yes for the PR, or a yes for the Repo", facts: {}, subject: work(stages.mergeable, "auto"), state: working },
  { name: "idle and mergeable after a no of the user, so the user merges", facts: {}, subject: work(stages.mergeable, "leave"), state: working },
  { name: "idle while a workflow run that its merge started runs", facts: {}, subject: work(stages.mergeCi), state: working },
  { name: "idle and merged", facts: {}, subject: work(stages.merged), state: working },
  { name: "idle with QA passed", facts: {}, subject: work(stages.qaPassed), state: working },
  { name: "idle while its QA check waits for telemetry", facts: {}, subject: work(stages.qaCheck), state: working },
  { name: "idle and blocked", facts: {}, subject: work(stages.blocked), state: working },
  { name: "idle with a fact that it did not get yet", facts: { undelivered: true }, subject: work(stages.started), state: working },
  { name: "idle before its first prompt", facts: { firstPrompt: false }, subject: work(stages.started), state: working },
  { name: "idle and started with an older PR open", facts: {}, subject: work(stages.started, null, true), state: working },
  { name: "idle with each fact and started", facts: {}, subject: work(stages.started), state: needsYou("stuck") },
  { name: "idle with each fact and a PR that conflicts with its base branch", facts: {}, subject: work(stages.conflict), state: needsYou("stuck") },
  { name: "idle with each fact and a PR behind its base branch", facts: {}, subject: work(stages.behind), state: needsYou("stuck") },
  { name: "idle with the fact of a conflict that it did not get yet", facts: { undelivered: true }, subject: work(stages.conflict), state: working },
  { name: "idle with the fact of a PR behind its base branch that it did not get yet", facts: { undelivered: true }, subject: work(stages.behind), state: working },
  { name: "idle with each fact and CI failed", facts: {}, subject: work(stages.ciFailed), state: needsYou("stuck") },
  { name: "idle with each fact and a failed workflow run that its merge started", facts: {}, subject: work(stages.mergeCiFailed), state: needsYou("stuck") },
  { name: "idle with each fact and in review with a thread that waits for its answer", facts: {}, subject: work(stages.inReview), state: needsYou("stuck") },
  { name: "idle with each fact in QA", facts: {}, subject: work(stages.qa), state: needsYou("stuck") },
  { name: "idle with each fact and QA failed", facts: {}, subject: work(stages.qaFailed), state: needsYou("stuck") },
  { name: "idle with each fact and mergeable when the fact tells it to ask the user, and no answer is stored", facts: {}, subject: work(stages.mergeable, "ask"), state: needsYou("stuck") },
  { name: "an idle review agent", facts: {}, subject: { kind: "review" }, state: needsYou("stuck") },
  { name: "an idle agent whose work is each done, with each done fact", facts: {}, subject: { kind: "done" }, state: needsYou("stuck") },
  { name: "an idle agent whose work is each done, before it got its done fact", facts: { undelivered: true }, subject: { kind: "done" }, state: working },
  { name: "a question of the harness", facts: { contact: { kind: "needs_user", reason: "question" } }, subject: work(stages.ci), state: needsYou("question") },
  { name: "a permission prompt of the harness", facts: { contact: { kind: "needs_user", reason: "permission" } }, subject: work(stages.ci), state: needsYou("permission") },
  { name: "a sign-in of the harness", facts: { contact: { kind: "needs_user", reason: "auth" } }, subject: { kind: "review" }, state: needsYou("auth") },
  { name: "lost while telemetry can resume it", facts: { contact: { kind: "lost" }, resumable: true }, subject: work(stages.started), state: working },
  { name: "lost when telemetry cannot resume it", facts: { contact: { kind: "lost" } }, subject: work(stages.ci), state: needsYou("lost") },
])("$name gives $state.kind", ({ facts, subject, state }) => {
  expect(agentState({ ...settled, ...facts }, subject)).toEqual(state);
});

const row = { session: "s7", block: "block:2" };
const resume = { autoResume: true, rexFound: true, resumed: [{ session: "s3", from: "block:1", moved: true }] };
/** The resume of the agent of `row` from the tab `block:1` to the tab `block:2`. */
const moved = { session: "s7", from: "block:1", moved: true };

test.each([
  { name: "an agent with a session, auto_resume, and rex, that telemetry did not resume yet", row, resume, can: true },
  { name: "an agent in the tab that a resume moved it to", row, resume: { ...resume, resumed: [moved] }, can: false },
  { name: "an agent whose resume failed", row, resume: { ...resume, resumed: [{ ...moved, from: "block:2", moved: false }] }, can: false },
  { name: "an agent in a tab of a resume by the user after the resume of telemetry", row: { ...row, block: "block:3" }, resume: { ...resume, resumed: [moved] }, can: false },
  { name: "a row older than the resume, in the tab that the resume moved the agent from", row: { ...row, block: "block:1" }, resume: { ...resume, resumed: [moved] }, can: true },
  { name: "auto_resume = false", row, resume: { ...resume, autoResume: false }, can: false },
  { name: "telemetry that runs with no rex, or does not run", row, resume: { ...resume, rexFound: false }, can: false },
  { name: "an agent with no session", row: { ...row, session: null }, resume, can: false },
])("telemetry can resume $name: $can", ({ row, resume, can }) => {
  expect(canResume(row, resume)).toBe(can);
});
