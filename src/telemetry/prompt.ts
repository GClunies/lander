import type { Gates } from "../core/config/gates.ts";
import type { Config } from "../core/config/load.ts";
import { installCommand } from "../core/config/skills.ts";
import { type HarnessName, landerWriting, type SkillName } from "../core/config/user-file.ts";
import type { IssueRow, SignalRow } from "../core/agent.ts";
import type { ProjectIssue, ProjectRow } from "../core/project.ts";
import { kindOf } from "../core/config/kind-of.ts";
import type { RungSettings } from "../core/rungs/rungs.ts";
import type { FactsWrite } from "./pull-request/facts.ts";
import type { PullRead } from "./pull-request/pull-request.ts";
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

const messageHeader = "[Lander] Automatic message, not from the user.";

const signalRule = [
  "Only signals from GitHub and Linear move an Issue or request to its next stage. You cannot mark it merged, deployed, or landed.",
  "Lander watches GitHub and Linear for you, and sends you a signal when your Issue or PR needs action.",
  `Each message starts with \`${messageHeader}\`, then one block for each signal, with a blank line between blocks: \`Signal <id> from <origin>, for <work>: <fact>\`, \`Do: <next step>\`, and \`Link: <url>\`.`,
  `A Signal line that ends with ${repeatMark} can give a fact that you got before.`,
].join(" ");

const sentence = (text: string) => (text.endsWith(".") ? text : `${text}.`);

function signalBlock({ id, origin, target, fact, action, url, interrupted }: SignalRow): string {
  return [
    `Signal ${id} from ${origin}, for ${target}: ${sentence(fact)}${interrupted ? ` ${repeatMark}` : ""}`,
    `Do: ${sentence(action)}`,
    `Link: ${url}`,
  ].join("\n");
}

/** Format one delivery in signal order, marking only the signals whose previous delivery did not finish. */
export function signalMessage(signals: readonly SignalRow[]): string {
  return [messageHeader, ...signals.map(signalBlock)].join("\n\n");
}

export const parallelRule = "Split the work into as many parallel parts as possible, for speed and for a small context in each part.";
/**
 * How an agent asks the user a question of a gate. A harness reports the wait as a question only while its own question tool waits, so the
 * board shows no question for a question in plain chat.
 */
export const askRule = "Ask with your own tool that asks the user a question, so that the tab shows that you wait for the user.";
const reviewRule =
  "Answer each review thread on your PRs, from a person or a bot, with a change, a reply, or both. You need no approval of the user to reply in a thread on your PRs.";

/**
 * What to do when a PR is mergeable. The Do line names the merge action of the PR at the time that telemetry writes it, from the
 * merge gate and the stored answers, so an answer reaches each agent that runs. To ask, the agent asks the user in its tab, and the harness
 * shows the wait as a question. The agent records the answer with `lander merge answer`.
 */
const mergeRule = [
  "Lander tells you when a PR is mergeable: CI passed, and each review thread has an answer.",
  "The `Do:` line tells you what to do: turn on auto-merge with `gh pr merge --auto`, leave the merge to the user and ask nothing, or ask the user whether to turn on auto-merge.",
  `To ask, offer only the answers that the \`Do:\` line names, from this PR only, every PR of this Repo, and no. ${askRule}`,
  "Then record the answer with `lander merge answer <the URL of the PR> pr|repo|no`: pr for this PR only, repo for every PR of this Repo, and no for no. Lander keeps the answer, so no agent asks again about that PR, and after repo, no agent of this Repo asks again.",
  "After pr or repo, run `gh pr merge --auto`, so that GitHub decides the merge. After no, leave the merge to the user.",
  "Do not merge a PR before Lander tells you that it is mergeable.",
].join(" ");

/** Repos differ about force pushes, so the agent updates its branch as the Repo says. Lander runs no git in the worktree of an agent. */
const baseRule =
  "When Lander tells you that a PR conflicts with its base branch or is behind it, update the branch from the base branch as the agent instructions of this Repo say (rebase if they say nothing), resolve the conflicts, run the checks, and push.";

/** Lander states what the agent owes after the merge, and not how to do it. */
const mergeRunsRule =
  "After a PR of yours merges, Lander waits for each workflow run of the event `push` on its merge commit, and tells you when one fails. Then find out why it failed, and run it again, open a fix PR, or ask the user in this tab what to do, with your question tool.";

