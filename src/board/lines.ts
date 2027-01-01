import { isFinal, type Stage } from "../core/stage.ts";
import { placeOf } from "../core/sync/change.ts";
import type { Write } from "../core/sync/write.ts";
import type { IssueWork, Work } from "../core/work.ts";
import type { AgentRow } from "../core/agent.ts";
import type { Config } from "../core/config/load.ts";
import { type AgentState, agentState, canResume, type Contact, type ResumeState, type Subject } from "../telemetry/agent.ts";
import type { TelemetryState } from "../telemetry/process/background.ts";
import { type Release, releaseText } from "../telemetry/process/release.ts";
import { type FailingRead, noRexNotice } from "../telemetry/process/socket.ts";
import type { Token } from "./theme/theme.ts";
import { type Item, agentIdOf, ownerName, requestRow } from "./tree.ts";

/**
 * A part of a line. A part with no color has the color `text`. A line that wraps never breaks at a space of a `whole` part, so a mark
 * or a key hint that starts with its space stays on the line of the glyph or the key before it. `href` is the URL that a click on the part
 * opens. `band` marks the selected field where it takes only a part of its line.
 */
export type Part = { text: string; color?: Token; bold?: boolean; whole?: boolean; href?: string; band?: boolean };
/** One line of the screen, as wide as the screen. `band` marks the selected line and the lines of the preview. */
export type Line = { parts: Part[]; band: boolean };

/** The look of a stage or of the status of an agent: a glyph and a word, so that no state shows by its color alone. */
type Mark = { glyph: string; word: string; color: Token };

const waitingCi: Mark = { glyph: "◑", word: "CI", color: "text" };
/** CI with a failed run has its own word, so that it does not show by its color alone. */
const failedCi: Mark = { glyph: "◑", word: "CI failed", color: "bad" };

/** The mark of each kind of stage, in the order of the climb, as the header counts them. */
const stageMarks: Record<Stage["kind"], Mark> = {
  blocked: { glyph: "○", word: "blocked", color: "faint" },
  ready: { glyph: "○", word: "ready", color: "faint" },
  started: { glyph: "◐", word: "started", color: "text" },
  conflict: { glyph: "✕", word: "conflict", color: "bad" },
  behind: { glyph: "◑", word: "behind", color: "text" },
  ci: waitingCi,
  "in-review": { glyph: "◑", word: "in review", color: "text" },
  mergeable: { glyph: "●", word: "mergeable", color: "accent" },
  merged: { glyph: "◆", word: "merged", color: "muted" },
  qa: { glyph: "◆", word: "QA", color: "text" },
  "qa-check": { glyph: "◆", word: "QA check", color: "text" },
  "qa-failed": { glyph: "✕", word: "QA failed", color: "bad" },
  "qa-passed": { glyph: "◆", word: "QA passed", color: "good" },
  "merge-ci": waitingCi,
  landed: { glyph: "✓", word: "landed", color: "good" },
  "no-qa-rungs": { glyph: "✓", word: "no QA rungs", color: "muted" },
};

type NeedsReason = Extract<AgentState, { kind: "needs_you" }>["reason"];

/** The glyph of each reason that an agent needs the user, so that the reason costs no width, and the reason in words. */
export const needsMarks: Record<NeedsReason, { glyph: string; words: string }> = {
  question: { glyph: "?", words: "question" },
  permission: { glyph: "!", words: "permission" },
  auth: { glyph: "!", words: "auth" },
  stuck: { glyph: "■", words: "stuck" },
  lost: { glyph: "✕", words: "lost contact" },
};

/** The look of the state of an agent: `● working` in the color good, or the glyph of its reason with `needs you` in the color warn. */
function agentMark(state: AgentState): Mark & { label: Token } {
  if (state.kind === "working") return { glyph: "●", word: "working", color: "good", label: "muted" };
  return { glyph: needsMarks[state.reason].glyph, word: "needs you", color: "warn", label: "warn" };
}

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

