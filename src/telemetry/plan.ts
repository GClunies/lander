import { findPlanTargets, type PlannedIssue, type PlannedProject } from "../core/plan.ts";
import { type Launched, launch, tabNameOf } from "./launch.ts";
import { type Control, repoNamed } from "./agent.ts";
import { parallelRule } from "./prompt.ts";

/** What a plan agent plans: an Issue by its key or its URL, or a Project by its URL or its title, in the Repo `repo` when it is given. */
export type PlanTarget = { readonly reference: string; readonly repo?: string };

type Planned = PlannedIssue | PlannedProject;

const trackerNames = { github: "GitHub", linear: "Linear" } as const;

const planRule = "The agent changes no code and opens no PR.";

function plannedOf({ db, config }: Control, { reference, repo }: PlanTarget): Planned {
  const found = findPlanTargets(db, reference, repo, config.repos);
  const [planned, ...others] = found;
  if (planned === undefined) throw new Error(`No Issue has the key or the URL ${reference}, and no Project has the URL or the title ${reference}.`);
  if (others.length > 0) {
    const list = found.map((match) => `${match.url} in ${match.repo}`).join(", ");
    throw new Error(`${found.length} Issues or Projects match ${reference}: ${list}. Give the URL of one, or start the plan agent on the board.`);
  }
  if (planned.kind === "issue" && planned.agent_id !== null) throw new Error(`The Issue ${planned.key} has the agent ${planned.agent_id} already.`);
  if (planned.plan_id !== null) {
    const name = planned.kind === "issue" ? `The Issue ${planned.key}` : `The Project ${planned.title} in the Repo ${planned.repo}`;
    throw new Error(`${name} has the plan agent ${planned.plan_id} already.`);
  }
  return planned;
}

/** The first prompt: what the agent plans, the result that the plan gives in the Tracker, and the guidance on parallel parts. It states no method. */
function firstPrompt(planned: Planned): string {
  const tracker = trackerNames[planned.tracker];
  const work =
    planned.kind === "issue"
      ? [
          `Plan the Issue ${planned.key} of the Repo ${planned.repo}: ${planned.title}`,
          planned.url,
          "",
          planned.body,
          "",
          `The plan is done when the Issue, and each new Issue that the work needs, has a goal and acceptance criteria in ${tracker}.`,
        ]
      : [
          `Plan the Project ${planned.title} of the Repo ${planned.repo}:`,
          planned.url,
          "",
          "The Project has these Issues in the Repo:",
          ...planned.issues.map((issue) => `- ${issue.key} ${issue.title}: ${issue.url}`),
          "",
          `The plan is done when each Issue of the Project, and each new Issue that the work needs, has a goal and acceptance criteria in ${tracker}, and when each dependency between the Issues is a blocked-by link in ${tracker}.`,
        ];
  return [...work, "", planRule, "", parallelRule].join("\n");
}

/**
 * Starts a plan agent: one Rex tab in a new worktree of the Repo at its HEAD with no branch, with the harness of the config and its
 * first prompt. Each Issue and each Project has a worktree of its own, so the harness shares no state with the other work of the user
 * in the Repo. Then it writes one `agent` row and one `plan` row, and no row of `work`. The plan skill of the harness goes to the contract
 * when the config names one. A fault of the checks of `lander doctor` for the Repo stops the start before it opens a tab.
 */
export async function startPlan(control: Control, target: PlanTarget): Promise<Launched> {
  const planned = plannedOf(control, target);
  const subject = planned.kind === "issue" ? ({ kind: "plan", issue_id: planned.id, project_id: null } as const) : ({ kind: "plan", issue_id: null, project_id: planned.id } as const);
  const place = { kind: "detached", name: `plan-${planned.repo}-${planned.kind}-${planned.id}` } as const;
  return launch(control, repoNamed(control.config, planned.repo), place, "manual", (settings) => ({
    skill: settings.plan_skill,
    prompt: firstPrompt(planned),
    subject,
    tabName: tabNameOf(planned),
  }));
}
