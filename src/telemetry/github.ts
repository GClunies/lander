import { z } from "zod";
import type { PullRequestName } from "../core/review-queue.ts";
import type { FailureKind } from "./failure-kind.ts";

/** A request to GitHub that failed, or a response that does not fit its shape. Telemetry warns and goes on. */
export class GitHubError extends Error {
  readonly request: string;
  /** What went wrong, with no part of the request, so a warning or the reason of a write holds no text of an Issue. */
  readonly problem: string;
  /** Why the request failed, from the structured data of the failure only. */
  readonly kind: FailureKind;

  constructor(request: string, problem: string, kind: FailureKind) {
    super(`${request}: ${problem}`);
    this.request = request;
    this.problem = problem;
    this.kind = kind;
  }
}

/**
 * GitHub refused a REST POST with a 4xx status or answered a GraphQL request with errors.
 * For GraphQL the kind is `signIn` when an error has the type INSUFFICIENT_SCOPES, a scope that the token
 * lacks, `notFound` when an error has the type FORBIDDEN, an object that the sign-in has no access to, `unavailable` when each
 * error has no type, no locations, and no extensions, the server error of GitHub `Something went wrong while executing your query`,
 * and `refused` otherwise.
 */
export class Refused extends GitHubError {}

/** A REST POST gave 404 or each error of a GraphQL response has the type NOT_FOUND. */
export class NotFound extends Refused {
  constructor(request: string, problem: string) {
    super(request, problem, "notFound");
  }
}

/** GitHub accepts no request before `until`, in milliseconds since the Unix epoch. */
export class RateLimited extends Error {
  readonly until: number;

  constructor(until: number) {
    super(`GitHub rate limit: telemetry waits until ${new Date(until).toISOString()}.`);
    this.until = until;
  }
}

/** The REST API and the GraphQL API of GitHub. A failed call throws GitHubError or RateLimited. */
export type GitHub = {
  get<S extends z.ZodType>(path: string, shape: S): Promise<z.output<S>>;
  /** Send a REST POST with no body. Ignore the response on success and throw Refused for a 4xx other than a rate limit. */
  post(path: string): Promise<void>;
  /**
   * With `nullWhenNotFound`, a response with data whose errors each have the type NOT_FOUND gives its data, with null in
   * place of each object that GitHub did not find, for example a deleted Issue in `nodes(ids:)`. Without it, or with no
   * data, such a response throws NotFound.
   */
  graphql<S extends z.ZodType>(
    query: string,
    variables: Record<string, string | number | string[] | null>,
    shape: S,
    options?: { nullWhenNotFound?: boolean },
  ): Promise<z.output<S>>;
};

type Init = { method: "GET" | "POST"; headers: Record<string, string>; body?: string };
type Fetch = (url: string, init: Init) => Promise<Response>;

const api = "https://api.github.com";
const minute = 60_000;
const restError = z.object({ message: z.string() });
// GitHub leaves out `data` when an error stops the whole request, for example a query that does not parse.
const graphqlError = z.object({
  type: z.string().optional(),
  locations: z.array(z.object({ line: z.number(), column: z.number() })).optional(),
  extensions: z.record(z.string(), z.unknown()).optional(),
  message: z.string(),
});
const graphqlBody = z.object({ data: z.unknown().optional(), errors: z.array(graphqlError).default([]) });

/** Whether the gh that the PATH finds is signed in to github.com. `--no-refresh` keeps gh from writing a new token. */
export async function ghSignedIn(PATH: string): Promise<boolean> {
  const program = Bun.which("gh", { PATH });
  const args = ["auth", "status", "--active", "--hostname", "github.com", "--no-refresh"];
  return program !== null && (await Bun.spawn([program, ...args], { stdin: "ignore", stdout: "ignore", stderr: "ignore" }).exited) === 0;
}

/** The token of the gh CLI, so that telemetry uses the sign-in of the user. */
export async function ghToken(): Promise<string> {
  try {
    const run = Bun.spawnSync(["gh", "auth", "token"]);
    if (run.exitCode === 0) return run.stdout.toString().trim();
  } catch {
    // Bun throws when the gh CLI is not on the PATH. The error below tells the user what to do.
  }
  throw new GitHubError("gh auth token", "telemetry uses the sign-in of the gh CLI. Install the CLI, and run gh auth login.", "signIn");
}

/** The owner and the name of a GitHub repository "owner/name". The config checks the form of each name. */
export function ownerAndName(githubRepo: string): { owner: string; name: string } {
  const slash = githubRepo.indexOf("/");
  return { owner: githubRepo.slice(0, slash), name: githubRepo.slice(slash + 1) };
}

