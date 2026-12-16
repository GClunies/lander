import writingSkill from "../../skills/lander-writing/SKILL.md" with { type: "text" };
import type { Config } from "../core/config/load.ts";
import type { HarnessName } from "../core/config/user-file.ts";
import type { IssueRow, SignalRow } from "../core/mission.ts";
import type { ProjectIssue, ProjectRow } from "../core/project.ts";
import { kindOf } from "../core/config/kind-of.ts";
import type { RungSettings } from "../core/rungs.ts";
import type { FactsWrite, PullRead } from "./pull-request.ts";
import { waitInterval } from "./rungs.ts";

/**
 * What a new mission works on: one Issue, one request with no Issue, the open Issues of a Project that no mission has, or one open PR
 * that the mission takes over, whose head branch is in a GitHub repository, with the write of the facts of its head that the start read.
 * Each Issue is one payload, and the PR is one payload with no Issue.
 */
export type Assignment =
  | { readonly kind: "issue"; readonly issue: IssueRow }
  | { readonly kind: "request"; readonly request: string }
  | { readonly kind: "project"; readonly project: ProjectRow; readonly issues: readonly ProjectIssue[] }
  | { readonly kind: "pull_request"; readonly pull: PullRead & { readonly head: { readonly repo: string } }; readonly facts: FactsWrite };

/** The end of the line of a signal whose delivery started and did not finish, because telemetry stopped during it. */
const repeatMark = "(can be a repeat: telemetry stopped during its delivery)";

const signalRule = `Only signals from GitHub and Linear move a payload to its next stage. You cannot mark a payload merged, deployed, or landed. Lander delivers each new signal to you as one line with the ID of the signal, the fact, and a link, for example: [signal 7] check \`test\` failed on PR 12: https://github.com/acme/data/pull/12. A line that ends with ${repeatMark} can give a fact that you got before.`;

/**
 * The line of a signal in a delivery: the ID of the signal, so a mission can tell two copies of one fact from two signals with the same
 * text, the fact, and its link. The line of an interrupted delivery ends with the mark of a fact that can be a repeat.
 */
export function factLine({ id, fact, url, interrupted }: SignalRow): string {
  return `[signal ${id}] ${fact}: ${url}${interrupted ? ` ${repeatMark}` : ""}`;
}

export const parallelRule = "Split the work into as many parallel parts as possible, for speed and for a small context in each part.";
const reviewRule =
  "Answer each review thread on your PRs, from a person or a bot, with a change, a reply, or both. You need no approval of the user to reply in a thread on your PRs.";
const mergeRule =
  "Lander tells you when a PR is mergeable: CI passed, and each review thread has an answer. Then turn on auto-merge with `gh pr merge --auto`, so that GitHub decides the merge. Do not merge a PR before Lander tells you that it is mergeable.";
const closeRule =
  "Lander follows a PR only when GitHub or Linear links it to its Issue as a PR that closes the Issue. For example, write `Closes #12` or `Closes DATA-12` in the PR body.";

/**
 * The climb after the merge and the promotion that the team prefers for each rung that has one, from the `.lander.toml` of the Repo.
 * A Repo whose rungs have no promotion gives no line, because the mission does nothing for them.
 */
function promotionLines(rungs: readonly RungSettings[]): string[] {
  const preferred = rungs.flatMap(({ name, promote }) => {
    const preference = kindOf("promote", promote.kind).preference(promote);
    return preference === undefined ? [] : [`- ${name}: ${preference}.`];
  });
  if (preferred.length === 0) return [];
  return [
    "",
    `After the merge, the merge commit climbs the rungs ${rungs.map(({ name }) => name).join(", ")}. Lander tells you when it can go to a rung, and when it is live there. To promote it, the team prefers:`,
    ...preferred,
  ];
}

/**
 * The fact of a wait for a rung, what done means for QA on each rung, and the QA that the team prefers there, from the `.lander.toml` of
 * the Repo and the QA skill of the harness. The harness chooses how to run the QA. A Repo with no rungs gives no line.
 */
function qaLines(rungs: readonly RungSettings[], qaSkill: string | undefined): string[] {
  if (rungs.length === 0) return [];
  return [
    "",
    `While the merge commit waits for a rung, Lander tells you every ${waitInterval / 60_000} minutes that it is not live there yet, so check why, and tell the user only when something looks wrong.`,
    "When the merge commit is live on a rung, Lander tells you. Then check the live change there. QA passes when the change meets each acceptance criterion of its Issue on the rung, with no failure and no warning. You choose how to run the QA. For QA, the team prefers:",
    ...rungs.map(({ name, qa }) => `- ${name}: ${kindOf("qa", qa.kind).preference(qa, qaSkill) ?? "no method, so choose how to check the change"}.`),
    'Lander needs one QA report for the live commit on each rung, with its evidence: each command that the QA ran, and its output. Run `lander qa report <the URL of the Issue> <rung> pass|fail`, and give the evidence on stdin, one JSON object on each line, for example: {"command": "curl -fsS https://dev.example.com/health", "output": "ok"}. Lander refuses a report with no evidence, and a report for a rung where the merge commit is not live or has a report already.',
    "Then post the evidence to the Issue in one comment, with the writing skill for Issue text.",
    "After a QA failure, open a fix PR for the same Issue. After the fix merges, its merge commit climbs again from the first rung.",
  ];
}

