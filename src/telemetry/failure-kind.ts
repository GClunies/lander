/**
 * Why a request to GitHub or Linear failed, as its adapter tells it from structured data only, for example the HTTP status, the type of
 * a GraphQL error, or the class of an error of the Linear SDK, so that `lander doctor` gives the repair that fits:
 *
 * - `signIn`: the Tracker does not accept the sign-in, for example no token, HTTP 401, or a scope that the token lacks.
 * - `notFound`: the Tracker has no object for the request, or the sign-in has no access to it, for example a GitHub repository or a
 *   Linear team that the config names.
 * - `unavailable`: the Tracker or the network does not answer, for example HTTP 5xx, a network failure, or a timeout.
 * - `refused`: the Tracker refuses the request that Lander sends, for example a query that is too complex, which is a bug of Lander.
 */
export const failureKinds = ["signIn", "notFound", "unavailable", "refused"] as const;

export type FailureKind = (typeof failureKinds)[number];
