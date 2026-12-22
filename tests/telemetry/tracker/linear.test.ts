import { afterAll, describe, expect, test } from "bun:test";
import { z } from "zod";
import type { FailureKind } from "../../../src/telemetry/failure-kind.ts";
import { connectLinear, LinearRateLimited, LinearRefused, LinearRequestError } from "../../../src/telemetry/tracker/linear.ts";
import { fakeLinear } from "./fake-linear.ts";

const shape = z.object({ viewer: z.object({ id: z.string() }) });
const query = "query ($id: String) { viewer { id } }";

describe("the Linear client", () => {
  let now = 1_000;
  const answers: Response[] = [];
  const fake = fakeLinear(() => answers.shift() ?? Response.json({ data: { viewer: { id: "me" } } }), () => now);
  afterAll(() => fake.stop());

  test("sends the API key of the user, and parses the response into its shape", async () => {
    expect(await fake.linear.graphql(query, { id: "a" }, shape)).toEqual({ viewer: { id: "me" } });
    expect(fake.requests).toEqual(['POST /graphql {"id":"a"}']);
    expect(fake.authorizations).toEqual(["lin_api_test"]);
  });

  test("a response that does not fit its shape is a LinearRequestError that Linear refused", async () => {
    answers.push(Response.json({ data: { viewer: { name: "me" } } }));
    const error = await fake.linear.graphql(query, { id: "b" }, shape).catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(LinearRequestError);
    expect(error).toMatchObject({ kind: "refused" });
  });

  // Linear gave the 401 and the 400 on 2026-12-22. The 403, the 500, and the 502 are built by hand.
  test.each<{ name: string; answer: Response; kind: FailureKind; failure: typeof LinearRequestError }>([
    {
      name: "a key that Linear does not accept",
      answer: Response.json(
        {
          errors: [
            {
              message: "Authentication required, not authenticated",
              extensions: { type: "authentication error", code: "AUTHENTICATION_ERROR", statusCode: 401, userError: true, userPresentableMessage: "You need to authenticate to access this operation.", meta: {}, http: { status: 401 } },
            },
          ],
        },
        { status: 401 },
      ),
      kind: "signIn",
      failure: LinearRequestError,
    },
    { name: "no access to the team", answer: Response.json({ errors: [{ message: "Forbidden", extensions: { type: "forbidden" } }] }, { status: 403 }), kind: "notFound", failure: LinearRefused },
    { name: "an internal error of Linear", answer: new Response("Internal Server Error", { status: 500 }), kind: "unavailable", failure: LinearRequestError },
    { name: "a gateway that does not reach Linear", answer: new Response("Bad Gateway", { status: 502 }), kind: "unavailable", failure: LinearRequestError },
    {
      name: "a query that Linear does not accept",
      answer: Response.json(
        {
          errors: [
            {
              message: 'Cannot query field "noSuchField191" on type "User".',
              locations: [{ line: 1, column: 12 }],
              extensions: { http: { status: 400, headers: {} }, code: "GRAPHQL_VALIDATION_FAILED", type: "graphql error", userError: true },
            },
          ],
        },
        { status: 400 },
      ),
      kind: "refused",
      failure: LinearRefused,
    },
  ])("$name fails with the kind $kind", async ({ name, answer, kind, failure }) => {
    answers.push(answer);
    const error = await fake.linear.graphql(query, { id: name }, shape).catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(LinearRequestError);
    expect((error as LinearRequestError).constructor).toBe(failure);
    expect(error).toMatchObject({ kind });
  });

  test("a request that reaches no server is an unavailable failure", async () => {
    const stopped = Bun.serve({ port: 0, fetch: () => new Response() });
    const url = new URL("/graphql", stopped.url).href;
    await stopped.stop(true);
    const error = await connectLinear(async () => "lin_api_test", () => 0, url).graphql(query, { id: "e" }, shape).catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(LinearRequestError);
    expect(error).toMatchObject({ kind: "unavailable" });
  });

  test("after a rate limit error, no request goes out before the reset of the limit that is used up, and each call is LinearRateLimited", async () => {
    answers.push(
      Response.json(
        { errors: [{ message: "Rate limit exceeded", extensions: { type: "ratelimited", code: "RATELIMITED" } }] },
        { status: 429, headers: { "x-ratelimit-requests-remaining": "0", "x-ratelimit-requests-reset": "60000", "x-ratelimit-complexity-remaining": "5000", "x-ratelimit-complexity-reset": "90000" } },
      ),
    );
    await expect(fake.linear.graphql(query, { id: "c" }, shape)).rejects.toBeInstanceOf(LinearRateLimited);
    const sent = fake.requests.length;
    const waiting = fake.linear.graphql(query, { id: "d" }, shape);
    await expect(waiting).rejects.toThrow("the rate limit is used up, so telemetry reads Linear again at 1970-01-01T00:01:00.000Z.");
    await expect(waiting).rejects.toBeInstanceOf(LinearRateLimited);
    expect(fake.requests).toHaveLength(sent);
    now = 60_000;
    expect(await fake.linear.graphql(query, { id: "d" }, shape)).toEqual({ viewer: { id: "me" } });
  });
});
