import { AuthenticationLinearError, LinearClient, RatelimitedLinearError } from "@linear/sdk";
import { z } from "zod";

/** A request to Linear that failed, or a response that does not fit its shape. Telemetry warns and goes on. */
export class LinearRequestError extends Error {
  constructor(request: string, problem: string) {
    super(`${request}: ${problem}`);
  }
}

/** The GraphQL API of Linear. Each call parses the response into its shape, or throws a LinearRequestError. */
export type Linear = {
  graphql<S extends z.ZodType>(query: string, variables: Record<string, string | string[] | null>, shape: S): Promise<z.output<S>>;
};

const minute = 60_000;

/** The API key of the linear CLI, so that telemetry uses the sign-in of the user. */
export async function linearToken(): Promise<string> {
  try {
    const run = Bun.spawnSync(["linear", "auth", "token"]);
    if (run.exitCode === 0) return run.stdout.toString().trim();
  } catch {
    // Bun throws when the linear CLI is not on the PATH. The error below tells the user what to do.
  }
  throw new LinearRequestError("linear auth token", "telemetry uses the sign-in of the linear CLI. Install the CLI, and run linear auth login.");
}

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
 * throws a LinearRequestError until the limit resets. `apiUrl` is the URL of the GraphQL API, the URL of Linear when
 * it is not given.
 */
export function connectLinear(token: () => Promise<string>, now: () => number, apiUrl?: string): Linear {
  let client: Promise<LinearClient> | undefined;
  let waitUntil = 0;

  async function connected(): Promise<LinearClient> {
    client ??= token().then((apiKey) => new LinearClient({ apiKey, ...(apiUrl === undefined ? {} : { apiUrl }) }));
    try {
      return await client;
    } catch (error) {
      client = undefined;
      throw error;
    }
  }

  return {
    async graphql(query, variables, shape) {
      const request = `Linear ${JSON.stringify(variables)}`;
      if (now() < waitUntil) throw new LinearRequestError(request, `the rate limit is used up, so telemetry reads Linear again at ${new Date(waitUntil).toISOString()}.`);
      const linear = await connected();
      const response = await linear.client.rawRequest(query, variables).catch((error: unknown) => {
        if (error instanceof RatelimitedLinearError) waitUntil = blockedUntil(error, now());
        if (error instanceof AuthenticationLinearError) client = undefined;
        throw new LinearRequestError(request, error instanceof Error ? error.message : String(error));
      });
      const parsed = shape.safeParse(response.data);
      if (!parsed.success) throw new LinearRequestError(request, `the response does not fit its shape.\n${z.prettifyError(parsed.error)}`);
      return parsed.data;
    },
  };
}
