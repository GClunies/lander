import type { Choice, Form, Step } from "./edit.ts";
import { type Line, line, type Part, plain, wrapParts } from "../lines.ts";

/** The ID of an item of the detail pane that offers actions: the name of its section and its number there, for example "follow-up:3". */
export type ItemId = `${string}:${number}`;

/** Whether the selected place of the detail pane is an item, not a field. */
export function isItemId(stop: string): stop is ItemId {
  return stop.includes(":");
}

/**
 * An item of a section of the detail pane that Lander or an agent can act on. `text` says what it is about, and `proposal` what the proposed
 * action does. The proposed action changes something outside the board, so it opens its confirm. `others` are the other actions, and `title`
 * is the title of the popup that lists each action.
 */
export type ActionItem = { id: ItemId; title: string; text: string; proposal?: string; proposed: { label: string; menuLabel?: string; confirm: () => Step }; others: Choice[] };

/** What a click presses: a key of the popup, or a key on an item or on the heading of the Lifecycle in the detail pane, which the click selects first. */
export type Button = { key: "return" | "escape" } | { key: "return" | "a"; item: ItemId | "lifecycle" };

/** A button: its label on its own background, with the name of its key in front while the key works. */
export function buttonParts(key: string | undefined, label: string, button: Button): Part[] {
  const part = (text: string, look: Partial<Part> = {}): Part => ({ text, button, chip: true, whole: true, ...look });
  return [part(" "), ...(key === undefined ? [] : [part(`${key} `, { color: "accent", bold: true })]), part(`${label} `)];
}

/** The lines under an item: its proposal when it has one, then the buttons of its actions. */
export function actionLines({ id, proposal, proposed, others }: ActionItem, selected: boolean, size: number): Line[] {
  const indented = (by: number, parts: Part[]) => line([{ text: " ".repeat(by) }, ...parts], size, selected);
  const key = (name: string) => (selected ? name : undefined);
  const lines = proposal === undefined ? [] : wrapParts([{ text: "→ Proposed: ", color: "muted", whole: true }, { text: plain(proposal) }], size - 7);
  const buttons = buttonParts(key("enter"), proposed.label, { key: "return", item: id });
  if (others.length > 0) buttons.push({ text: "  " }, ...buttonParts(key("a"), "Other actions", { key: "a", item: id }));
  return [...lines.map((parts, at) => indented(at === 0 ? 4 : 6, parts)), indented(6, buttons)];
}

/** The popup of the confirm of the proposed action. */
export function confirmForm({ proposed }: ActionItem): Form {
  return { step: proposed.confirm(), back: undefined, error: "" };
}

/** The popup that lists each action of the item, with the proposed one first. */
export function actionsForm({ title, text, proposed, others }: ActionItem): Form {
  const first: Choice = { label: proposed.menuLabel ?? proposed.label, value: { text: "proposed", color: "faint" }, current: false, choose: proposed.confirm };
  return { step: { kind: "list", title, about: { paragraphs: [{ text, color: "muted" }], top: 0 }, choices: [first, ...others], index: 0, filter: undefined }, back: undefined, error: "" };
}
