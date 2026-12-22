import { z } from "zod";
import type { ProjectValues } from "../../../src/core/sync/values.ts";

// The answer of a fake GitHub or a fake Linear to the read of Projects by ID, which each poll sends after its reads of Issues.

type Respond = (request: string, query: string) => unknown;

const githubProject = z.object({ id: z.string(), title: z.string(), url: z.string(), updatedAt: z.string() });
const linearProject = z.object({ id: z.string(), name: z.string(), url: z.string(), updatedAt: z.string() });
const asked = z.object({ ids: z.array(z.string()) });

/**
 * `respond` of a fake Tracker that also answers the read of Projects by ID, with each Project that an earlier answer of `respond` named
 * as the Project of an Issue. A Project has its text in `texts`, which the test can change, or no summary and no body, as the Tracker gives
 * a Project that has none. The Tracker has no other Project.
 */
export function withProjects(respond: Respond, texts = new Map<string, ProjectValues>()): Respond {
  const github = new Map<string, z.output<typeof githubProject>>();
  const linear = new Map<string, z.output<typeof linearProject>>();
  const note = (key: string, value: unknown) => {
    if (key !== "project") return value;
    const [inGitHub, inLinear] = [githubProject.safeParse(value), linearProject.safeParse(value)];
    if (inGitHub.success) github.set(inGitHub.data.id, inGitHub.data);
    if (inLinear.success) linear.set(inLinear.data.id, inLinear.data);
    return value;
  };
  const githubNode = (id: string) => {
    const project = github.get(id);
    return project === undefined ? null : { ...project, shortDescription: texts.get(id)?.summary ?? null, readme: texts.get(id)?.body ?? null };
  };
  const linearNodes = (id: string) => {
    const project = linear.get(id);
    return project === undefined ? [] : [{ ...project, description: texts.get(id)?.summary ?? "", content: texts.get(id)?.body ?? null, trashed: false }];
  };
  return (request, query) => {
    if (request.startsWith('POST /graphql {"ids":')) {
      const { ids } = asked.parse(JSON.parse(request.slice("POST /graphql ".length)));
      if (query.includes("... on ProjectV2 {")) return { data: { nodes: ids.map(githubNode) } };
      if (query.includes("projects(first: 100")) return { data: { projects: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: ids.flatMap(linearNodes) } } };
    }
    const answer = respond(request, query);
    if (!(answer instanceof Response)) JSON.stringify(answer, note);
    return answer;
  };
}
