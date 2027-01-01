import { z } from "zod";
import type { Recording } from "../fake-github.ts";

// The responses of a Tracker at another time. `bun run record:issues` also records the closed Issues that block an open
// Issue. Before they closed, the Tracker gave them as open, so a test can show the time before they closed. A test can
// also show the time after the user changed the fields of an Issue in the Tracker.

const nodes = z.array(z.record(z.string(), z.unknown()));
const githubOpen = z.object({ data: z.object({ repository: z.object({ issues: z.object({ pageInfo: z.unknown(), nodes }) }) }) });
const linearPage = z.object({ data: z.object({ issues: z.object({ pageInfo: z.unknown(), nodes }) }) });

/** The recorded response of the GraphQL request whose variables start with `variable`. */
const responseOf = (responses: Recording, variable: string) =>
  Object.entries(responses).find(([request]) => request.startsWith(`POST /graphql {"${variable}":`))?.[1];

/** The recorded response of the first page of the read of the open Issues of a source. The read of the options of the source has no page. */
const openReadOf = (responses: Recording, variable: string) =>
  Object.entries(responses).find(([request]) => request.startsWith(`POST /graphql {"${variable}":`) && request.endsWith('"after":null}'))?.[1];

/** The response of GitHub to the read of the open Issues, at a time when each recorded closed blocker was open. */
export function githubBefore(responses: Recording) {
  const open = githubOpen.parse(openReadOf(responses, "owner"));
  const closed = z.object({ data: z.object({ nodes }) }).parse(responseOf(responses, "ids")).data.nodes;
  open.data.repository.issues.nodes.push(...closed.map((node) => ({ ...node, state: "OPEN", status: null })));
  return open;
}

/** The response of GitHub to the read of the open Issues, after the user gave the fields to the Issue `number`. */
export function githubEdited(responses: Recording, number: number, fields: Record<string, unknown>) {
  const open = githubOpen.parse(openReadOf(responses, "owner"));
  open.data.repository.issues.nodes = open.data.repository.issues.nodes.map((node) => (node.number === number ? { ...node, ...fields } : node));
  return open;
}

/** The response of Linear to the read of the open Issues, at a time when each recorded closed blocker was open. */
export function linearBefore(responses: Recording) {
  const open = linearPage.parse(openReadOf(responses, "team"));
  const started = open.data.issues.nodes.map((node) => z.looseObject({ type: z.string() }).parse(node.state)).find((state) => state.type === "started");
  const closed = linearPage.parse(responseOf(responses, "ids")).data.issues.nodes;
  open.data.issues.nodes.push(...closed.map((node) => ({ ...node, state: started })));
  return open;
}

/** The response of Linear to the read of the open Issues, after the user gave the fields to the Issue `key`. */
export function linearEdited(responses: Recording, key: string, fields: Record<string, unknown>) {
  const open = linearPage.parse(openReadOf(responses, "team"));
  open.data.issues.nodes = open.data.issues.nodes.map((node) => (node.identifier === key ? { ...node, ...fields } : node));
  return open;
}