const closeRule =
  "Lander follows a PR only when GitHub or Linear links it to its Issue as a PR that closes the Issue. For example, write `Closes #12` or `Closes DATA-12` in the PR body.";
/**
 * Agents tend to give up on a hard Issue and misjudge how hard it is. An agent that stops early sits idle with no PR, and the user sees no
 * reason, so the agent owes each Issue and asks the user with its question tool, which the board shows as a question.
 */
const oweRule =
  "You owe each Issue that this prompt gives you. Do not drop an Issue, or meet only part of its acceptance criteria, because it looks hard or too large. If you think you cannot finish an Issue, ask the user in this tab how to go on, with your question tool, and wait for the answer.";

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

/** The skills of the harness that the user prefers. */
type Skills = Pick<Config["harness"][HarnessName], "work_skill" | "qa_skill" | "writing_skill">;

/**
 * The writing skill that the user prefers for the texts `what`, as a preference. The writing skill of Lander comes with the command that
 * installs it, so an agent that does not have it can get it.
 */
export function writingPreference(what: string, writing_skill: SkillName): string[] {
  return [
    `For ${what}, the user prefers the skill \`${writing_skill}\`.`,
    ...(writing_skill === landerWriting ? [`If you do not have it, install it with \`${installCommand(writing_skill)}\`.`] : []),
  ];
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

/** The branch of the worktree, so that the agent does not guess it when it publishes a PR (`PROD-AGENT-049`). */
function branchLine(branch: string): string {
  return `The branch of your worktree is \`${branch}\`.`;
}

/** The link that telemetry follows from a PR to a request: the head branch of the PR is the branch of the worktree. */
function branchRule(branch: string): string {
  return `Lander follows a PR only when its head branch is \`${branch}\`, the branch of your worktree. Open each PR of the request from that branch.`;
}

/**
 * The Issues or the request, and what done means, in the Repo and on the branch of the worktree. An Issue agent and a Project agent also get
 * the rule that they owe each Issue, and a Project agent gets its blocked-by links and its ready Issues.
 */
function workLines(repo: string, branch: string, assignment: Assignment): string[] {
  switch (assignment.kind) {
    case "issue": {
      const { issue } = assignment;
      return [`Your Issue is ${issue.key} of the Repo ${repo}: ${issue.title}`, issue.url, "", issue.body, "", "The Issue is done when the change meets each of its acceptance criteria.", closeRule, `${branchLine(branch)} Open the PR from that branch.`, oweRule];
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
        branchLine(branch),
        oweRule,
        "",
        `An Issue is ready when no Issue blocks it. Ready now: ${ready.length === 0 ? "none" : ready.join(", ")}. Lander tells you when another Issue is ready.`,
      ];
    }
  }
}

/**
 * The command with which the agent ends itself, with the closing report on stdin: it names the Issue, the first Issue of a Project, the PR
 * that the agent took over, or for a request the merged PR, which the agent knows only at done.
 */
function endCommand(assignment: Assignment): string {
  switch (assignment.kind) {
    case "issue":
      return `lander end ${assignment.issue.url}`;
    case "project":
      return `lander end ${assignment.issues[0]?.url ?? "<the URL of one of your Issues>"}`;
    case "pull_request":
      return `lander end ${assignment.pull.change.url}`;
    case "request":
      return "lander end <the URL of your merged PR>";
  }
}

/**
 * The Issue that the agent names in `lander follow-up`: its Issue, or for a Project the Issue that the follow-up belongs to. A request and a
 * PR that the agent took over have no detail pane that shows a follow-up, so they have none.
 */
function followUpIssue(assignment: Assignment): string | undefined {
  switch (assignment.kind) {
    case "issue":
      return assignment.issue.url;
    case "project":
      return "<the URL of the Issue that it belongs to>";
    case "pull_request":
    case "request":
      return undefined;
  }
}

/**
 * What the agent does until done and at done: each turn that ends before done states what the work waits for and on whom, and at the done
 * fact the agent runs the after-merge steps of the agent instructions of the Repo, keeps nothing in its worktree that must outlive it, does
 * each step that it can do itself, writes its closing report, adds what is still open as follow-ups, and ends with `lander end` under the
 * gate `end_agent` of the Repo. With "ask", it asks the user in its tab before it adds them, because the user can ask for one of them in that
 * chat. Work with no Issue has no follow-up, so its closing report
 * names what is still open.
 */
