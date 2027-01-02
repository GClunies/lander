import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { z } from "zod";
import type { FailureKind } from "../../src/telemetry/failure-kind.ts";
import { connectGitHub, type GitHub, GitHubError, NotFound, RateLimited, Refused } from "../../src/telemetry/github.ts";
import { scratchFolder } from "../scratch.ts";

type Init = { method: string; headers: Record<string, string>; body?: string };

/** A fetch that gives the responses in order, and keeps each request. */
function answers(...responses: Response[]) {
  const sent: { url: string; init: Init }[] = [];
  const fetch = async (url: string, init: Init) => {
    sent.push({ url, init });
    const response = responses.shift();
    if (response === undefined) throw new Error(`no response for ${url}`);
    return response;
  };
  return { fetch, sent };
}

const shape = z.object({ number: z.number() });
const token = async () => "gho_test";

describe("conditional requests", () => {
  test("a GET sends the ETag of the last response, and a 304 gives the body of that response", async () => {
    const { fetch, sent } = answers(Response.json({ number: 7 }, { headers: { etag: '"abc"' } }), new Response(null, { status: 304, headers: { etag: '"abc"' } }));
    const github = connectGitHub(token, fetch, () => 0);
    expect(await github.get("/repos/o/r/pulls/7", shape)).toEqual({ number: 7 });
    expect(await github.get("/repos/o/r/pulls/7", shape)).toEqual({ number: 7 });
    expect(sent.map((s) => s.init.headers["If-None-Match"])).toEqual([undefined, '"abc"']);
    expect(sent.map((s) => s.init.headers.Authorization)).toEqual(["Bearer gho_test", "Bearer gho_test"]);
    expect(sent[0]?.url).toBe("https://api.github.com/repos/o/r/pulls/7");
  });

  test("a client with no token sends no Authorization header, and still sends the ETag", async () => {
    const { fetch, sent } = answers(Response.json({ number: 7 }, { headers: { etag: '"abc"' } }), new Response(null, { status: 304, headers: { etag: '"abc"' } }));
    const github = connectGitHub(null, fetch, () => 0);
    expect(await github.get("/repos/o/r/pulls/7", shape)).toEqual({ number: 7 });
    expect(await github.get("/repos/o/r/pulls/7", shape)).toEqual({ number: 7 });
    expect(sent.map((s) => [s.init.headers.Authorization, s.init.headers["If-None-Match"]])).toEqual([
      [undefined, undefined],
      [undefined, '"abc"'],
    ]);
  });
});

describe("REST POST", () => {
  const path = "/repos/o/r/actions/runs/7/rerun-failed-jobs";

  test("sends no body, reads the token again after a 401 and discards the 201 body", async () => {
    const tokens = ["gho_old", "gho_new"];
    const created = new Response("Created", { status: 201 });
    const { fetch, sent } = answers(new Response(null, { status: 401 }), created);
    const github = connectGitHub(async () => tokens.shift() ?? "", fetch, () => 0);
    await expect(github.post(path)).rejects.toBeInstanceOf(Refused);
    await github.post(path);
    expect(sent.map((s) => s.init.headers.Authorization)).toEqual(["Bearer gho_old", "Bearer gho_new"]);
    expect(sent[1]).toMatchObject({ url: `https://api.github.com${path}`, init: { method: "POST" } });
    expect(sent[1]?.init.body).toBeUndefined();
    expect(created.bodyUsed).toBe(true);
  });

  test.each([
    { status: 403, message: "Resource not accessible by integration", kind: "signIn" },
    { status: 403, message: "This workflow run is too old to re-run.", kind: "signIn" },
    { status: 422, message: "The workflow run is not complete.", kind: "refused" },
    { status: 404, message: "Not Found", kind: "notFound" },
  ])("$status preserves the reason: $message", async ({ status, message, kind }) => {
    const github = connectGitHub(token, answers(Response.json({ message }, { status })).fetch, () => 0);
    const error = await github.post(path).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(status === 404 ? NotFound : Refused);
    expect(error).toMatchObject({ request: `POST ${path}`, problem: message, kind });
  });

  test("a refusal without a message gives the HTTP status", async () => {
    const { fetch } = answers(new Response("Invalid", { status: 400 }), Response.json({ message: 1 }, { status: 400 }));
    const github = connectGitHub(token, fetch, () => 0);
    for (let i = 0; i < 2; i++) {
      await expect(github.post(path)).rejects.toEqual(new Refused(`POST ${path}`, "GitHub answered 400.", "refused"));
    }
  });

  test.each([403, 429])("a %i with retry-after stops reads and writes", async (status) => {
    const { fetch, sent } = answers(new Response(null, { status, headers: { "retry-after": "30" } }));
    const github = connectGitHub(token, fetch, () => 1_000);
    await expect(github.post(path)).rejects.toEqual(new RateLimited(31_000));
    await expect(github.get("/a", shape)).rejects.toEqual(new RateLimited(31_000));
    expect(sent).toHaveLength(1);
  });

  test.each([
    { name: "server", fetch: async () => Response.json({ message: "Service unavailable" }, { status: 503 }), problem: "GitHub answered 503." },
    { name: "network", fetch: () => Promise.reject(new TypeError("fetch failed")), problem: "the request failed: TypeError: fetch failed" },
  ])("a $name failure is not a refusal", async ({ fetch, problem }) => {
    const github = connectGitHub(token, fetch, () => 0);
    const error = await github.post(path).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(GitHubError);
    expect(error).not.toBeInstanceOf(Refused);
    expect(error).toMatchObject({ kind: "unavailable", problem });
  });
});