/** The PR that the text names: a URL of a PR, or "owner/name#12". A text that names no PR throws an Error with the reason. */
export function pullRequestNamed(text: string): PullRequestName {
  const named = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/([1-9]\d*)(?:[/?#].*)?$/.exec(text) ?? /^([\w.-]+\/[\w.-]+)#([1-9]\d*)$/.exec(text);
  if (named?.[1] === undefined) throw new Error(`${text} is not a PR. Give a URL of a PR, or owner/name#12.`);
  return { github_repo: named[1], number: Number(named[2]) };
}

/**
 * The time before which GitHub accepts no request, from the headers of a response, or 0. The rules come from
 * https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api.
 */
function blockedUntil(response: Response, at: number): number {
  const refused = response.status === 403 || response.status === 429;
  const retryAfter = response.headers.get("retry-after");
  if (refused && retryAfter !== null) return at + Number(retryAfter) * 1000;
  if (response.headers.get("x-ratelimit-remaining") === "0") return Number(response.headers.get("x-ratelimit-reset")) * 1000;
  if (response.status === 429) return at + minute;
  return 0;
}

/**
 * A client of GitHub for one caller that sends one request at a time. A GET sends the ETag of the last response to
 * the same path, and a 304 response gives the body of that response again: GitHub does not count a 304 of a signed-in request against
 * the rate limit, but a 304 of a request with no sign-in counts against the limit of the IP address. After GitHub says that the rate limit is used up, in the headers of a response or in a GraphQL error of the type
 * RATE_LIMITED, each call throws RateLimited until the limit resets, or for one minute when GitHub gives no time of the reset. With no
 * `token`, each request goes with no sign-in, for example a read of the releases of the public repository of Lander.
 */
export function connectGitHub(token: (() => Promise<string>) | null, fetch: Fetch, now: () => number): GitHub {
  const cache = new Map<string, { etag: string; body: unknown }>();
  let signIn: Promise<string> | undefined;
  let waitUntil = 0;

  async function authorization(): Promise<Record<string, string>> {
    if (token === null) return {};
    signIn ??= token();
    try {
      return { Authorization: `Bearer ${await signIn}` };
    } catch (error) {
      signIn = undefined;
      throw error;
    }
  }

  async function send(request: string, url: string, init: Omit<Init, "headers">, etag?: string): Promise<Response> {
    if (now() < waitUntil) throw new RateLimited(waitUntil);
    const headers: Record<string, string> = { Accept: "application/vnd.github+json", ...(await authorization()), "X-GitHub-Api-Version": "2022-11-28" };
    if (etag !== undefined) headers["If-None-Match"] = etag;
    const response = await fetch(url, { ...init, headers }).catch((error: unknown) => {
      throw new GitHubError(request, `the request failed: ${String(error)}`, "unavailable");
    });
    const until = blockedUntil(response, now());
    if (until > now()) waitUntil = until;
    if (until > now() && !response.ok) throw new RateLimited(until);
    if (response.status === 401) signIn = undefined;
    return response;
  }

  async function readJson<T>(request: string, url: string, init: Omit<Init, "headers">, parse: (body: unknown) => T): Promise<T> {
    const cached = init.method === "GET" ? cache.get(url) : undefined;
    const response = await send(request, url, init, cached?.etag);
    let body: unknown;
    if (response.status === 304 && cached !== undefined) body = cached.body;
    else if (!response.ok) throw new GitHubError(request, `GitHub answered ${response.status}.`, statusKind(response.status));
    else {
      body = await response.json().catch((error: unknown) => {
        throw new GitHubError(request, `the body is not JSON: ${String(error)}`, "unavailable");
      });
      const etag = response.headers.get("etag");
      if (init.method === "GET" && etag !== null) cache.set(url, { etag, body });
    }
    return parse(body);
  }

  return {
    get(path, shape) {
      const request = `GET ${path}`;
      return readJson(request, `${api}${path}`, { method: "GET" }, (body) => fit(request, shape, body));
    },
    async post(path) {
      const request = `POST ${path}`;
      const response = await send(request, `${api}${path}`, { method: "POST" });
      if (response.ok) {
        await response.body?.cancel();
        return;
      }
      const { status } = response;
      const fallback = `GitHub answered ${status}.`;
      if (status < 400 || status >= 500) throw new GitHubError(request, fallback, statusKind(status));
      const body = await response.json().catch(() => null);
      const problem = restError.safeParse(body).data?.message ?? fallback;
      throw status === 404 ? new NotFound(request, problem) : new Refused(request, problem, statusKind(status));
    },
    graphql(query, variables, shape, options = {}) {
      const request = `POST /graphql ${JSON.stringify(variables)}`;
      return readJson(request, `${api}/graphql`, { method: "POST", body: JSON.stringify({ query, variables }) }, (body) => {
        const { data, errors } = fit(request, graphqlBody, body);
        const notFound = errors.every((error) => error.type === "NOT_FOUND");
        const partial = notFound && options.nullWhenNotFound === true && data !== undefined && data !== null;
        if (errors.length > 0 && !partial) {
          if (errors.some((error) => error.type === "RATE_LIMITED")) {
            if (waitUntil <= now()) waitUntil = now() + minute;
            throw new RateLimited(waitUntil);
          }
          const problem = errors.map((error) => error.message).join(" ");
          throw notFound ? new NotFound(request, problem) : new Refused(request, problem, refusalKind(errors));
        }
        return fit(request, shape, data);
      });
    },
  };
}

// The rate limit comes first: `send` throws RateLimited before this.
function statusKind(status: number): FailureKind {
  if (status === 401 || status === 403) return "signIn";
  if (status === 404) return "notFound";
  if (status >= 500) return "unavailable";
  return "refused";
}

function refusalKind(errors: z.output<typeof graphqlError>[]): FailureKind {
  if (errors.some((error) => error.type === "INSUFFICIENT_SCOPES")) return "signIn";
  if (errors.some((error) => error.type === "FORBIDDEN")) return "notFound";
  if (errors.every((error) => error.type === undefined && error.locations === undefined && error.extensions === undefined)) return "unavailable";
  return "refused";
}

function fit<S extends z.ZodType>(request: string, shape: S, body: unknown): z.output<S> {
  const parsed = shape.safeParse(body);
  if (!parsed.success) throw new GitHubError(request, `the response does not fit its shape.\n${z.prettifyError(parsed.error)}`, "refused");
  return parsed.data;
}
