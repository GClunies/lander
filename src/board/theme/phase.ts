import type { Phase } from "../../core/sync/values.ts";
import type { Part } from "../lines.ts";
import type { Token } from "./theme.ts";

/** The look of each phase, in the order of the work. None is `bad` or `warn`, because these mean failed and needs the user. */
export const phaseMarks: Readonly<Record<Phase, { glyph: string; word: string; color: Token }>> = {
  triage: { glyph: "◇", word: "Triage", color: "purple" },
  backlog: { glyph: "○", word: "Backlog", color: "muted" },
  planned: { glyph: "◔", word: "Planned", color: "accent" },
  started: { glyph: "◑", word: "Started", color: "orange" },
  completed: { glyph: "✓", word: "Completed", color: "good" },
  cancelled: { glyph: "⊘", word: "Cancelled", color: "muted" },
  duplicate: { glyph: "=", word: "Duplicate", color: "muted" },
};

/** The glyph and the word of a phase in its color, for example "◑ Started". */
export function phaseParts(phase: Phase): [Part, Part] {
  const { glyph, word, color } = phaseMarks[phase];
  return [{ text: glyph, color }, { text: ` ${word}`, color, whole: true }];
}
