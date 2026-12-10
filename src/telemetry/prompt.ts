import type { IssueRow } from "../core/mission.ts";
import type { ProjectIssue, ProjectRow } from "../core/project.ts";

/** What a new mission works on: one Issue, one request with no Issue, or the open Issues of a Project that no mission has. Each Issue is one payload. */
export type Assignment =
  | { readonly kind: "issue"; readonly issue: IssueRow }
  | { readonly kind: "request"; readonly request: string }
  | { readonly kind: "project"; readonly project: ProjectRow; readonly issues: readonly ProjectIssue[] };

const signalRule =
  "Only signals from GitHub and Linear move a payload to its next stage. You cannot mark a payload merged, deployed, or landed. Lander delivers each new signal to you as a fact with a link, for example: check `test` failed on PR 12.";
export const parallelRule = "Split the work into as many parallel parts as possible, for speed and for a small context in each part.";

/** The count of the Issues, for example "1 Issue" or "3 Issues". */
export function issueCount(issues: readonly unknown[]): string {
  return `${issues.length} ${issues.length === 1 ? "Issue" : "Issues"}`;
}

/** The payloads and what done means. A Project mission also gets its blocked-by links and its ready payloads, and the help to define the links when its Issues have none. */
function payloadLines(repo: string, assignment: Assignment): string[] {
  switch (assignment.kind) {
    case "issue": {
      const { issue } = assignment;
      return [`Your payload is the Issue ${issue.key} of the Repo ${repo}: ${issue.title}`, issue.url, "", issue.body, "", "The payload is done when the change meets each acceptance criterion of the Issue."];
    }
    case "request":
      return [`Your payload is this request in the Repo ${repo}:`, "", assignment.request, "", "The payload is done when the change does what the request asks."];
    case "project": {
      const { project, issues } = assignment;
      const ready = issues.filter((issue) => issue.ready).map((issue) => issue.key);
      return [
        `Your payloads are ${issueCount(issues)} of the Project ${project.title} in the Repo ${repo}: ${project.url}`,
        ...issues.flatMap((issue) => ["", `${issue.key} ${issue.title}`, issue.url, ...(issue.blockers.length === 0 ? [] : [`Blocked by ${issue.blockers.join(", ")}.`]), "", issue.body]),
        "",
        "Each payload is done when its change meets each acceptance criterion of its Issue. Open one PR for each Issue.",
        "",
        `A payload is ready when no Issue blocks it. Ready now: ${ready.length === 0 ? "none" : ready.join(", ")}. Lander tells you when another payload is ready.`,
        ...(issues.some((issue) => issue.blockers.length > 0) ? [] : ["", "The Issues have no blocked-by links. Before the work starts, help the user define them in the Tracker."]),
      ];
    }
  }
}

/**
 * The first prompt: the payloads, what done means, the rule of the signals, and the guidance on parallel parts. A Project
 * mission also gets its second result, no Rex tab for a subagent, and the payloads one at a time when `subagents`, the
 * `probes` fact of the harness, is false. The prompt states no stage and no method.
 */
export function firstPrompt(repo: string, assignment: Assignment, subagents: boolean): string {
  const project = assignment.kind === "project" ? [...(subagents ? [] : ["The harness has no subagents, so execute the payloads one at a time."]), "Open no Rex tab for a subagent."] : [];
  return [...payloadLines(repo, assignment), "", signalRule, "", parallelRule, ...project].join("\n");
}
