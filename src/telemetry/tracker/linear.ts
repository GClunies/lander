import type { LinearClient, LinearErrorType, RatelimitedLinearError } from "@linear/sdk";
import { z } from "zod";
import type { FailureKind } from "../failure-kind.ts";

/** A request to Linear that failed, or a response that does not fit its shape. Telemetry warns and goes on. */
export class LinearRequestError extends Error {
  /** What went wrong, with no part of the request, so a warning or the reason of a write holds no text of an Issue. */
  readonly problem: string;
  /** Why the request failed, from the structured data of the failure only. */
  readonly kind: FailureKind;

  constructor(request: string, problem: string, kind: FailureKind) {
    super(`${request}: ${problem}`);
    this.problem = problem;
    this.kind = kind;
  }
}

/** Linear refused the request, for example an input that it does not accept, a missing permission, or a feature of another plan. Another send gets the same answer. */
export class LinearRefused extends LinearRequestError {}

/** Linear accepts no request before a rate limit resets. Telemetry waits, so a read that it stops does not fail. */
export class LinearRateLimited extends LinearRequestError {
  constructor(request: string, problem: string) {
    super(request, problem, "unavailable");
  }
}

/** The GraphQL API of Linear. Each call parses the response into its shape, or throws a LinearRequestError with the kind of the failure. */
export type Linear = {
  graphql<S extends z.ZodType>(query: string, variables: Record<string, string | number | string[] | null>, shape: S): Promise<z.output<S>>;
};

const minute = 60_000;

/** The Linear SDK. The client loads it at its first request, so the board and a poll with no Linear team do not wait for its load. */
type Sdk = typeof import("@linear/sdk");

/** The command that prints the API key of the linear CLI. It only reads the key: it writes no file and sends no request. */
const linearTokenCommand = ["linear", "auth", "token"] as const;

/** Whether the linear that the PATH finds is signed in: it prints an API key with `linearTokenCommand`, as telemetry reads it, and the key goes nowhere. */
export async function linearSignedIn(PATH: string): Promise<boolean> {
  const [name, ...args] = linearTokenCommand;
  const program = Bun.which(name, { PATH });
  return program !== null && (await Bun.spawn([program, ...args], { stdin: "ignore", stdout: "ignore", stderr: "ignore" }).exited) === 0;
}

/** The API key of the linear CLI, so that telemetry uses the sign-in of the user. */
export async function linearToken(): Promise<string> {
  try {
    const run = Bun.spawnSync([...linearTokenCommand]);
    if (run.exitCode === 0) return run.stdout.toString().trim();
  } catch {
    // Bun throws when the linear CLI is not on the PATH. The error below tells the user what to do.
  }
  throw new LinearRequestError("linear auth token", "telemetry uses the sign-in of the linear CLI. Install the CLI, and run linear auth login.", "signIn");
}

/** The kind of each type of error of the Linear SDK. A Forbidden error tells that the sign-in has no access to the team. */
const linearErrorKinds: Record<`${LinearErrorType}`, FailureKind> = {
  AuthenticationError: "signIn",
  Forbidden: "notFound",
  NetworkError: "unavailable",
  InternalError: "unavailable",
  LockTimeout: "unavailable",
  Unknown: "unavailable",
  Ratelimited: "unavailable",
  InvalidInput: "refused",
  GraphqlError: "refused",
  FeatureNotAccessible: "refused",
  UserError: "refused",
  UsageLimitExceeded: "refused",
  BootstrapError: "refused",
  Other: "refused",
};

/**
 * The time before which Linear accepts no request, after a rate limit error: the time that Linear asks for, or the
 * reset of each limit that is used up. The rules come from https://linear.app/developers/rate-limiting.
 */
function blockedUntil(error: RatelimitedLinearError, at: number): number {
  if (error.retryAfter !== undefined) return at + error.retryAfter * 1000;
  const resets = [
    error.requestsRemaining === 0 ? error.requestsResetAt : undefined,
    error.complexityRemaining === 0 ? error.complexityResetAt : undefined,
  ].filter((reset) => reset !== undefined);
  return resets.length === 0 ? at + minute : Math.max(...resets);
}

/**
 * A client of Linear for one caller, through the Linear SDK. After Linear says that a rate limit is used up, each call
 * throws LinearRateLimited until the limit resets. `apiUrl` is the URL of the GraphQL API, the URL of Linear when
 * it is not given.
 */
export function connectLinear(token: () => Promise<string>, now: () => number, apiUrl?: string): Linear {
  let connection: Promise<{ sdk: Sdk; client: LinearClient }> | undefined;
  let waitUntil = 0;

  async function connected(): Promise<{ sdk: Sdk; client: LinearClient }> {
    connection ??= Promise.all([import("@linear/sdk"), token()]).then(([sdk, apiKey]) => ({
      sdk,
      client: new sdk.LinearClient({ apiKey, ...(apiUrl === undefined ? {} : { apiUrl }) }),
    }));
    try {
      return await connection;
    } catch (error) {
      connection = undefined;
      throw error;
    }
  }

  return {
    async graphql(query, variables, shape) {
      const request = `Linear ${JSON.stringify(variables)}`;
      if (now() < waitUntil) throw new LinearRateLimited(request, `the rate limit is used up, so telemetry reads Linear again at ${new Date(waitUntil).toISOString()}.`);
      const { sdk, client } = await connected();
      const response = await client.client.rawRequest(query, variables).catch((error: unknown) => {
        if (error instanceof sdk.RatelimitedLinearError) waitUntil = blockedUntil(error, now());
        if (error instanceof sdk.AuthenticationLinearError) connection = undefined;
        const problem = error instanceof Error ? error.message : String(error);
        const refusals = [sdk.InvalidInputLinearError, sdk.ForbiddenLinearError, sdk.FeatureNotAccessibleLinearError, sdk.GraphqlLinearError, sdk.UserLinearError, sdk.UsageLimitExceededLinearError];
        if (error instanceof sdk.RatelimitedLinearError) throw new LinearRateLimited(request, problem);
        // The SDK gives each error it parses a type, though it declares the type optional. A request that reaches no server is no LinearError.
        const kind = error instanceof sdk.LinearError ? linearErrorKinds[error.type ?? "Unknown"] : "unavailable";
        throw refusals.some((refusal) => error instanceof refusal) ? new LinearRefused(request, problem, kind) : new LinearRequestError(request, problem, kind);
      });
      const parsed = shape.safeParse(response.data);
      if (!parsed.success) throw new LinearRequestError(request, `the response does not fit its shape.\n${z.prettifyError(parsed.error)}`, "refused");
      return parsed.data;
    },
  };
}
