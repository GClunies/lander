import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { Setting } from "../../core/config/settings.ts";
import type { Findings } from "../../telemetry/doctor.ts";
import { broken, type Hint, type Line, line, type Part } from "../lines.ts";
import type { Token } from "../theme.ts";
import { type Draft, type Fact, type Facts, factKey, type Need, type Question, walk } from "./questions.ts";

/** The text input of a question: the place in the list, the typed text, and the result of the check of the typed text, which the board runs. */
type Input = { readonly cursor: number; readonly text: string; readonly check: { readonly text: string; readonly fault: string | undefined } | undefined };

/** The end of the setup: the error of the loader for the write, or the write with the findings of `lander doctor`, which load. */
type Result = { readonly kind: "refused"; readonly error: string } | { readonly kind: "written"; readonly findings: Findings | undefined };

/**
 * The guided setup in the chat box: the keys of `config.toml` and the facts that the questions read, the answer to each question by its
 * ID, the place of the question that it shows, and the input. The place after the last question shows the changes and asks for a yes.
 */
export type Setup = {
  readonly draft: Draft;
  readonly facts: Facts;
  readonly answers: ReadonlyMap<string, string>;
  readonly at: number;
  readonly input: Input;
  readonly result: Result | undefined;
};

/** One change of the setup: the key, its old value, and its new value. */
type Change = { readonly key: string; readonly old: string; readonly next: string };

/** What a key does in the setup: it gives the next setup, it stops the setup with no write, or it writes the texts of the answers. */
type Press = { readonly kind: "setup"; readonly setup: Setup } | { readonly kind: "stop" } | { readonly kind: "write"; readonly texts: ReadonlyMap<string, string> };

/** The questions and the texts of the setup. */
function walked(setup: Setup) {
  return walk(setup.draft, setup.facts, setup.answers);
}

/** The input of a question: the list selects the answer first, and a text input starts with an answer that is not the current value. */
function inputOf(question: Question | undefined): Input {
  if (question?.ask.kind !== "list") return { cursor: 0, text: question === undefined || question.answer === question.current ? "" : question.answer, check: undefined };
  return { cursor: Math.max(0, question.ask.options.findIndex(({ text }) => text === question.answer)), text: "", check: undefined };
}

/** A new setup on the keys of `config.toml`, at its first question. */
export function startSetup(draft: Draft): Setup {
  const setup: Setup = { draft, facts: new Map(), answers: new Map(), at: 0, input: inputOf(undefined), result: undefined };
  return { ...setup, input: inputOf(walked(setup).questions[0]) };
}

/** The question that the setup shows, or undefined after the last question. */
export function questionOf(setup: Setup): Question | undefined {
  return walked(setup).questions[setup.at];
}

/** The setup at a place, with the input of its question. */
function moved(setup: Setup, answers: ReadonlyMap<string, string>, at: number): Setup {
  const next = { ...setup, answers, at, result: undefined };
  return { ...next, input: inputOf(walked(next).questions[at]) };
}

/** The setup with a fact, so the questions that need it get their options. A fact that loads keeps the cursor on the answer. */
export function withFact(setup: Setup, need: Need, fact: Fact): Setup {
  const next = { ...setup, facts: new Map([...setup.facts, [factKey(need), fact]]) };
  const question = walked(next).questions[next.at];
  return question?.ask.kind === "list" ? { ...next, input: inputOf(question) } : next;
}

/** The changes of the texts: each key whose value changes, with its old and its new value as the config menu shows it. */
function changesOf(setup: Setup): Change[] {
  const { texts } = walked(setup);
  const next = setup.draft.with(texts);
  const shown = (setting: Setting | undefined) => (setting === undefined || setting.text === "" ? "default" : setting.isDefault ? `${setting.text} (default)` : setting.text);
  return [...texts.keys()].map((key) => ({
    key,
    old: shown(setup.draft.settings.find((s) => s.key === key)),
    next: shown(next.find((s) => s.key === key)),
  }));
}