/** The skills of the harness that the user prefers. With no writing skill in the config, the writing skill of Lander applies. */
type Skills = Pick<Config["harness"][HarnessName], "work_skill" | "qa_skill" | "writing_skill">;

/** The writing skill that the user prefers for the texts `what`, as a preference. With no writing skill in the config, the writing skill of Lander follows the prompt, so this goes last. */
export function writingPreference(what: string, writing_skill: Skills["writing_skill"]): string[] {
  const writing = writing_skill === undefined ? "the writing skill of Lander, at the end of this prompt" : `the skill \`${writing_skill}\``;
  return [`For ${what}, the user prefers ${writing}.`, ...(writing_skill === undefined ? ["", writingSkill.trimEnd()] : [])];
}

/** The skills that the user prefers, as preferences. The harness decides how to use each one. */
function preferences({ work_skill, writing_skill }: Skills): string[] {
  return [
    ...(work_skill === undefined ? [] : [`For the work, the user prefers the skill \`${work_skill}\`.`]),
    ...writingPreference("each PR title, PR body, thread reply, and Issue text", writing_skill),
  ];
}

/** The count of the Issues, for example "1 Issue" or "3 Issues". */
export function issueCount(issues: readonly unknown[]): string {
  return `${issues.length} ${issues.length === 1 ? "Issue" : "Issues"}`;
}

/** The link that telemetry follows from a PR to a payload with no Issue: the head branch of the PR is the branch of the worktree. */
function branchRule(branch: string): string {
  return `Lander follows a PR only when its head branch is \`${branch}\`, the branch of your worktree. Open each PR of the payload from that branch.`;
}

/**
 * The payloads and what done means, in the Repo and on the branch of the worktree. A Project mission also gets its blocked-by links and its
 * ready payloads, and the help to define the links when its Issues have none.
 */
function payloadLines(repo: string, branch: string, assignment: Assignment): string[] {
  switch (assignment.kind) {
    case "issue": {
      const { issue } = assignment;
      return [`Your payload is the Issue ${issue.key} of the Repo ${repo}: ${issue.title}`, issue.url, "", issue.body, "", "The payload is done when the change meets each acceptance criterion of the Issue.", closeRule];
    }
    case "request":
      return [`Your payload is this request in the Repo ${repo}:`, "", assignment.request, "", "The payload is done when the change does what the request asks.", branchRule(branch)];
    case "pull_request": {
      const { pull } = assignment;
      return [
        `Your payload is the PR ${pull.github_repo}#${pull.number} of the Repo ${repo}: ${pull.title}`,
        pull.change.url,
        "",
        pull.body,
        "",
        "The payload is done when the change of the PR does what its title and body ask.",
        `Lander follows this PR. Its head branch is \`${pull.head.branch}\` of the GitHub repository ${pull.head.repo}. Bring that branch into your worktree, and push each change of the PR to it. Open no new PR for this change.`,
        `Lander follows another PR of the payload, for example a fix PR, only when its head branch is \`${branch}\`, the branch of your worktree. Open each other PR of the payload from that branch.`,
      ];
    }
    case "project": {
      const { project, issues } = assignment;
      const ready = issues.filter((issue) => issue.ready).map((issue) => issue.key);
      return [
        `Your payloads are ${issueCount(issues)} of the Project ${project.title} in the Repo ${repo}: ${project.url}`,
        ...issues.flatMap((issue) => ["", `${issue.key} ${issue.title}`, issue.url, ...(issue.blockers.length === 0 ? [] : [`Blocked by ${issue.blockers.join(", ")}.`]), "", issue.body]),
        "",
        "Each payload is done when its change meets each acceptance criterion of its Issue. Open one PR for each Issue.",
        closeRule,
        "",
        `A payload is ready when no Issue blocks it. Ready now: ${ready.length === 0 ? "none" : ready.join(", ")}. Lander tells you when another payload is ready.`,
        ...(issues.some((issue) => issue.blockers.length > 0) ? [] : ["", "The Issues have no blocked-by links. Before the work starts, help the user define them in the Tracker."]),
      ];
    }
  }
}

/**
 * The first prompt: the payloads, what done means, the rules of the signals, of the review threads, and of the merge, the promotion
 * and the QA that the team prefers for each rung, the QA report that Lander needs, the guidance on parallel parts, and the skills that
 * the user prefers. A Project mission also gets its second result, no Rex tab for a subagent, and the payloads one at a time when
 * `subagents`, the `probes` fact of the harness, is false. The prompt states no stage and no method.
 */
export function firstPrompt(repo: string, branch: string, assignment: Assignment, subagents: boolean, skills: Skills, rungs: readonly RungSettings[]): string {
  const project = assignment.kind === "project" ? [...(subagents ? [] : ["The harness has no subagents, so execute the payloads one at a time."]), "Open no Rex tab for a subagent."] : [];
  return [
    ...payloadLines(repo, branch, assignment),
    "",
    signalRule,
    "",
    reviewRule,
    "",
    mergeRule,
    ...promotionLines(rungs),
    ...qaLines(rungs, skills.qa_skill),
    "",
    parallelRule,
    ...project,
    "",
    ...preferences(skills),
  ].join("\n");
}
