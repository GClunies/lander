import type { Kind, Part } from "./kind.ts";
import { kinds } from "./kinds.ts";

/** The kind of the part with the name. The loader parsed each strategy with the kind of its name, so the kind exists. */
export function kindOf<P extends Part>(part: P, name: string): Extract<Kind, { part: P }> {
  const kind = kinds.find((k): k is Extract<Kind, { part: P }> => k.part === part && k.name === name);
  if (kind === undefined) throw new Error(`Lander has no ${part} kind with the name ${name}.`);
  return kind;
}
