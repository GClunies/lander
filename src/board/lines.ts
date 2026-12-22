import { type ProjectReview, pullRequestIdsOf } from "../core/project.ts";
import type { Stage } from "../core/stage.ts";
import type { Write } from "../core/sync/write.ts";
import type { Work } from "../core/work.ts";
import type { Contact } from "../telemetry/agent.ts";
import type { TelemetryState } from "../telemetry/process/background.ts";
import type { Token } from "./theme/theme.ts";
import { type Item, agentIdOf, requestRow } from "./tree.ts";

/**
 * A part of a line. A part with no color has the color `text`. A line that wraps never breaks at a space of a `whole` part, so a mark
 * or a key hint that starts with its space stays on the line of the glyph or the key before it.
 */
export type Part = { text: string; color?: Token; bold?: boolean; whole?: boolean };
/** One line of the screen, as wide as the screen. `band` marks the selected line and the lines of the preview. */
export type Line = { parts: Part[]; band: boolean };

/** The look of a stage or of the status of an agent: a glyph and a word, so that no state shows by its color alone. */
type Mark = { glyph: string; word: string; color: Token };

const stageMarks: Record<Stage["kind"], Mark> = {
  planned: { glyph: "○", word: "planned", color: "faint" },
  working: { glyph: "◐", word: "working", color: "text" },
  ci: { glyph: "◑", word: "CI", color: "text" },
  "in-review": { glyph: "◑", word: "in review", color: "text" },
  mergeable: { glyph: "●", word: "mergeable", color: "accent" },
  merged: { glyph: "◆", word: "merged", color: "muted" },
  qa: { glyph: "◆", word: "QA", color: "text" },
  "qa-failed": { glyph: "✕", word: "QA failed", color: "bad" },
  "qa-passed": { glyph: "◆", word: "QA passed", color: "good" },
  landed: { glyph: "✓", word: "landed", color: "good" },
  "no-qa-rungs": { glyph: "✓", word: "no QA rungs", color: "muted" },
};

const contactMarks: Record<Contact["kind"], Mark & { label: Token }> = {
  working: { glyph: "●", word: "working", color: "good", label: "muted" },
  idle: { glyph: "○", word: "idle", color: "faint", label: "faint" },
  needs_user: { glyph: "◆", word: "needs you", color: "warn", label: "warn" },
  lost: { glyph: "✕", word: "lost contact", color: "bad", label: "bad" },
};

/** The look of the outcome of a write, or of a write with no outcome yet. */
export const outcomeMarks: Record<NonNullable<Write["outcome"]> | "pending", Mark> = {
  pending: { glyph: "◌", word: "pending", color: "muted" },
  done: { glyph: "✓", word: "done", color: "good" },
  skipped: { glyph: "↷", word: "skipped", color: "warn" },
  failed: { glyph: "✕", word: "failed", color: "bad" },
};

/** The glyph and the word of the outcome of a write, for example "✕ failed". */
export function outcomeParts(outcome: keyof typeof outcomeMarks): [Part, Part] {
  return markParts(outcomeMarks[outcome], "own");
}

/** The words of the mark of a pending write, which the status text of a line with the mark names. */
const pendingWords = `write ${outcomeMarks.pending.word}`;

/**
 * The mark of a pending write, "◌ write pending", which the row of an Issue shows while its newest write is pending, and the line of a
 * create of an Issue shows. A write that telemetry settles as skipped or failed shows only its notice and its line in the detail pane.
 */
export function pendingParts(): Part[] {
  const [glyph, word] = outcomeParts("pending");
  return [glyph, { ...word, text: ` write${word.text}` }];
}

/** CI with a failed check has its own word, so that it does not show by its color alone. */
const failedCi: Mark = { glyph: "◑", word: "CI failed", color: "bad" };
/** A mergeable PR that waits for the answer of the user has its own word, because a narrow board leaves out the reason that asks. */
const asksMerge: Mark = { glyph: "●", word: "merge?", color: "warn" };

/** The look of the stage: the mark of its kind, for CI whether a check failed, and for a mergeable PR whether it asks the user. */
function markOf(stage: Stage): Mark {
  if (stage.kind === "ci" && stage.failed) return failedCi;
  return stage.kind === "mergeable" && stage.asks ? asksMerge : stageMarks[stage.kind];
}

/** The marks in the order of the climb, as the header counts them. */
const climbMarks = (Object.keys(stageMarks) as Stage["kind"][]).flatMap((kind) => [stageMarks[kind], ...(kind === "ci" ? [failedCi] : kind === "mergeable" ? [asksMerge] : [])]);

