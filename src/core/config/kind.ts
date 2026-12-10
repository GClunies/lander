import { choice, type Field, table } from "./field.ts";

// Each kind module adds its kind to one of these interfaces, with the keys of its table. Knip does not see
// module augmentation, so the tag @public keeps the interfaces off its list of unused exports.
/** @public */
export interface LiveKinds {}
/** @public */
export interface PromoteKinds {}
/** @public */
export interface QaKinds {}

type Kinds = { live: LiveKinds; promote: PromoteKinds; qa: QaKinds };
export type Part = keyof Kinds;
export type KindName<P extends Part> = keyof Kinds[P] & string;

/** A strategy of one part of a rung, for example `{ kind: "branch", branch: "develop" }`. */
export type Strategy<P extends Part> = { [K in KindName<P>]: { kind: K } & Kinds[P][K] }[KindName<P>];

/** What the strategies of a rung read from GitHub and from the Repo, for one GitHub repository. Telemetry gives it. */
export type Facts = {
  /** Whether the branch or the commit `ref` contains the commit. */
  contains(ref: string, commit: string): Promise<boolean>;
  /** The head commit of the newest run of the workflow file on the branch that passed, or undefined. */
  passedRun(workflow: string, branch: string): Promise<string | undefined>;
  /** The commit of the newest deployment to the environment that succeeded, or undefined. */
  deployed(environment: string): Promise<string | undefined>;
  /** Whether the command exits with 0 in the folder of the Repo, with the commit as its last argument. */
  succeeds(command: string, commit: string): Promise<boolean>;
  /** The numbers of the open PRs from the branch `from` to the branch `to`. */
  openPullRequests(from: string, to: string): Promise<number[]>;
};

/** What a kind of each part does with a strategy `S` of its kind. */
type Behaviors<S> = {
  /** A live kind tells whether the commit is on the rung. */
  live: { holds(strategy: S, commit: string, facts: Facts): Promise<boolean> };
  /**
   * A promote kind gives the promotion that the team prefers, for the first prompt, or undefined when the commit gets to the rung with no
   * promotion. A kind whose promotion is a PR gives the open PRs that promote to the rung, and the approval of such a PR is the yes of the user.
   */
  promote: { preference(strategy: S): string | undefined; pullRequests?(strategy: S, facts: Facts): Promise<number[]> };
  /**
   * A qa kind gives the QA that the team prefers, for the first prompt, from the strategy and the QA skill that the config names for the
   * harness, or undefined when the team prefers no method, so that the mission chooses how to check the change.
   */
  qa: { preference(strategy: S, qaSkill: string | undefined): string | undefined };
};

/** One kind of one part. `settings` parses a table of the kind, with its `kind` key, and the behavior of the kind gets only the strategies of its kind. */
export type Kind = { [P in Part]: { part: P; name: string; settings: Field<unknown> } & Behaviors<Strategy<P>>[P] }[Part];

/** A kind of a part, with the check of each key, and with what the kind does. */
export function defineKind<P extends Part, K extends KindName<P>>(
  part: P,
  name: K,
  fields: { [F in keyof Kinds[P][K]]: Field<Kinds[P][K][F]> },
  behavior: Behaviors<{ kind: K } & Kinds[P][K]>[P],
): Kind {
  // Each caller picks a kind by the `kind` of its strategy, so the behavior gets only the strategies that `settings` parsed for this kind.
  return { part, name, settings: table({ kind: choice([name]), ...fields }), ...behavior } as Kind;
}
