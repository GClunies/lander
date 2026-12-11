import { chatPercents } from "../core/config/user-file.ts";
import type { Work } from "../core/work.ts";
import type { MissionRow } from "../core/mission.ts";
import type { Launched } from "../telemetry/launch.ts";
import { type Contact, type Control, repoNamed } from "../telemetry/mission.ts";
import { reviewByHand } from "../telemetry/review/by-hand.ts";
import { itemText, type Line, textLine, wrap } from "./lines.ts";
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
  if (answer.kind === "loading") return [...asked, textLine(`  ${answer.text}`, size, "dim")];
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
  const width = Math.max(...chatCommands.map(({ name }) => name.length));
  const listed = commands.map(({ name, does }) => textLine(`  ${name.padEnd(width)}  ${does}`, size, "dim")).slice(-room);
  const first = exchange === undefined && !configured ? [textLine("  No config.toml yet. Type /lander-setup in the chat box to configure Lander.", size)] : [];
  const said = [...first, ...(exchange === undefined ? [] : exchangeLines(exchange, size))].slice(0, room - listed.length);
  const input = focused ? textLine(`› ${tail(draft, size - 3)}▏`, size) : textLine(draft === "" ? "  tab ask about the planned work" : `  ${draft}`, size, "dim");
  const empty = Array.from({ length: room - said.length - listed.length }, () => textLine("", size));
  return [textLine(`── Chat ${"─".repeat(Math.max(0, size - 8))}`, size, "dim"), ...said, ...empty, ...listed, input];
}