/** The text on one line: each run of control characters, a newline too, becomes one space. */
export function plain(text: string): string {
  return text.replace(/\p{Cc}+/gu, " ");
}

/** The text, cut with "…" or filled with spaces to the width. */
export function fit(text: string, size: number): string {
  if (size <= 0) return "";
  if (Bun.stringWidth(text) <= size) return text + " ".repeat(size - Bun.stringWidth(text));
  let cut = "";
  for (const char of text) {
    if (Bun.stringWidth(cut + char) > size - 1) break;
    cut += char;
  }
  return `${cut}…${" ".repeat(Math.max(0, size - 1 - Bun.stringWidth(cut)))}`;
}

/** The width of the parts on the screen. */
export function widthOf(parts: Part[]): number {
  return parts.reduce((sum, part) => sum + Bun.stringWidth(part.text), 0);
}

/** The lines of the text, broken at spaces to the width. */
export function wrap(text: string, size: number): string[] {
  return text.split(/\r?\n/).flatMap((paragraph) => {
    const lines: string[] = [];
    let current = "";
    for (const word of plain(paragraph).split(" ")) {
      if (current !== "" && Bun.stringWidth(`${current} ${word}`) > size) {
        lines.push(current);
        current = word;
      } else {
        current = current === "" ? word : `${current} ${word}`;
      }
    }
    return [...lines, current];
  });
}

/**
 * The lines of the parts, broken at spaces to the width, each part with its color. A line breaks at no space of a `whole` part. A line
 * starts with no space, and a word wider than the line stays whole for `line` to cut.
 */
export function wrapParts(parts: Part[], size: number): Part[][] {
  // Each word is the pieces between two spaces where a line can break, with the spaces before it. Right after a piece, `gap` is
  // undefined, and the next piece joins that word.
  const words: { gap: string; pieces: Part[] }[] = [];
  let gap: string | undefined = "";
  for (const part of parts) {
    for (const text of part.whole ? [part.text] : (part.text.match(/ +|[^ ]+/g) ?? [])) {
      const space = !part.whole && text.startsWith(" ");
      if (space) gap = (gap ?? "") + text;
      else if (gap === undefined) words.at(-1)?.pieces.push({ ...part, text });
      else words.push({ gap, pieces: [{ ...part, text }] });
      if (!space) gap = undefined;
    }
  }
  let current: Part[] = [];
  const lines = [current];
  let width = 0;
  const add = (part: Part) => {
    const last = current[current.length - 1];
    if (last !== undefined && last.color === part.color && last.bold === part.bold) current[current.length - 1] = { ...last, text: last.text + part.text };
    else current.push(part);
    width += Bun.stringWidth(part.text);
  };
  for (const { gap: before, pieces } of words) {
    if (width > 0 && width + before.length + widthOf(pieces) > size) {
      current = [];
      lines.push(current);
      width = 0;
    } else if (width > 0 && before !== "") add({ text: before });
    for (const piece of pieces) add(piece);
  }
  return lines;
}

/** The lines of the text, broken at spaces, and inside a word that is wider than the line. */
export function broken(text: string, size: number): string[] {
  return wrap(text, size).flatMap((part) => part.match(new RegExp(`.{1,${Math.max(1, size)}}`, "gu")) ?? [""]);
}

