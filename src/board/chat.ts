import { chatPercents } from "../core/config/user-file.ts";
import type { Work } from "../core/work.ts";
import { type Contact, type Control, repoNamed } from "../telemetry/mission.ts";
import { itemText, type Line, textLine, wrap } from "./lines.ts";
import { type Item, itemsOf } from "./tree.ts";

/** The answer to a question of the chat: it loads, the harness gave it, or the harness failed. */
type Answer = { kind: "loading" } | { kind: "answer"; text: string } | { kind: "failed"; error: string };

/** The last question of the chat and its answer. A new question replaces it. */
export type Exchange = { question: string; answer: Answer };

/** The percent of the board height that one key adds to the chat box or takes from it. */
const step = 10;

/** The height percent of the chat box one step taller or shorter, in the range of `chat.height_percent`. */
export function resized(percent: number, direction: 1 | -1): number {
  return Math.max(chatPercents.min, Math.min(chatPercents.max, percent + step * direction));
}

/** The lines of the chat box: `percent` percent of the board height, with at least the rule, one line of the answer, and the input line. */
export function chatRows(percent: number, height: number): number {
  return Math.max(3, Math.min(height - 3, Math.round((percent * height) / 100)));
}

/** The question for the `ask` operation: what the user wants, each line of the board with its stage, and the question of the user. */
function chatQuestion(items: Item[], contacts: ReadonlyMap<number, Contact>, question: string): string {
  return [
    "Answer a question of the user about the planned work on the board of Lander. The chat only answers: it starts, stops, and changes nothing.",
    "",
    "The board now, with each Repo, its Projects, and their Issues and payloads, each with its stage, the reason, and the status of its mission:",
    ...items.map((item) => itemText(item, contacts)),
    "",
    `The question: ${question}`,
  ].join("\n");
}

/**
 * Asks the chat harness of the config the question, in the folder of the Repo of the selected line, with each line of the board as context.
 * The chat calls no other operation of the harness contract, so it starts, stops, and changes nothing. An error is a failed answer, and an
 * abort of the signal stops the command of the harness.
 */
export function askChat(
  control: Control,
  work: Work,
  contacts: ReadonlyMap<number, Contact>,
  selected: Item | undefined,
  question: string,
  signal: AbortSignal,
): Promise<Answer> {
  const { harness, command } = control.config.chat;
  const items = itemsOf(work, { closed: new Set(), filter: "", landed: true });
  return Promise.resolve()
    .then(() => {
      if (selected === undefined) throw new Error("The board has no Repo yet. The chat runs in the folder of the Repo of the selected line.");
      const folder = repoNamed(control.config, selected.repo).path;
      return control.adapterFor(harness).ask({ command, folder }, chatQuestion(items, contacts, question), signal);
    })
    .then(
      (text): Answer => ({ kind: "answer", text }),
      (error: Error): Answer => ({ kind: "failed", error: error.message }),
    );
}

/** The commands of the chat box. Lander runs each one by itself, and sends nothing to the chat harness. */
export const chatCommands = [{ name: "/lander-setup", does: "configure Lander with a guided set of questions" }] as const;

/** The end of the text, cut at its start with "…" to the width. */
function tail(text: string, size: number): string {
  if (Bun.stringWidth(text) <= size) return text;
  let kept = "";
  for (const char of [...text].reverse()) {
    if (Bun.stringWidth(char + kept) > size - 1) break;
    kept = char + kept;
  }
  return `…${kept}`;
}

function exchangeLines({ question, answer }: Exchange, size: number): Line[] {
  const asked = wrap(question, size - 2).map((text, at) => textLine(`${at === 0 ? "›" : " "} ${text}`, size));
  if (answer.kind === "loading") return [...asked, textLine("  waiting for the answer…", size, "dim")];
  const said = answer.kind === "answer" ? answer.text : answer.error;
  return [...asked, ...wrap(said, size - 2).map((text) => textLine(`  ${text}`, size, answer.kind === "failed" ? "bad" : undefined))];
}

/**
 * The lines of the chat box, `height` lines high: a rule with its name, the last question and the start of its answer, and the input line.
 * A draft that starts with "/" lists the commands whose names start with it, above the input. With no `config.toml`, an empty chat box names the setup.
 */
export function chatLines(exchange: Exchange | undefined, draft: string, focused: boolean, configured: boolean, size: number, height: number): Line[] {
  const room = Math.max(0, height - 2);
  const commands = focused && draft.startsWith("/") ? chatCommands.filter(({ name }) => name.startsWith(draft.trim())) : [];
  const listed = commands.map(({ name, does }) => textLine(`  ${name}  ${does}`, size, "dim")).slice(-room);
  const first = exchange === undefined && !configured ? [textLine("  No config.toml yet. Type /lander-setup in the chat box to configure Lander.", size)] : [];
  const said = [...first, ...(exchange === undefined ? [] : exchangeLines(exchange, size))].slice(0, room - listed.length);
  const input = focused ? textLine(`› ${tail(draft, size - 3)}▏`, size) : textLine(draft === "" ? "  tab ask about the planned work" : `  ${draft}`, size, "dim");
  const empty = Array.from({ length: room - said.length - listed.length }, () => textLine("", size));
  return [textLine(`── Chat ${"─".repeat(Math.max(0, size - 8))}`, size, "dim"), ...said, ...empty, ...listed, input];
}
