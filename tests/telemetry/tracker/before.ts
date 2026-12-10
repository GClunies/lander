import { z } from "zod";
import type { Recording } from "../fake-github.ts";

// The responses of a Tracker at another time. `bun run record:issues` also records the closed Issues that block an open
// Issue. Before they closed, the Tracker gave them as open, so a test can show the time before they closed. A test can
// also show the time after the user gave an Issue a label.

const nodes = z.array(z.record(z.string(), z.unknown()));
const githubOpen = z.object({ data: z.object({ repository: z.object({ issues: z.object({ pageInfo: z.unknown(), nodes }) }) }) });
const linearPage = z.object({ data: z.object({ issues: z.object({ pageInfo: z.unknown(), nodes }) }) });

/** The recorded response of the GraphQL request whose variables start with `variable`. */
const responseOf = (responses: Recording, variable: string) =>
  Object.entries(responses).find(([request]) => request.startsWith(`POST /graphql {"${variable}":`))?.[1];

/** The response of GitHub to the read of the open Issues, at a time when each recorded closed blocker was open. */
export function githubBefore(responses: Recording) {
  const open = githubOpen.parse(responseOf(responses, "owner"));
  const closed = z.object({ data: z.object({ nodes }) }).parse(responseOf(responses, "ids")).data.nodes;
  open.data.repository.issues.nodes.push(...closed.map((node) => ({ ...node, state: "OPEN" })));
  return open;
}

/** The response of GitHub to the read of the open Issues, after the user gave the Issue `number` the label `name`. */
export function githubLabeled(responses: Recording, number: number, name: string) {
  const open = githubOpen.parse(responseOf(responses, "owner"));
  open.data.repository.issues.nodes = open.data.repository.issues.nodes.map((node) => (node.number === number ? { ...node, labels: { nodes: [{ name }] } } : node));
  return open;
}

/** The response of Linear to the read of the open Issues, at a time when each recorded closed blocker was open. */
export function linearBefore(responses: Recording) {
  const open = linearPage.parse(responseOf(responses, "team"));
  const closed = linearPage.parse(responseOf(responses, "ids")).data.issues.nodes;
  open.data.issues.nodes.push(...closed.map((node) => ({ ...node, state: { type: "started" } })));
  return open;
}
