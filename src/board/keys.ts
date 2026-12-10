import type { useKeyboard } from "@opentui/solid";

/** A key that the board reads, as OpenTUI gives it. */
export type Key = Parameters<Parameters<typeof useKeyboard>[0]>[0];

/** The name of a key, with a capital letter for shift and a letter, for example "R", and "shift+return" for shift and enter. */
export function nameOf(key: Key): string {
  if (key.shift && key.name === "return") return "shift+return";
  return key.shift && /^[a-z]$/.test(key.name) ? key.name.toUpperCase() : key.name;
}

/** The text after a key of a text input: backspace removes the last character, and a key with one character adds it. */
export function edited(text: string, key: Key): string {
  if (key.name === "backspace") return text.slice(0, -1);
  if (!key.ctrl && !key.meta && [...key.sequence].length === 1 && key.sequence >= " ") return text + key.sequence;
  return text;
}
