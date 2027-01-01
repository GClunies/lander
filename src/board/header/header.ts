import { placeOf } from "../../core/sync/change.ts";
import type { Work } from "../../core/work.ts";
import type { TelemetryState } from "../../telemetry/process/background.ts";
import { type Release, releaseText } from "../../telemetry/process/release.ts";
import { type FailingRead, noRexNotice } from "../../telemetry/process/socket.ts";
import { ago, broken, counted, type Line, line, type Part, textLine, widthOf, wrap } from "../lines.ts";
import { phaseMarks } from "../theme/phase.ts";

/** A line with the left parts at the left and the right parts at the right, each one cell in from its edge. Right parts that do not fit leave the line. */
function spread(left: Part[], right: Part[], size: number): Line {
  const room = size - 2 - widthOf(left);
  const shown = widthOf(right) <= room ? right : [];
  return line([{ text: " " }, ...left, { text: " ".repeat(Math.max(0, room - widthOf(shown))) }, ...shown], size);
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

/** The parts of the count of the Issues in each phase, closed ones too, as many as fit in the width. They are the key of the Phase column. */
function chips(work: Work, size: number): Part[] {
  const issues = [...work.issues, ...work.closed];
  const parts: Part[] = [{ text: counted(issues.length, "Issue"), color: "muted" }];
  for (const [phase, { glyph, word, color }] of Object.entries(phaseMarks)) {
    const count = issues.filter((issue) => issue.phase === phase).length;
    if (count === 0) continue;
    const chip: Part[] = [{ text: "  " }, { text: glyph, color }, { text: ` ${count} ${word}`, color: "muted" }];
    if (widthOf(parts) + widthOf(chip) > size) break;
    parts.push(...chip);
  }
  return parts;
}

/**
 * The header: the name of the board with the status of telemetry and the time of the last read, then the count of the Issues in each
 * phase, then the lines of telemetry when it has some, with the install of a release that `upgrade` gives, and a blank line.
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