const moves: Partial<Record<string, number>> = { j: 1, down: 1, k: -1, up: -1 };

/** What the key with the name does in the setup. `typed` gives the text after the key in the text input. */
export function pressSetup(setup: Setup, name: string, typed: (text: string) => string): Press {
  const next = (changed: Partial<Setup>): Press => ({ kind: "setup", setup: { ...setup, ...changed } });
  if (setup.result?.kind === "written" || name === "escape") return { kind: "stop" };
  const { questions, texts } = walked(setup);
  const question = questions[setup.at];
  if (name === "left") return setup.at === 0 ? next({}) : { kind: "setup", setup: moved(setup, setup.answers, setup.at - 1) };
  if (question === undefined) return name === "y" ? { kind: "write", texts } : next({});
  const answer = (text: string): Press => ({ kind: "setup", setup: moved(setup, new Map([...setup.answers, [question.id, text]]), setup.at + 1) });
  const { input } = setup;
  if (question.ask.kind === "list") {
    const move = moves[name];
    if (move !== undefined) return next({ input: { ...input, cursor: Math.max(0, Math.min(question.ask.options.length - 1, input.cursor + move)) } });
    const chosen = question.ask.options[input.cursor];
    return name === "return" && chosen !== undefined ? answer(chosen.text) : next({});
  }
  if (name === "return") {
    if (input.text === "") return question.current === "" ? next({}) : answer(question.current);
    // Enter takes only a text that passed the check of the loader.
    return input.check?.text === input.text && input.check.fault === undefined ? answer(input.text) : next({});
  }
  const text = typed(input.text);
  return next({ input: { ...input, text, check: text === input.text ? input.check : undefined } });
}

/** The setup with the result of the check of a text, when the input still has that text. */
export function withCheck(setup: Setup, text: string, fault: string | undefined): Setup {
  return setup.input.text === text ? { ...setup, input: { ...setup.input, check: { text, fault } } } : setup;
}

/** The setup with a typed text of the input, for example the completion of a folder. */
export function withText(setup: Setup, text: string): Setup {
  return { ...setup, input: { ...setup.input, text, check: undefined } };
}

/** The setup after its write: the error of the loader, or the findings of `lander doctor` when they load. */
export function withResult(setup: Setup, result: Result): Setup {
  return { ...setup, result };
}

/** The path with its last part completed to the longest start that the names of the folders in its parent folder share. A path with one match gets a slash. */
export async function completeFolder(text: string): Promise<string> {
  const path = text.startsWith("~/") ? join(homedir(), text.slice(2)) : text;
  const [parent, start] = path.endsWith("/") ? [path, ""] : [dirname(path), path.slice(dirname(path).length + 1)];
  const entries = await readdir(parent, { withFileTypes: true }).catch(() => []);
  const names = entries.filter((entry) => entry.isDirectory() && entry.name.startsWith(start) && !entry.name.startsWith(".")).map(({ name }) => name);
  const [first] = names;
  if (first === undefined) return text;
  let shared = first;
  for (const name of names) while (!name.startsWith(shared)) shared = shared.slice(0, -1);
  return `${text.slice(0, text.length - start.length)}${shared}${names.length === 1 ? "/" : ""}`;
}

/** The keys of the setup while it has the keys, for the bottom border of the chat box. */
export function setupKeys(setup: Setup): Hint[] {
  if (setup.result?.kind === "written") return [["any key", "close"]];
  const question = questionOf(setup);
  if (question === undefined) return [["y", "write config.toml"], ["←", "back"], ["esc", "stop, and write nothing"]];
  if (question.ask.kind === "list") return [["j k", "move"], ["enter", "select"], ["←", "back"], ["esc", "stop"]];
  return [["enter", setup.input.text === "" ? "keep" : "save"], ...(question.ask.folder ? [["tab", "complete"] as const] : []), ["←", "back"], ["esc", "stop"]];
}

function rows(texts: readonly string[], size: number, color?: Token): Line[] {
  return texts.flatMap((text) => broken(text, size)).map((text) => line([{ text, ...(color === undefined ? {} : { color }) }], size));
}