function endLines(assignment: Assignment, gate: Gates["end_agent"]): string[] {
  const each = assignment.kind === "project" ? "each of your Issues" : assignment.kind === "issue" ? "the Issue" : "the request";
  const command = `\`${endCommand(assignment)}\``;
  const followUp = followUpIssue(assignment);
  const open =
    followUp === undefined
      ? []
      : [
          `${gate === "auto" ? "Before you run it" : "After the yes and before you run it"}, add each thing that is still open as one follow-up, because Lander takes no follow-up after the end. Run \`lander follow-up ${followUp} --title <title> --body-file - [--action start|create]\` once for each, with the body on stdin. The default is \`create\`. Pass \`--action start\` to propose starting an agent on the new Issue. The body says what is open, and the title is the title of the Issue that the follow-up proposes. Each follow-up proposes work for Lander or an agent, never a step for the user. File no Issue for it unless the user asks.`,
        ];
  const named = followUp === undefined ? "" : " In the question, name each thing that is still open.";
  const end =
    gate === "auto"
      ? `The gate end_agent of this Repo is "auto". So right after the closing report, run ${command} with the closing report on stdin.`
      : `The gate end_agent of this Repo is "ask". So after the closing report, ask the user in this tab whether to end, with yes and no.${named} ${askRule} The user can go on in this chat first, for example to ask you for one more step, and say yes later. Run ${command} with the closing report on stdin only after a yes.`;
  return [
    `Lander tells you when the work is done: one done fact for ${each}, when it is landed, or merged in a Repo with no QA rungs, and each workflow run that the merge started passed. If you end a turn before then, state on the last line what the work waits for and on whom, for example CI, a reviewer, or the yes of the user.`,
    `When the work is done, run each step that the agent instructions of this Repo, for example AGENTS.md, name for after a merge. Make sure that nothing in your worktree must outlive it, and put what must into a new PR or ${followUp === undefined ? "Issue" : "a follow-up"}, because Lander removes the worktree and its branch after the end.`,
    "Then do each step that is left and that you can do yourself.",
    ...(followUp === undefined
      ? ["Then write a closing report in this tab: the first line is `Done`, then what landed, then what is still open, one line each. File no Issue for what is still open unless the user asks."]
      : ["Then write a closing report in this tab: the first line is `Done`, then what landed."]),
    end,
    ...open,
    "Lander refuses the end while some of the work is not done. After the end, when your turn ends, Lander closes this tab, removes your worktree, and deletes its branch, so do not do these yourself.",
  ];
}

/**
 * The first prompt: the Issues or the request, what done means, the rule that the agent owes each Issue, the rules of the signals, of the
 * review threads, of the merge, which the mergeable fact completes, of a PR that cannot merge with its base branch, and of the workflow runs
 * that a merge starts, the promotion and the QA that the team prefers for each rung, the QA report that Lander needs, what the agent does
 * until done and at done with the gate `end_agent` of the Repo, the guidance on parallel parts, and the skills that the user prefers.
 * A Project agent also gets its second result, no Rex tab for a subagent, and the Issues one at a time when `subagents`, the fact that
 * `subagents()` of the harness gives, is false. The prompt states no stage and no method. The agent keeps the gate `end_agent` of its first
 * prompt for its life.
 */
export function firstPrompt(
  repo: string,
  branch: string,
  assignment: Assignment,
  subagents: boolean,
  skills: Skills,
  rungs: readonly RungSettings[],
  endAgent: Gates["end_agent"],
): string {
  const project = assignment.kind === "project" ? [...(subagents ? [] : ["The harness has no subagents, so execute the Issues one at a time."]), "Open no Rex tab for a subagent."] : [];
  return [
    ...workLines(repo, branch, assignment),
    "",
    signalRule,
    "",
    reviewRule,
    "",
    mergeRule,
    "",
    baseRule,
    "",
    mergeRunsRule,
    ...promotionLines(rungs),
    ...qaLines(rungs, skills.qa_skill),
    "",
    ...endLines(assignment, endAgent),
    "",
    parallelRule,
    ...project,
    "",
    ...preferences(skills),
  ].join("\n");
}