/** The look of the stage: the mark of its kind, and for CI before or after the merge whether a run failed. */
function markOf(stage: Stage): Mark {
  return "failed" in stage && stage.failed ? failedCi : stageMarks[stage.kind];
}

/** The marks in the order of the climb, as the header counts them. CI before and after the merge has one count, and failed CI counts right after it. */
const climbMarks = [...new Set(Object.values(stageMarks).flatMap((mark) => (mark === waitingCi ? [waitingCi, failedCi] : [mark])))];

/** The text on one line: each run of control characters, a newline too, becomes one space. */
export function plain(text: string): string {
  return text.replace(/\p{Cc}+/gu, " ");
}

/** The word with a capital first letter. */
export function capital(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

/** The count with its word, which takes an "s" for each count but one, for example "1 Repo" or "6 Repos". */
export function counted(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

/** The count of the Repos of an owner and a count of their Issues, for example "6 Repos · 345 Issues". */
export function ownerCounts(repos: number, issues: number): string {
  return `${counted(repos, "Repo")} · ${counted(issues, "Issue")}`;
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
 * The lines of the parts, broken at spaces to the width, each part with its color. A line breaks at no space of a `whole` part that fits in
 * a line. A line starts with no space, and a word wider than the line breaks at the edge.
 */
export function wrapParts(parts: Part[], size: number): Part[][] {
  // Each word is the pieces between two spaces where a line can break, with the spaces before it. Right after a piece, `gap` is
  // undefined, and the next piece joins that word.
  const words: { gap: string; pieces: Part[] }[] = [];
  let gap: string | undefined = "";
  for (const part of parts) {
    const whole = part.whole === true && Bun.stringWidth(part.text) <= size;
    for (const text of whole ? [part.text] : (part.text.match(/ +|[^ ]+/g) ?? [])) {
      const space = !whole && text.startsWith(" ");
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
    if (last !== undefined && last.color === part.color && last.bold === part.bold && last.href === part.href) current[current.length - 1] = { ...last, text: last.text + part.text };
    else current.push(part);
    width += Bun.stringWidth(part.text);
  };
  const newLine = () => {
    current = [];
    lines.push(current);
    width = 0;
  };
  for (const { gap: before, pieces } of words) {
    if (width > 0 && width + before.length + widthOf(pieces) > size) newLine();
    else if (width > 0 && before !== "") add({ text: before });
    for (const piece of pieces) {
      for (const text of width + Bun.stringWidth(piece.text) <= size ? [piece.text] : piece.text) {
        if (width > 0 && width + Bun.stringWidth(text) > size) newLine();
        add({ ...piece, text });
      }
    }
  }
  return lines;
}

/** The lines of the text, broken at spaces, and inside a word that is wider than the line. */
export function broken(text: string, size: number): string[] {
  return text.split(/\r?\n/).flatMap((paragraph) => wrapParts([{ text: plain(paragraph) }], size).map((parts) => parts.map((part) => part.text).join("")));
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

/** The glyph and the word of a stage, for example "◑ CI failed" in the color `bad`. A ready or blocked stage has a muted word. */
export function stageParts(stage: Stage, word: Token | "own" = "own"): [Part, Part] {
  return markParts(markOf(stage), word);
}

function markParts({ glyph, word: text, color }: Mark, word: Token | "own"): [Part, Part] {
  return [{ text: glyph, color }, { text: ` ${text}`, color: word === "own" ? (color === "faint" ? "muted" : color) : word, whole: true }];
}

/** How much of its open blockers a blocked row names: its first one with the count of the others, its first one, or none. */
export type Blockers = "count" | "first" | "none";

/**
 * The stage as the row of an Issue shows it: its glyph and its word, and for a blocked Issue its open blockers as `blockers` says, for
 * example "○ blocked #169 +2", "○ blocked #169", or "○ blocked".
 */
export function stageCell(stage: Stage, blockers: Blockers = "count"): [Part, Part] {
  const [glyph, word] = stageParts(stage);
  if (stage.kind !== "blocked" || blockers === "none") return [glyph, word];
  const [first, ...more] = stage.blockers;
  return [glyph, { ...word, text: `${word.text} ${first}${blockers === "first" || more.length === 0 ? "" : ` +${more.length}`}` }];
}

/** The word of a stage, for example "in review" or "CI failed". */
function stageWord(stage: Stage): string {
  return markOf(stage).word;
}

/** The glyph and the word of the state of an agent, with no reason, for example "■ needs you". */
export function agentWord(state: AgentState): string {
  const { glyph, word } = agentMark(state);
  return `${glyph} ${word}`;
}

/** The state of an agent with its reason in words, for example "■ needs you · stuck" or "● working". */
function agentText(state: AgentState): string {
  return `${agentWord(state)}${state.kind === "needs_you" ? ` · ${needsMarks[state.reason].words}` : ""}`;
}

/** The glyph and the word of the state of an agent, each in its color, with the reason in words when `reason` is true. */
export function agentParts(state: AgentState, reason = false): Part[] {
  const { glyph, color, label } = agentMark(state);
  const text = reason ? agentText(state) : agentWord(state);
  return [{ text: glyph, color }, { text: text.slice(glyph.length), color: label, whole: true }];
}

/**
 * What the state of the agent of a line comes from, apart from the line: the contact of each agent, the agents that run, the agents with
 * a fact to get, the agents whose Issues and request are each done, and what decides a resume.
 */
export type AgentInputs = {
  contacts: ReadonlyMap<number, Contact>;
  agents: readonly AgentRow[];
  undelivered: ReadonlySet<number>;
  done: ReadonlySet<number>;
  resume: ResumeState;
};

/**
 * The inputs of the states of the agents, from the work, the contact of each agent, the config, and the state of telemetry, which is
 * undefined when no telemetry answers. Only telemetry of this build that runs resumes a lost agent.
 */
export function agentInputsOf(work: Work, contacts: ReadonlyMap<number, Contact>, config: Pick<Config, "agent">, telemetry: TelemetryState | undefined): AgentInputs {
  const runs = telemetry?.kind === "runs" ? telemetry : undefined;
  const resume = { autoResume: config.agent.auto_resume, rexFound: runs?.rexFound ?? false, resumed: runs?.resumed ?? [] };
  const lines = [...work.issues, ...work.requests];
  const done = new Set(work.agents.flatMap(({ id }) => {
    const own = lines.filter(({ agent_id }) => agent_id === id);
    return own.length > 0 && own.every(({ stage }) => isFinal(stage)) ? [id] : [];
  }));
  return { contacts, agents: work.agents, undelivered: work.undelivered, done, resume };
}

/**
 * The state of the agent `agentId` on a line, when it runs and its harness gave a status. The line waits on `work`, the stage of its
 * Issue or request with the merge action of its PR, or with no `work`, on nothing outside, as a review does, and so does each line of an
 * agent whose Issues and request are each done.
 */
export function agentStateOf(agentId: number | null, work: Pick<IssueWork, "stage" | "older_open" | "merge"> | undefined, inputs: AgentInputs): AgentState | undefined {
  const row = inputs.agents.find(({ id }) => id === agentId);
  const contact = row === undefined ? undefined : inputs.contacts.get(row.id);
  if (row === undefined || contact === undefined) return undefined;
  const facts = { contact, firstPrompt: row.session !== null, undelivered: inputs.undelivered.has(row.id), resumable: canResume(row, inputs.resume) };
  const subject: Subject =
    work === undefined ? { kind: "review" } : inputs.done.has(row.id) ? { kind: "done" } : { kind: "work", stage: work.stage, olderOpen: work.older_open, merge: work.merge };
  return agentState(facts, subject);
}

/**
 * The state of the agent of each line whose agent runs and whose harness gave a status, by the ID of the line. Each Issue line of a
 * Project agent has its own state, from the stage of that Issue.
 */
export function agentStatesOf(items: readonly Item[], inputs: AgentInputs): ReadonlyMap<string, AgentState> {
  return new Map(
    items.flatMap((item): [string, AgentState][] => {
      const work = item.kind === "issue" ? item.issue : item.kind === "request" ? item.request : undefined;
      const state = agentStateOf(agentIdOf(item), work, inputs);
      return state === undefined ? [] : [[item.id, state]];
    }),
  );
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

/** A notice of telemetry in the color `bad`, broken into as many lines as the width needs, so it shows whole. */
function noticeLines(text: string, width: number): Line[] {
  return broken(text, width - 2).map((part) => textLine(part, width, "bad"));
}

/**
 * The lines of the reads that keep failing: the notice of each read, with its source, what it reads, since when, and its problem, broken
 * into as many lines as the width needs, so the problem shows whole. The notices take at most `room` lines, and at least one line. When
 * not each whole notice fits, the first notices that fit beside a last line show, and that line counts the notices left out.
 */
function failingLines(failing: readonly FailingRead[], now: number, width: number, room: number): Line[] {
  // The clock of the header ticks every 15 seconds, so a read that started to fail a poll ago can show an age of "now".
  const notices = failing.map(({ tracker, source, read, problem, since }) => {
    const age = ago(since, now);
    return noticeLines(`Telemetry cannot read the ${read} of ${placeOf(tracker, source)} since ${age === "now" ? "just now" : `${age} ago`}: ${problem}`, width);
  });
  if (notices.flat().length <= room) return notices.flat();
  // When each whole notice fits beside a summary line, each fits without one, so the summary line always counts at least one notice.
  const summary = (shown: number) => {
    const left = notices.length - shown;
    const reads = left === 1 ? "read keeps" : "reads keep";
    return noticeLines(`${shown === 0 ? left : `and ${left} more`} ${reads} failing. Run lander doctor to see each one.`, width);
  };
  let shown = 0;
  while (notices.slice(0, shown + 1).flat().length + summary(shown + 1).length <= room) shown += 1;
  return [...notices.slice(0, shown).flat(), ...summary(shown)];
}

/** The install of a release that `u` started: it downloads the version, or it failed with the one line of `failure`. */
export type Upgrade = { readonly kind: "downloading"; readonly version: string } | { readonly kind: "failed"; readonly version: string; readonly failure: string };

/**
 * The line of the newer release: while an install runs, that it downloads the version, after the install of the release failed, the one
 * line of its failure, cut to the width, and else the offer of `u`, wrapped to the width. A failure of an older release gives the offer
 * of the newer one.
 */
function releaseLines(release: Release | null, upgrade: Upgrade | undefined, width: number): Line[] {
  if (upgrade?.kind === "downloading") return [textLine(`Downloading Lander ${upgrade.version}…`, width, "muted")];
  if (release === null) return [];
  if (upgrade?.version === release.version) return [textLine(upgrade.failure, width, "bad")];
  return wrap(`${releaseText(release)} Press u to upgrade.`, width - 2).map((text) => textLine(text, width, "accent"));
}

/**
 * The lines of telemetry while it runs: first the notice that it found no rex, then the line of the newer release and its install, then
 * the lines of the reads that keep failing. The lines take at most a third of the rows: the notice of rex and the release show whole, and
 * the reads that keep failing take the rest, with at least one line.
 */
function runningLines(state: Extract<TelemetryState, { kind: "runs" }>, upgrade: Upgrade | undefined, now: number, { width, height }: { width: number; height: number }): Line[] {
  const notices = [...(state.rexFound ? [] : noticeLines(noRexNotice, width)), ...releaseLines(state.release, upgrade, width)];
  const room = Math.max(1, Math.floor(height / 3) - notices.length);
  return [...notices, ...failingLines(state.failing, now, width, room)];
}

/**
 * The lines of telemetry: the lines of `runningLines` while telemetry runs, or one when telemetry does not run, with the reason and the
 * log, while the board restarts telemetry of another build, or when telemetry of another build runs, with the command that restarts it.
 * The path of the log starts with "~" in the home folder.
 */
function telemetryLines(state: TelemetryState, upgrade: Upgrade | undefined, home: string, now: number, size: { width: number; height: number }): Line[] {
  if (state.kind === "runs") return runningLines(state, upgrade, now, size);
  const { width } = size;
  if (state.kind === "restarting") return [textLine("Telemetry of another build stops. Then telemetry of this build starts.", width, "muted")];
  if (state.kind === "other-build") return [textLine("Telemetry of another build runs. To restart it, run: lander telemetry stop", width, "bad")];
  if (state.kind !== "failed") return [];
  const log = state.log.startsWith(`${home}/`) ? `~${state.log.slice(home.length)}` : state.log;
  return [textLine(`Telemetry does not run: ${state.reason}. Log: ${log}`, width, "bad")];
}

/** The parts of the count of the Issues with each look of a stage, in the order of the climb, as many as fit in the width. */
function chips(work: Work, size: number): Part[] {
  const parts: Part[] = [{ text: counted(work.issues.length, "Issue"), color: "muted" }];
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
 * stage, then the lines of telemetry when it has some, with the install of a release that `upgrade` gives, and a blank line.
 */
export function headerLines(
  work: Work,
  telemetry: TelemetryState,
  home: string,
  read: { at: number; now: number },
  size: { width: number; height: number },
  upgrade?: Upgrade,
): Line[] {
  const age = ago(read.at, read.now);
  const right = [...telemetryParts(telemetry), { text: age === "now" ? "  read now" : `  read ${age} ago`, color: "faint" as const }];
  return [
    spread([{ text: "◆ Lander", color: "accent", bold: true }], right, size.width),
    line([{ text: " " }, ...chips(work, size.width - 2)], size.width),
    ...telemetryLines(telemetry, upgrade, home, read.now, size),
    line([], size.width),
  ];
}

/** The stage of a line with its reason, as `lander status` gives it, for example "ready · no agent yet". */
export function stageText(stage: Stage): string {
  return `${stageWord(stage)} · ${plain(stage.reason)}`;
}

/** The agent of a line, as `lander status` names it: the ID of its Rex tab, and its state, which is undefined while its harness gave no status. */
export type AgentNow = { tab: string; state: AgentState | undefined };

/**
 * The whole text of a line of the list, with no cut and no marker, for `lander status`, for example
 * "    #14 Export · In Progress · started · the agent has opened no PR · agent ■ needs you · stuck · tab <ID>", or for an owner
 * "crexi · 6 Repos · 345 Issues". Only an Issue with a status names its status, after its title. Only a line whose agent runs
 * names an agent, and only a line whose newest write is pending names it, as "write pending". A pending create of an Issue names its source, for example
 * `    new Refunds · in acme/data · write pending`.
 */
export function itemText(item: Item, now: AgentNow | undefined): string {
  const agent = now === undefined ? [] : [`agent ${now.state === undefined ? "no status yet" : agentText(now.state)}`, `tab ${now.tab}`];
  if (item.kind === "review" || item.kind === "hand") {
    const pr = `${plain(item.pr.github_repo)}#${item.pr.number} ${plain(item.pr.title)}`;
    return [item.kind === "review" ? `Review queue ${item.count}` : "Review by hand", pr, plain(item.pr.author), ...agent].join(" · ");
  }
  if (item.kind === "owner") return `${plain(ownerName(item.owner))} · ${ownerCounts(item.repos, item.count)}`;
  if (item.kind === "repo") return `${plain(item.repo)} · ${counted(item.count, "Issue")}`;
  if (item.kind === "create") {
    return [`    new ${plain(item.write.value.title)}`, `in ${plain(item.write.source)}`, pendingWords].join(" · ");
  }
  if (item.kind === "project") return `  ${plain(item.title)} · ${item.done}/${item.total} done`;
  const row = item.kind === "issue" ? item.issue : requestRow(item.request);
  return [`    ${plain(`${row.key} ${row.title}`.trim())}`, ...(row.status === null ? [] : [plain(row.status)]), stageText(row.stage), ...(row.write_pending ? [pendingWords] : []), ...agent].join(" · ");
}