describe("the rate limit", () => {
  test("after a response with no requests left, no request goes out before the reset", async () => {
    let now = 1_000;
    const { fetch, sent } = answers(
      Response.json({ number: 1 }, { headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "60" } }),
      Response.json({ number: 2 }),
    );
    const github = connectGitHub(token, fetch, () => now);
    expect(await github.get("/a", shape)).toEqual({ number: 1 });
    await expect(github.get("/b", shape)).rejects.toEqual(new RateLimited(60_000));
    expect(sent).toHaveLength(1);
    now = 60_000;
    expect(await github.get("/b", shape)).toEqual({ number: 2 });
  });

  test("a refusal waits for retry-after, for the reset, or for one minute", async () => {
    const refused = async (response: Response) => {
      const github = connectGitHub(token, answers(response).fetch, () => 1_000);
      return github.get("/a", shape).catch((error: unknown) => error);
    };
    expect(await refused(new Response(null, { status: 403, headers: { "retry-after": "30" } }))).toEqual(new RateLimited(31_000));
    expect(await refused(new Response(null, { status: 429, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "120" } }))).toEqual(new RateLimited(120_000));
    expect(await refused(new Response(null, { status: 429 }))).toEqual(new RateLimited(61_000));
    expect(await refused(new Response(null, { status: 403 }))).toBeInstanceOf(GitHubError);
  });

  test("a GraphQL error of the type RATE_LIMITED waits for the reset, or for one minute, as a refusal does", async () => {
    let now = 1_000;
    const limited = { errors: [{ type: "RATE_LIMITED", message: "API rate limit exceeded for user ID 1." }] };
    const { fetch, sent } = answers(Response.json(limited), Response.json(limited, { headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "300" } }));
    const github = connectGitHub(token, fetch, () => now);
    await expect(github.graphql("query { viewer { login } }", {}, shape)).rejects.toEqual(new RateLimited(61_000));
    await expect(github.graphql("query { viewer { login } }", {}, shape)).rejects.toEqual(new RateLimited(61_000));
    expect(sent).toHaveLength(1);
    now = 61_000;
    await expect(github.graphql("query { viewer { login } }", {}, shape)).rejects.toEqual(new RateLimited(300_000));
  });
});

describe("the sign-in of the gh CLI", () => {
  test("after a 401, the next request reads the token again", async () => {
    const tokens = ["gho_old", "gho_new"];
    const { fetch, sent } = answers(new Response(null, { status: 401 }), Response.json({ number: 7 }));
    const github = connectGitHub(async () => tokens.shift() ?? "", fetch, () => 0);
    await expect(github.get("/a", shape)).rejects.toBeInstanceOf(GitHubError);
    expect(await github.get("/a", shape)).toEqual({ number: 7 });
    expect(sent.map((s) => s.init.headers.Authorization)).toEqual(["Bearer gho_old", "Bearer gho_new"]);
  });

  test("a gh that is not on the PATH gives a GitHubError", () => {
    // Bun finds the program of a spawn with the PATH of the process at its start, so the check runs in a process with an empty PATH.
    const script = `import { ghToken } from ${JSON.stringify(join(import.meta.dir, "../../src/telemetry/github.ts"))};\nghToken().catch((error) => console.log(error.constructor.name, error.kind, error.message));`;
    const run = Bun.spawnSync([process.execPath, "-e", script], { env: { PATH: scratchFolder("lander-path-") } });
    expect(run.stdout.toString()).toBe("GitHubError signIn gh auth token: telemetry uses the sign-in of the gh CLI. Install the CLI, and run gh auth login.\n");
  });
});

