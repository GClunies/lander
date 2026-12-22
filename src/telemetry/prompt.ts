import writingSkill from "../../skills/lander-writing/SKILL.md" with { type: "text" };
import type { Gates } from "../core/config/gates.ts";
import type { Config } from "../core/config/load.ts";
import type { HarnessName } from "../core/config/user-file.ts";
import type { IssueRow, SignalRow } from "../core/agent.ts";
import type { ProjectIssue, ProjectRow } from "../core/project.ts";
import { kindOf } from "../core/config/kind-of.ts";
import type { RungSettings } from "../core/rungs.ts";
import type { FactsWrite, PullRead } from "./pull-request.ts";
import { waitInterval } from "./rungs.ts";

/**
 * What a new agent works on: one Issue, one request with no Issue, the open Issues of a Project that no agent has, or one open PR
 * that the agent takes over, whose head branch is in a GitHub repository, with the write of the facts of its head that the start read.
 * Each Issue is one row of `work`, and the PR is the request of one row of `work`.
 */
export type Assignment =
  | { readonly kind: "issue"; readonly issue: IssueRow }
  | { readonly kind: "request"; readonly request: string }
  | { readonly kind: "project"; readonly project: ProjectRow; readonly issues: readonly ProjectIssue[] }
  | { readonly kind: "pull_request"; readonly pull: PullRead & { readonly head: { readonly repo: string } }; readonly facts: FactsWrite };

/** The end of the line of a signal whose delivery started and did not finish, because telemetry stopped during it. */
const repeatMark = "(can be a repeat: telemetry stopped during its delivery)";

const signalRule = `Only signals from GitHub and Linear move an Issue or request to its next stage. You cannot mark it merged, deployed, or landed. Lander delivers each new signal to you as one line with the ID of the signal, the fact, and a link, for example: [signal 7] check \`test\` failed on PR 12: https://github.com/acme/data/pull/12. A line that ends with ${repeatMark} can give a fact that you got before.`;

/**
 * The line of a signal in a delivery: the ID of the signal, so an agent can tell two copies of one fact from two signals with the same
 * text, the fact, and its link. The line of an interrupted delivery ends with the mark of a fact that can be a repeat.
 */
export function factLine({ id, fact, url, interrupted }: SignalRow): string {
  return `[signal ${id}] ${fact}: ${url}${interrupted ? ` ${repeatMark}` : ""}`;
}

export const parallelRule = "Split the work into as many parallel parts as possible, for speed and for a small context in each part.";
/**
 * How an agent asks the user a question of a gate. A harness reports the wait as a question only while its own question tool waits, so a
 * question in plain chat shows the agent as idle on the board.
 */
export const askRule = "Ask with your own tool that asks the user a question, so that the tab shows that you wait for the user.";
const reviewRule =
  "Answer each review thread on your PRs, from a person or a bot, with a change, a reply, or both. You need no approval of the user to reply in a thread on your PRs.";

/**
 * When to turn on auto-merge, for the merge gate of the Repo. With "ask", the agent asks the user in its tab, and the harness shows the
 * wait as a question. A promotion PR has no merge gate, because the gate promote_prod decides when it is mergeable.
 */
function mergeRule(merge: Gates["merge"], rungs: readonly RungSettings[]): string {
  const promotes = rungs.some(({ promote }) => kindOf("promote", promote.kind).pullRequests !== undefined);
  const rule =
    merge === "auto"
      ? ['The merge gate of this Repo is "auto". So when Lander tells you that a PR is mergeable, turn on auto-merge with `gh pr merge --auto`, so that GitHub decides the merge.']
      : [
          `The merge gate of this Repo is "ask". So when Lander tells you that a PR is mergeable, ask the user in this tab whether to turn on auto-merge, with yes and no. ${askRule} Run \`gh pr merge --auto\` only after a yes, so that GitHub decides the merge. After a no, leave the merge to the user.`,
          ...(promotes ? ["A promotion PR has no merge gate, so turn on auto-merge for it with `gh pr merge --auto` when Lander tells you that it is mergeable."] : []),
        ];
  return ["Lander tells you when a PR is mergeable: CI passed, and each review thread has an answer.", ...rule, "Do not merge a PR before Lander tells you that it is mergeable."].join(" ");
}

const closeRule =
  "Lander follows a PR only when GitHub or Linear links it to its Issue as a PR that closes the Issue. For example, write `Closes #12` or `Closes DATA-12` in the PR body.";
