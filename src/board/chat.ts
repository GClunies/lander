import { chatPercents } from "../core/config/user-file.ts";
import type { Work } from "../core/work.ts";
import type { MissionRow } from "../core/mission.ts";
import type { Launched } from "../telemetry/launch.ts";
import { type Contact, type Control, repoNamed } from "../telemetry/mission.ts";
import { reviewByHand } from "../telemetry/review/by-hand.ts";
import { itemText, type Line, line, type Part, spread, widthOf, wrap, wrapParts } from "./lines.ts";
import { type Item, itemsOf } from "./tree.ts";

/** The answer to a text of the chat: it loads with a line that tells what runs, the harness or a command gave it, or they failed. */
type Answer = { kind: "loading"; text: string } | { kind: "answer"; text: string } | { kind: "failed"; error: string };

/** The last question of the chat and its answer. A new question replaces it. */
export type Exchange = { question: string; answer: Answer };

/** The percent of the board height that one key adds to the chat box or takes from it. */
const step = 10;

/** The height percent of the chat box one step taller or shorter, in the range of `chat.height_percent`. */
export function resized(percent: number, direction: 1 | -1): number {
  return Math.max(chatPercents.min, Math.min(chatPercents.max, percent + step * direction));
}

/** The most lines that the chat box takes: `percent` percent of the board height, at most `room`, and at least its two borders and the input line. */
export function chatRows(percent: number, height: number, room: number): number {
  return Math.max(3, Math.min(room, Math.round((percent * height) / 100)));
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
 * What the chat needs from the board: the control, the planned work, the contact of each mission, the selected line, and the tabs: the
 * watch of the session of a review that started, and the way to the tab of a mission.
 */
type Board = {
  control: Control;
  work: Work;
  contacts: ReadonlyMap<number, Contact>;
  selected: Item | undefined;
  tabs: { started: (launched: Launched) => void; goTo: (row: MissionRow) => void };
};

/** The answer of a text, or the error of its run as a failed answer. */
function answered(run: () => Promise<string> | string): Promise<Answer> {
  return Promise.resolve()
    .then(run)
    .then(
      (text): Answer => ({ kind: "answer", text }),
      (error: Error): Answer => ({ kind: "failed", error: error.message }),
    );
}

/**
 * Asks the chat harness of the config the question, in the folder of the Repo of the selected line, with each line of the board as context.
 * The chat calls no other operation of the harness contract, so it starts, stops, and changes nothing. An abort of the signal stops the
 * command of the harness.
 */
function askChat({ control, work, contacts, selected }: Board, question: string, signal: AbortSignal): Promise<Answer> {
  const { harness, command } = control.config.chat;
  const items = itemsOf(work, { closed: new Set(), filter: "", landed: true });
  return answered(() => {
    if (selected === undefined) throw new Error("The board has no Repo yet. The chat runs in the folder of the Repo of the selected line.");
    const folder = repoNamed(control.config, selected.repo).path;
    return control.adapterFor(harness).ask({ command, folder }, chatQuestion(items, contacts, question), signal);
  });
}

/** The commands of the chat box. Lander runs each one by itself, and sends nothing to the chat harness. */
export const chatCommands = [
  { name: "/lander-setup", does: "configure Lander with a guided set of questions" },
  { name: "/review", does: "start the review of a PR in a new tab: /review <PR>" },
] as const;

/**
 * Runs `/review <PR>`, the one command of the chat that starts work: a review mission for the PR in a new tab, or the way to the tab of its
 * review mission that runs. A number names a PR of the GitHub repository of the selected line: the repository of the PR of a review line,
 * or the one repository of the Repo of the line.
 */
function reviewCommand({ control, selected, tabs }: Board, words: string[]): Promise<Answer> {
  return answered(async () => {
    const [text, ...rest] = words;
    if (text === undefined || rest.length > 0) throw new Error("Type /review <PR> to start the review of a PR in a new tab. <PR> is a URL of a PR, owner/name#12, or a number.");
    const here = selected?.kind === "review" || selected?.kind === "hand" ? [selected.pr.github_repo] : selected && repoNamed(control.config, selected.repo).github;
    const review = await reviewByHand(control, text, here);
    if (review.kind === "running") {
      tabs.goTo(review.row);
      return `${review.name} has the review mission ${review.row.id} already, so Lander goes to its tab.`;
    }
    tabs.started(review.launched);
    return `Mission ${review.launched.id} reviews ${review.name} in a new tab.`;
  });
}

/**
 * What `enter` does with the text of the chat box: `/lander-setup` opens the setup, `/review` runs in Lander, and each other text goes to the
 * chat harness. An answer has the line that shows while it loads.
 */
function sendChat(board: Board, text: string, signal: AbortSignal): { kind: "setup" } | { kind: "answer"; loading: string; answer: Promise<Answer> } {
  const [command, ...words] = text.split(/\s+/);
  if (command === "/lander-setup" && words.length === 0) return { kind: "setup" };
  if (command === "/review") return { kind: "answer", loading: "checking the PR on GitHub…", answer: reviewCommand(board, words) };
  return { kind: "answer", loading: "waiting for the answer…", answer: askChat(board, text, signal) };
}

/**
 * The sender of the chat box. `send` opens the setup for `/lander-setup`, and else it shows the answer of the text when the answer loads.
 * A new text replaces the last one, so an older answer does not show, and it stops the question that loads, as `stop` does. A command
 * can write rows, so the board reads them again after each answer.
 */
export function chatSender(board: () => Board, exchange: { get: () => Exchange | undefined; set: (shown: Exchange) => void }, on: { setup: () => void; reload: () => void }) {
  let asking = new AbortController();
  return {
    send(question: string): void {
      if (question === "") return;
      const next = new AbortController();
      const sent = sendChat(board(), question, next.signal);
      if (sent.kind === "setup") return on.setup();
      asking.abort();
      asking = next;
      const shown: Exchange = { question, answer: { kind: "loading", text: sent.loading } };
      exchange.set(shown);
      sent.answer
        .then((answer) => {
          if (exchange.get() === shown) exchange.set({ question, answer });
        })
        .then(on.reload);
    },
    stop: () => asking.abort(),
  };
}

/** The status of the chat at the left of the bottom border: what runs while an answer loads, and else idle. */
export function chatStatus(exchange: Exchange | undefined): Part[] {
  if (exchange?.answer.kind === "loading") return [{ text: "◌", color: "accent" }, { text: ` ${exchange.answer.text}`, color: "muted" }];
  return [{ text: "○", color: "faint" }, { text: " idle", color: "muted" }];
}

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

/** The last question and its answer. While the answer loads, the status in the bottom border tells what runs. */
function exchangeLines({ question, answer }: Exchange, size: number): Line[] {
  const asked = wrap(question, size - 2).map((text, at) => line([{ text: at === 0 ? "› " : "  ", color: "muted" }, { text, color: "muted" }], size));
  if (answer.kind === "loading") return asked;
  const said = answer.kind === "answer" ? answer.text : answer.error;
  return [...asked, ...wrap(said, size - 2).map((text) => line([{ text: `  ${text}`, ...(answer.kind === "failed" ? { color: "bad" as const } : {}) }], size))];
}

/**
 * The lines inside the chat box, at most `room` lines: the last question and the start of its answer, then the input line. A draft that
 * starts with "/" lists the commands whose names start with it, above the input. With no `config.toml`, the first line names the setup.
 */
export function chatLines(exchange: Exchange | undefined, draft: string, focused: boolean, configured: boolean, size: number, room: number): Line[] {
  const commands = focused && draft.startsWith("/") ? chatCommands.filter(({ name }) => name.startsWith(draft.trim())) : [];
  const width = Math.max(...chatCommands.map(({ name }) => name.length));
  const listed = commands.map(({ name, does }) => line([{ text: name.padEnd(width), color: "accent" }, { text: `  ${does}`, color: "muted" }], size)).slice(Math.max(0, commands.length - (room - 1)));
  const first = exchange === undefined && !configured ? wrap("No config.toml yet. Type /lander-setup in the chat box to configure Lander.", size).map((text) => line([{ text }], size)) : [];
  const said = [...first, ...(exchange === undefined ? [] : exchangeLines(exchange, size))].slice(0, Math.max(0, room - 1 - listed.length));
  const input = focused
    ? line([{ text: "› ", color: "accent" }, { text: `${tail(draft, size - 3)}▏` }], size)
    : line([{ text: "› ", color: "faint" }, draft === "" ? { text: "Ask about the planned work…", color: "faint" } : { text: draft, color: "muted" }], size);
  return [...said, ...listed, input];
}

/** The parts, cut with "…" to the width when they are wider. */
function cut(parts: Part[], size: number): Part[] {
  return widthOf(parts) <= size ? parts : line(parts, Math.max(0, size)).parts;
}

/**
 * The chat box, `rows` lines high at most: the title and the tag in the top border, the inner lines of `body` for the room that it
 * gives, and the status and the keys in the bottom border. A notice that wraps takes the room of the body, which keeps at least one line.
 */
type Box = { title: string; tag: string; rows: number; body: (room: number) => Line[]; status: Part[]; keys: Part[]; focused: boolean };

/**
 * The lines of the chat box, `size` wide, with one cell of margin at each side. A focused box has the brighter border. The top border
 * cuts the tag before the title. When the status and the keys do not both fit in the bottom border, the status leaves it, and keys that
 * still do not fit, such as a long notice, wrap whole onto the last lines inside the box.
 */
export function boxLines({ title, tag, rows, body, status, keys, focused }: Box, size: number): Line[] {
  const edge = (text: string): Part => ({ text, color: focused ? "lineFocus" : "line" });
  const padded = (parts: Part[]): Part[] => (parts.length === 0 ? [] : [{ text: " " }, ...parts, { text: " " }]);
  const ruled = (open: string, left: Part[], right: Part[], close: string): Line => {
    const head = [{ text: " " }, edge(open), ...padded(left)];
    const end = [...padded(right), edge(`─${close}`), { text: " " }];
    return line([...head, edge("─".repeat(Math.max(0, size - widthOf(head) - widthOf(end)))), ...end], size);
  };
  const inner = (parts: Part[]): Line => line([{ text: " " }, edge("│"), { text: " " }, ...line(parts, size - 6).parts, { text: " " }, edge("│"), { text: " " }], size);
  // A border keeps at least one "─" between its texts: it needs 8 cells besides one text, and 10 besides two.
  const titled = cut([{ text: title, color: focused ? "text" : "muted" }], size - 8);
  const tagRoom = size - 10 - widthOf(titled);
  const tagged = tagRoom > 1 ? cut([{ text: tag, color: "muted" }], tagRoom) : [];
  const bordered = widthOf(keys) + 8 <= size;
  const above = bordered ? [] : wrapParts(keys, size - 6);
  const left = widthOf(status) + (bordered ? widthOf(keys) + 10 : 8) <= size ? status : [];
  return [
    ruled("╭", titled, tagged, "╮"),
    ...body(Math.max(1, rows - 2 - above.length)).map(({ parts }) => inner(parts)),
    ...above.map(inner),
    ruled("╰", left, bordered ? keys : [], "╯"),
  ];
}

/** The line of the keys at the bottom of the board while the chat box does not show, with the keys at the right. */
export function keysLine(keys: Part[], size: number): Line {
  return spread([], cut(keys, size - 2), size);
}
