import { z } from "zod";
import type { Named, Phase } from "../../core/sync/values.ts";

// The phase of an Issue comes from the type that its Tracker stores with its status, and never from the name of the status, which a team can
// change. Each map is the one list of the types that Lander knows.

/** The phase of each type of a Linear workflow state. */
export const linearPhases = {
  triage: "triage",
  backlog: "backlog",
  unstarted: "planned",
  started: "started",
  completed: "completed",
  canceled: "cancelled",
  duplicate: "duplicate",
} as const satisfies Record<string, Phase>;

/** The phase of each category of a GitHub issue status, by the key of the category. The schema of GitHub gives the key as a String. */
export const githubPhases = {
  backlog: "backlog",
  planned: "planned",
  started: "started",
  completed: "completed",
  not_planned: "cancelled",
  duplicate: "duplicate",
} as const satisfies Record<string, Phase>;

/** A type of the map. Another value fails the read with an error that names the value, which the own error of zod leaves out. */
function typeIn<T extends string>(map: Record<T, Phase>, unknown: string) {
  return z.enum(Object.keys(map) as T[], { error: ({ input }) => `${unknown} ${JSON.stringify(input)}.` });
}

/** The type of a Linear workflow state. */
export const linearType = typeIn(linearPhases, "Linear gave the unknown type of a workflow state");

/** The types of the workflow states of a closed Linear Issue. */
export const closedStates: string[] = linearType.options.filter((type) => ["completed", "cancelled", "duplicate"].includes(linearPhases[type]));

/** An issue status of GitHub: its fields in a query, and their shape. */
export const planningStatus = {
  query: "id name category { key }",
  shape: z.object({ id: z.string(), name: z.string(), category: z.object({ key: typeIn(githubPhases, "GitHub gave the unknown status category") }) }),
};

/**
 * The issue statuses of a GitHub repository that Lander can set, in the order of GitHub. It leaves out the status of a duplicate, because
 * GitHub sets that one only with the Issue that the Issue duplicates.
 */
export function settable(statuses: z.output<typeof planningStatus.shape>[]): Named[] {
  return statuses.filter(({ category }) => githubPhases[category.key] !== "duplicate").map(({ id, name }) => ({ id, name }));
}
