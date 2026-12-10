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

/** One kind of one part. `settings` parses a table of the kind, with its `kind` key. */
export type Kind = { part: Part; name: string; settings: Field<unknown> };

export function defineKind<P extends Part, K extends KindName<P>>(
  part: P,
  name: K,
  fields: { [F in keyof Kinds[P][K]]: Field<Kinds[P][K][F]> },
): Kind {
  return { part, name, settings: table({ kind: choice([name]), ...fields }) };
}