/** The board shows the first comment of the agent on an Issue as the account of its approach, so the user can question it while the work can still change. */
const approachRule =
  "Before you start to verify an Issue, post a short account of your approach to it as your first comment on that Issue, with the writing skill for Issue text. Do not wait for an answer, and go on with the work. The user reads the account on the board, and answers in this Rex tab.";

/**
 * The climb after the merge and the promotion that the team prefers for each rung that has one, from the `.lander.toml` of the Repo.
 * A Repo whose rungs have no promotion gives no line, because the agent does nothing for them.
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

/** The link that telemetry follows from a PR to a request: the head branch of the PR is the branch of the worktree. */
function branchRule(branch: string): string {
  return `Lander follows a PR only when its head branch is \`${branch}\`, the branch of your worktree. Open each PR of the request from that branch.`;
}

/**
 * The Issues or the request, and what done means, in the Repo and on the branch of the worktree. An Issue agent and a Project agent also get
 * the account of the approach that they post on each Issue, and a Project agent gets its blocked-by links and its ready Issues.
 */
function workLines(repo: string, branch: string, assignment: Assignment): string[] {
  switch (assignment.kind) {
    case "issue": {
      const { issue } = assignment;
      return [`Your Issue is ${issue.key} of the Repo ${repo}: ${issue.title}`, issue.url, "", issue.body, "", "The Issue is done when the change meets each of its acceptance criteria.", closeRule, "", approachRule];
    }
    case "request":
      return [`Your request in the Repo ${repo}:`, "", assignment.request, "", "The request is done when the change does what it asks.", branchRule(branch)];
    case "pull_request": {
      const { pull } = assignment;
      return [
        `Your PR is ${pull.github_repo}#${pull.number} of the Repo ${repo}: ${pull.title}`,
        pull.change.url,
        "",
        pull.body,
        "",
        "The PR is done when its change does what its title and body ask.",
        `Lander follows this PR. Its head branch is \`${pull.head.branch}\` of the GitHub repository ${pull.head.repo}. Bring that branch into your worktree, and push each change of the PR to it. Open no new PR for this change.`,
        `Lander follows another PR for this work, for example a fix PR, only when its head branch is \`${branch}\`, the branch of your worktree. Open each other PR from that branch.`,
      ];
    }
    case "project": {
      const { project, issues } = assignment;
      const ready = issues.filter((issue) => issue.ready).map((issue) => issue.key);
      return [
        `Your work is the ${issueCount(issues)} of the Project ${project.title} in the Repo ${repo}: ${project.url}`,
        ...issues.flatMap((issue) => ["", `${issue.key} ${issue.title}`, issue.url, ...(issue.blockers.length === 0 ? [] : [`Blocked by ${issue.blockers.join(", ")}.`]), "", issue.body]),
        "",
        "Each Issue is done when its change meets each of its acceptance criteria. Open one PR for each Issue.",
        closeRule,
        "",
        approachRule,
        "",
        `An Issue is ready when no Issue blocks it. Ready now: ${ready.length === 0 ? "none" : ready.join(", ")}. Lander tells you when another Issue is ready.`,
      ];
    }
  }
}

/**
 * The first prompt: the Issues or the request, what done means, the account of the approach on each Issue, the rules of the signals, of
 * the review threads, and of the merge with the merge gate `merge` of the Repo, the promotion and the QA that the team prefers for each
 * rung, the QA report that Lander needs, the guidance on parallel parts, and the skills that the user prefers. A Project agent also gets
 * its second result, no Rex tab for a subagent, and the Issues one at a time when `subagents`, the fact that `subagents()` of the harness
 * gives, is false. The prompt states no stage and no method. The agent keeps the gate of its first prompt for its life.
 */
export function firstPrompt(
  repo: string,
  branch: string,
  assignment: Assignment,
  subagents: boolean,
  skills: Skills,
  rungs: readonly RungSettings[],
  merge: Gates["merge"],
): string {
  const project = assignment.kind === "project" ? [...(subagents ? [] : ["The harness has no subagents, so execute the Issues one at a time."]), "Open no Rex tab for a subagent."] : [];
  return [
    ...workLines(repo, branch, assignment),
    "",
    signalRule,
    "",
    reviewRule,
    "",
    mergeRule(merge, rungs),
    ...promotionLines(rungs),
    ...qaLines(rungs, skills.qa_skill),
    "",
    parallelRule,
    ...project,
    "",
    ...preferences(skills),
  ].join("\n");
}