/** The lines of the question: its help, its options or its input, and its notes. The list scrolls to keep the cursor in the room. */
function questionLines(setup: Setup, question: Question, size: number, room: number): Line[] {
  const help = rows([question.help], size, "muted");
  const loading = question.needs === undefined ? [] : ["Lander reads the options…"];
  if (question.ask.kind === "text") {
    const { input } = setup;
    const check = input.check === undefined || input.text === "" ? [] : input.check.fault === undefined ? rows(["✓ The check of the loader passes."], size, "good") : rows([input.check.fault], size, "bad");
    const kept = input.text === "" ? rows([question.current === "" ? "Type a value." : `enter keeps ${question.current}`], size, "muted") : [];
    return [...help, line([{ text: "› ", color: "accent" }, { text: `${input.text}▏` }], size), ...kept, ...check].slice(0, room);
  }
  const { options } = question.ask;
  const chosen = options[setup.input.cursor]?.text ?? "";
  const notes = rows([...loading, ...question.notes(chosen)], size, "muted");
  const space = Math.max(1, room - help.length - notes.length);
  const top = Math.max(0, Math.min(setup.input.cursor - space + 1, options.length - space));
  const listed = options.slice(top, top + space).map((option, at) => {
    const selected = top + at === setup.input.cursor;
    const marker: Part = selected ? { text: "› ", color: "accent", bold: true } : { text: "  " };
    const current: Part = option.text === question.current ? { text: "● ", color: "accent" } : { text: "  " };
    return line([marker, current, { text: option.label, bold: selected }], size);
  });
  return [...help, ...listed, ...notes].slice(0, room);
}

/** The lines of the findings of `lander doctor`: each fault with its repair, then each note apart from the faults. */
function doctorLines(findings: Findings | undefined, size: number): Line[] {
  if (findings === undefined) return rows(["lander doctor runs its checks…"], size, "muted");
  const { faults, notes } = findings;
  const faultLines = faults.length === 0 ? rows(["lander doctor finds no fault."], size, "muted") : rows(faults.map(({ fault, repair }) => `${fault} Repair: ${repair}`), size, "bad");
  return [...faultLines, ...rows(notes.map(({ note, check, repair }) => `Note: ${note} Check: ${check} Repair: ${repair}`), size, "muted")];
}

/** The lines of the changes, the error of the write, or the result of the write with the findings of `lander doctor`. */
function endLines(setup: Setup, file: string, size: number): Line[] {
  if (setup.result?.kind === "written") {
    const shown = file.startsWith(`${homedir()}/`) ? `~${file.slice(homedir().length)}` : file;
    return [...rows([`Lander wrote ${shown}. The board and telemetry use the new values.`], size, "good"), ...doctorLines(setup.result.findings, size)];
  }
  const changes = changesOf(setup);
  const error = setup.result?.kind === "refused" ? rows([setup.result.error], size, "bad") : [];
  if (changes.length === 0) return [...rows(["No change. y writes nothing."], size, "muted"), ...error];
  return [...rows(changes.map(({ key, old, next }) => `${key}: ${old} -> ${next}`), size), ...error];
}

/** The title of the chat box while the setup runs: the place of the question, or the changes. */
export function setupTitle(setup: Setup): string {
  const { questions } = walked(setup);
  const question = questions[setup.at];
  return `Setup · ${setup.result?.kind === "written" ? "done" : question === undefined ? "the changes" : `${setup.at + 1} of ${questions.length} · ${question.title}`}`;
}

/** The lines inside the chat box while the setup runs, `room` lines high: the question, or the changes. */
export function setupLines(setup: Setup, file: string, size: number, room: number): Line[] {
  const question = questionOf(setup);
  const body = question === undefined || setup.result?.kind === "written" ? endLines(setup, file, size).slice(0, room) : questionLines(setup, question, size, room);
  return [...body, ...Array.from({ length: room - body.length }, () => line([], size))];
}