describe("typed errors", () => {
  test("a response that does not fit its shape gives a GitHubError", async () => {
    const github = connectGitHub(token, answers(Response.json({ number: "7" })).fetch, () => 0);
    const error = await github.get("/repos/o/r/pulls/7", shape).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(GitHubError);
    expect(error).toHaveProperty("request", "GET /repos/o/r/pulls/7");
  });

  test("the errors of a GraphQL response give a GitHubError", async () => {
    const github = connectGitHub(token, answers(Response.json({ data: null, errors: [{ type: "UNPROCESSABLE", message: "A value that the mutation does not accept." }] })).fetch, () => 0);
    const error = await github.graphql("query { viewer { login } }", { owner: "o" }, shape).catch((caught: unknown) => caught);
    expect(error).toEqual(new GitHubError('POST /graphql {"owner":"o"}', "A value that the mutation does not accept.", "refused"));
  });

  test("a GraphQL response with errors and no data gives the message of its errors", async () => {
    const ask = (errors: object[]) =>
      connectGitHub(token, answers(Response.json({ errors })).fetch, () => 0)
        .graphql("query { viewer { login }", { owner: "o" }, shape, { nullWhenNotFound: true })
        .catch((caught: unknown) => caught);
    // The answer of GitHub to a query that does not parse.
    const parse = await ask([{ message: 'Expected NAME, actual: (none) ("") at [1, 24]', locations: [{ line: 1, column: 24 }] }]);
    expect(parse).toEqual(new GitHubError('POST /graphql {"owner":"o"}', 'Expected NAME, actual: (none) ("") at [1, 24]', "refused"));
    expect(parse).not.toBeInstanceOf(NotFound);
    expect(await ask([{ type: "NOT_FOUND", message: "Could not resolve to a Repository." }])).toBeInstanceOf(NotFound);
  });

  test("a GraphQL response whose errors each have the type NOT_FOUND gives NotFound, and other errors give a GitHubError", async () => {
    // The answer of GitHub for a PR number that no PR of the repository has.
    const missing = { type: "NOT_FOUND", path: ["repository", "pullRequest"], message: "Could not resolve to a PullRequest with the number of 99999." };
    const ask = (errors: object[]) =>
      connectGitHub(token, answers(Response.json({ data: { repository: { pullRequest: null } }, errors })).fetch, () => 0)
        .graphql("query { viewer { login } }", { number: 99999 }, shape)
        .catch((caught: unknown) => caught);
    expect(await ask([missing])).toEqual(new NotFound('POST /graphql {"number":99999}', "Could not resolve to a PullRequest with the number of 99999."));
    expect(await ask([missing])).toBeInstanceOf(NotFound);
    expect(await ask([missing, { type: "FORBIDDEN", message: "No access." }])).not.toBeInstanceOf(NotFound);
  });

  test("with nullWhenNotFound, a response whose errors each have the type NOT_FOUND gives its data, and other errors give a GitHubError", async () => {
    // The answer of GitHub to nodes(ids:) for a deleted Issue between two Issues.
    const data = { nodes: [{ number: 11 }, null, { number: 116 }] };
    const missing = { type: "NOT_FOUND", path: ["nodes", 1], message: "Could not resolve to a node with the global id of 'I_kwDOWNlZO88AAAABoiAxxg'." };
    const nodes = z.object({ nodes: z.array(shape.nullable()) });
    const ask = (errors: object[]) =>
      connectGitHub(token, answers(Response.json({ data, errors })).fetch, () => 0)
        .graphql("query { viewer { login } }", { ids: ["a", "b", "c"] }, nodes, { nullWhenNotFound: true })
        .catch((caught: unknown) => caught);
    expect(await ask([missing])).toEqual(data);
    expect(await ask([missing, { type: "FORBIDDEN", message: "No access." }])).toBeInstanceOf(GitHubError);
  });

  test("a failed request gives a GitHubError", async () => {
    const fetch = async () => {
      throw new TypeError("fetch failed");
    };
    const error = await connectGitHub(token, fetch, () => 0).get("/a", shape).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(GitHubError);
  });
});

