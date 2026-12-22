import { afterAll, describe, expect, test } from "bun:test";
import { z } from "zod";
import { LinearRateLimited, LinearRequestError } from "../../../src/telemetry/tracker/linear.ts";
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

  test("a response that does not fit its shape is a LinearRequestError", async () => {
    answers.push(Response.json({ data: { viewer: { name: "me" } } }));
    await expect(fake.linear.graphql(query, { id: "b" }, shape)).rejects.toBeInstanceOf(LinearRequestError);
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
