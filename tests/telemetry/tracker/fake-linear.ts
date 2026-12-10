import { z } from "zod";
import { connectLinear, type Linear } from "../../../src/telemetry/tracker/linear.ts";

const body = z.object({ variables: z.record(z.string(), z.unknown()) });

/** A Linear for a poll of Repos that name no Linear team. */
export const noLinear: Linear = { graphql: () => Promise.reject(new Error("The Repos name no Linear team.")) };

/**
 * A fake Linear: a server on this Mac that answers each GraphQL request with the response that `respond` gives. The
 * client reaches it through the Linear SDK. A Response from `respond` goes back as it is, and a request with no
 * response gets a GraphQL error, as Linear gives one.
 */
export function fakeLinear(respond: (request: string) => unknown, now: () => number = () => 0) {
  const requests: string[] = [];
  const authorizations: (string | null)[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const key = `POST /graphql ${JSON.stringify(body.parse(await request.json()).variables)}`;
      requests.push(key);
      authorizations.push(request.headers.get("authorization"));
      const answer = respond(key);
      if (answer instanceof Response) return answer;
      if (answer === undefined) return Response.json({ errors: [{ message: `no recorded response for ${key}` }] }, { status: 400 });
      return Response.json(answer);
    },
  });
  const linear = connectLinear(async () => "lin_api_test", now, new URL("/graphql", server.url).href);
  return { requests, authorizations, linear, stop: () => server.stop(true) };
}