/** The age of a time, for example "now", "5m", "3h", or "2d". */
export function ago(time: number | null, now: number): string {
  if (time === null) return "";
  const minutes = Math.floor((now - time) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h`;
  return `${Math.floor(minutes / (24 * 60))}d`;
}

/** A line as wide as the screen: each part that does not fit is cut, and spaces fill the rest. OpenTUI draws an empty text one cell wide, so the line has no empty part. */
export function line(parts: Part[], size: number, band = false): Line {
  const fitted: Part[] = [];
  let left = size;
  for (const part of parts) {
    const text = fit(part.text, Math.min(Bun.stringWidth(part.text), left));
    left -= Bun.stringWidth(text);
    if (text !== "") fitted.push({ ...part, text });
  }
  return { parts: left === 0 ? fitted : [...fitted, { text: " ".repeat(left) }], band };
}

/** A line of one text, one cell in from the left edge. */
export function textLine(text: string, size: number, color?: Token, bold?: boolean): Line {
  return line([{ text: " " }, { text, ...(color === undefined ? {} : { color }), ...(bold ? { bold } : {}) }], size);
}

/** A line with the left parts at the left and the right parts at the right, each one cell in from its edge. Right parts that do not fit leave the line. */
function spread(left: Part[], right: Part[], size: number): Line {
  const room = size - 2 - widthOf(left);
  const shown = widthOf(right) <= room ? right : [];
  return line([{ text: " " }, ...left, { text: " ".repeat(Math.max(0, room - widthOf(shown))) }, ...shown], size);
}

/** A key and what it does, for example `["enter", "open"]`. */
export type Hint = readonly [key: string, does: string];

/** The parts of the keys: each key in the accent color, with what it does muted, two cells apart. A key and what it does stay on one line. */
export function hintParts(hints: readonly Hint[]): Part[] {
  return hints.flatMap(([key, does], at): Part[] => [...(at === 0 ? [] : [{ text: "  " }]), { text: key, color: "accent", whole: true }, { text: ` ${does}`, color: "muted", whole: true }]);
}

/** The glyph and the word of a stage, for example "◑ CI failed" in the color `bad`. A planned stage has a muted word. */
export function stageParts(stage: Stage, word: Token | "own" = "own"): [Part, Part] {
  return markParts(markOf(stage), word);
}

function markParts({ glyph, word: text, color }: Mark, word: Token | "own"): [Part, Part] {
  return [{ text: glyph, color }, { text: ` ${text}`, color: word === "own" ? (color === "faint" ? "muted" : color) : word, whole: true }];
}

/** The word of a stage, for example "in review" or "CI failed". */
export function stageWord(stage: Stage): string {
  return markOf(stage).word;
}

/** Whether the reason of the stage adds to its word: the reason of a planned Issue that waits only for an agent, and of a merge in a Repo with no QA rungs, repeats the stage. */
export function addsToStage(stage: Stage): boolean {
  return !(stage.kind === "no-qa-rungs" || (stage.kind === "planned" && stage.waits === "agent"));
}

/** The glyph and the word of the status of an agent, with no reason, for example "◆ needs you". */
export function contactWord(contact: Contact): string {
  const { glyph, word } = contactMarks[contact.kind];
  return `${glyph} ${word}`;
}

/** The status of an agent as text, for example "◆ needs you · permission". */
export function contactText(contact: Contact): string {
  return `${contactWord(contact)}${contact.kind === "needs_user" ? ` · ${contact.reason}` : ""}`;
}

/** The glyph and the words of the status of an agent, each in its color. A status wider than `size` leaves out its reason. */
export function contactParts(contact: Contact, size = Number.POSITIVE_INFINITY): Part[] {
  const { glyph, color, label } = contactMarks[contact.kind];
  const text = Bun.stringWidth(contactText(contact)) <= size ? contactText(contact) : contactWord(contact);
  return [{ text: glyph, color }, { text: text.slice(glyph.length), color: label, whole: true }];
}

export function contactOf(item: Item, contacts: ReadonlyMap<number, Contact>): Contact | undefined {
  const id = agentIdOf(item);
  return id === null ? undefined : contacts.get(id);
}

/** The status of telemetry at the right of the header: a glyph and a short text. */
function telemetryParts(state: TelemetryState): Part[] {
  switch (state.kind) {
    case "waiting":
      return [{ text: "◌", color: "faint" }, { text: " telemetry starts", color: "muted" }];
    case "runs":
      return [{ text: "●", color: "good" }, { text: " telemetry live", color: "muted" }];
    case "restarting":
      return [{ text: "◌", color: "muted" }, { text: " telemetry restarts", color: "muted" }];
    case "other-build":
      return [{ text: "✕ telemetry of another build", color: "bad" }];
    case "failed":
      return [{ text: "✕ telemetry stopped", color: "bad" }];
  }
}

/**
 * The one line of telemetry when telemetry does not run, with the reason and the log, while the board restarts telemetry of another
 * build, or when telemetry of another build runs, with the command that restarts it. The path of the log starts with "~" in the home folder.
 */
function telemetryLines(state: TelemetryState, home: string, size: number): Line[] {
  if (state.kind === "restarting") return [textLine("Telemetry of another build stops. Then telemetry of this build starts.", size, "muted")];
  if (state.kind === "other-build") return [textLine("Telemetry of another build runs. To restart it, run: lander telemetry stop", size, "bad")];
  if (state.kind !== "failed") return [];
  const log = state.log.startsWith(`${home}/`) ? `~${state.log.slice(home.length)}` : state.log;
  return [textLine(`Telemetry does not run: ${state.reason}. Log: ${log}`, size, "bad")];
}

/** The parts of the count of the Issues with each look of a stage, in the order of the climb, as many as fit in the width. */
function chips(work: Work, size: number): Part[] {
  const parts: Part[] = [{ text: `${work.issues.length} ${work.issues.length === 1 ? "Issue" : "Issues"}`, color: "muted" }];
  for (const mark of climbMarks) {
    const count = work.issues.filter((issue) => markOf(issue.stage) === mark).length;
    if (count === 0) continue;
    const [glyph, word] = markParts(mark, "muted");
    const chip: Part[] = [{ text: "  " }, glyph, { text: ` ${count}${word.text}`, color: "muted" }];
    if (widthOf(parts) + widthOf(chip) > size) break;
    parts.push(...chip);
  }
  return parts;
}

/**
 * The header: the name of the board with the status of telemetry and the time of the last read, then the count of the Issues in each
 * stage, then the line of telemetry when it has one, and a blank line.
 */
export function headerLines(work: Work, telemetry: TelemetryState, home: string, read: { at: number; now: number }, size: number): Line[] {
  const age = ago(read.at, read.now);
  const right = [...telemetryParts(telemetry), { text: age === "now" ? "  read now" : `  read ${age} ago`, color: "faint" as const }];
  return [
    spread([{ text: "◆ Lander", color: "accent", bold: true }], right, size),
    line([{ text: " " }, ...chips(work, size - 2)], size),
    ...telemetryLines(telemetry, home, size),
    line([], size),
  ];
}

/** The counts of the Issues and of the merged PRs of a Project review, for example "3 Issues · 4 PRs". */
export function projectReviewCounts(review: ProjectReview): string {
  const prs = pullRequestIdsOf(review).length;
  return `${review.issues.length} ${review.issues.length === 1 ? "Issue" : "Issues"} · ${prs} ${prs === 1 ? "PR" : "PRs"}`;
}

/** The stage of a line with its reason, as `lander status` gives it, for example "planned · no agent yet". */
function stageText(stage: Stage): string {
  return `${stageWord(stage)} · ${plain(stage.reason)}`;
}

/** An agent that runs, as a line of `lander status` names it: the ID of its Rex tab, and its contact, which is undefined while its harness gave no status. */
export type AgentNow = { tab: string; contact: Contact | undefined };

/**
 * The whole text of a line of the list, with no cut and no marker, for `lander status`, for example
 * "    #14 One agent for one Issue · working · the PR is open · agent ● working · tab <ID>", or for a Project review
 * "Project review · Billing · data · 3 Issues · 4 PRs". Only a line whose agent runs names an agent,
 * and only a line whose newest write is pending names it, as "write pending". A pending create of an Issue names its source, for example
 * `    new Refunds · in acme/data · write pending`.
 */
export function itemText(item: Item, agents: ReadonlyMap<number, AgentNow>): string {
  const id = agentIdOf(item);
  const now = id === null ? undefined : agents.get(id);
  const agent = now === undefined ? [] : [`agent ${now.contact === undefined ? "no status yet" : contactText(now.contact)}`, `tab ${now.tab}`];
  if (item.kind === "review" || item.kind === "hand") {
    const pr = `${plain(item.pr.github_repo)}#${item.pr.number} ${plain(item.pr.title)}`;
    return [item.kind === "review" ? `Review queue ${item.count}` : "Review by hand", pr, plain(item.pr.author), ...agent].join(" · ");
  }
  if (item.kind === "project-offer" || item.kind === "project-review") {
    return ["Project review", plain(item.review.project.title), plain(item.repo), projectReviewCounts(item.review), ...agent].join(" · ");
  }
  if (item.kind === "repo") return `${plain(item.repo)} · ${item.count} ${item.count === 1 ? "Issue" : "Issues"}`;
  if (item.kind === "create") {
    return [`    new ${plain(item.write.value.title)}`, `in ${plain(item.write.source)}`, pendingWords].join(" · ");
  }
  if (item.kind === "project") return `  ${plain(item.title)} · ${item.done}/${item.total} done`;
  const row = item.kind === "issue" ? item.issue : requestRow(item.request);
  return [`    ${plain(`${row.key} ${row.title}`.trim())}`, stageText(row.stage), ...(row.write_pending ? [pendingWords] : []), ...agent].join(" · ");
}