describe("the kind of a failure", () => {
  const get = (github: GitHub) => github.get("/repos/o/r", shape);
  const graphql = (github: GitHub) => github.graphql("query { viewer { login } }", {}, shape);
  // The recorded answers of GitHub on 2026-12-22. GitHub gives the same 401 body for REST and GraphQL.
  const badCredentials = { message: "Bad credentials", documentation_url: "https://docs.github.com/rest", status: "401" };
  const noRepository = { message: "Not Found", documentation_url: "https://docs.github.com/rest/repos/repos#get-a-repository", status: "404" };
  const missingRepository = {
    data: { repository: null },
    errors: [{ type: "NOT_FOUND", path: ["repository"], locations: [{ line: 1, column: 3 }], message: "Could not resolve to a Repository with the name 'GClunies/no-such-repo-191'." }],
  };
  const unknownField = {
    errors: [
      {
        path: ["query", "viewer", "noSuchField191"],
        extensions: { code: "undefinedField", typeName: "User", fieldName: "noSuchField191" },
        locations: [{ line: 1, column: 12 }],
        message: "Field 'noSuchField191' doesn't exist on type 'User'",
      },
    ],
  };
  const serverError = "Something went wrong while executing your query on 2026-12-21T18:22:44Z. Please include `C0DE:1234:5678:9ABC:DEF0` when reporting this issue.";
  const graphqlError = (type: string) => Response.json({ data: null, errors: [{ type, message: `An error of the type ${type}.` }] });

  test.each<{ name: string; answer: () => Promise<Response>; call: (github: GitHub) => Promise<unknown>; kind: FailureKind; class: typeof GitHubError }>([
    { name: "a recorded REST 401", answer: async () => Response.json(badCredentials, { status: 401 }), call: get, kind: "signIn", class: GitHubError },
    { name: "a recorded GraphQL 401", answer: async () => Response.json(badCredentials, { status: 401 }), call: graphql, kind: "signIn", class: GitHubError },
    { name: "a 403 with no rate limit headers (by hand)", answer: async () => new Response(null, { status: 403 }), call: get, kind: "signIn", class: GitHubError },
    { name: "a GraphQL error of the type INSUFFICIENT_SCOPES (by hand)", answer: async () => graphqlError("INSUFFICIENT_SCOPES"), call: graphql, kind: "signIn", class: Refused },
    { name: "a recorded REST 404", answer: async () => Response.json(noRepository, { status: 404 }), call: get, kind: "notFound", class: GitHubError },
    { name: "a recorded GraphQL error of the type NOT_FOUND", answer: async () => Response.json(missingRepository), call: graphql, kind: "notFound", class: NotFound },
    { name: "a GraphQL error of the type FORBIDDEN (by hand)", answer: async () => graphqlError("FORBIDDEN"), call: graphql, kind: "notFound", class: Refused },
    { name: "a 502 (by hand)", answer: async () => new Response("<html>Bad Gateway</html>", { status: 502 }), call: get, kind: "unavailable", class: GitHubError },
    { name: "a fetch that rejects (by hand)", answer: () => Promise.reject(new TypeError("fetch failed")), call: get, kind: "unavailable", class: GitHubError },
    { name: "a body that is not JSON (by hand)", answer: async () => new Response("<html>Unicorn</html>"), call: get, kind: "unavailable", class: GitHubError },
    // The server error of GitHub, whose message telemetry.log holds 3 times. Its body is not recorded, so this body has only the message.
    { name: "a GraphQL error with only a message (by hand)", answer: async () => Response.json({ data: null, errors: [{ message: serverError }] }), call: graphql, kind: "unavailable", class: Refused },
    { name: "a recorded GraphQL error of an unknown field", answer: async () => Response.json(unknownField), call: graphql, kind: "refused", class: Refused },
    { name: "a 422 (by hand)", answer: async () => new Response(null, { status: 422 }), call: get, kind: "refused", class: GitHubError },
    { name: "a response that does not fit its shape", answer: async () => Response.json({ number: "7" }), call: get, kind: "refused", class: GitHubError },
  ])("$name gives the kind $kind", async ({ answer, call, kind, class: expected }) => {
    const error = await call(connectGitHub(token, answer, () => 0)).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(expected);
    expect(error).toHaveProperty("kind", kind);
  });
});
