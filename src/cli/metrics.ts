import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import { needsMarks } from "../board/lines.ts";
import type { Config } from "../core/config/load.ts";
import { harnessNames } from "../core/config/user-file.ts";
import { lacksMigration, NewerDatabase, openDatabase, openReadOnlyDatabase } from "../core/database.ts";
import type { NeedsYouReason } from "../core/metrics/history.ts";
import type { Group, Measures, Notes, Spread, Time, TimeKind } from "../core/metrics/measure.ts";
import { readMetrics } from "../core/metrics/read.ts";
import { usageOf } from "./usage.ts";

/** The days of the default range, through today. */
const defaultDays = 7;

/** The text of a duration in its two largest units, for example `45s`, `12m`, `1h 10m`, or `3d 2h`. */
function durationText(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  if (minutes === 0) return `${seconds}s`;
  if (hours === 0) return `${minutes}m`;
  if (days === 0) return minutes % 60 === 0 ? `${hours}h` : `${hours}h ${minutes % 60}m`;
  return hours % 24 === 0 ? `${days}d` : `${days}d ${hours % 24}h`;
}

const dayText = (date: Date) => [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((part, index) => String(part).padStart(index === 0 ? 4 : 2, "0")).join("-");

/**
 * The local day of a date of the form YYYY-MM-DD, at 00:00 on the clock of the Mac. A text that is no such date, for example 2026-02-30,
 * which `Date` moves to another day, throws the reason.
 */
function localDay(flag: string, text: string): Date {
  const [year = 0, month = 0, day = 0] = text.split("-").map(Number);
  const date = new Date(year, month - 1, day);
  if (dayText(date) !== text) throw new Error(`${flag} ${text} is not a date of the form YYYY-MM-DD, for example 2026-12-01.`);
  return date;
}
const nextDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1);

const spreadCells = (spread: Spread) => (spread === undefined ? ["-", "-", "-"] : [spread.p50, spread.p90, spread.max].map(durationText));

const reasons: readonly NeedsYouReason[] = ["question", "permission", "auth", "stuck", "lost"];

const timeColumns: readonly { title: string; kind: TimeKind }[] = [
  { title: "in turn", kind: "turn" },
  { title: "waiting", kind: "waiting" },
  ...reasons.map((kind) => ({ title: needsMarks[kind].words, kind })),
  { title: "not observed", kind: "unobserved" },
];

const timeCells = (time: Time) => timeColumns.map(({ kind }) => (time[kind] === 0 ? "-" : durationText(time[kind])));

/** Each section of the report: its title, the titles of its columns, and its cells of a group. */
const sections: readonly { title: string; columns: readonly string[]; cells: (measures: Measures) => string[] }[] = [
  {
    title: "Agents: ended in the range, running at its end, and the duration of the agents that ended",
    columns: ["ended", "running", "p50", "p90", "max"],
    cells: ({ agents }) => [String(agents.ended), String(agents.running), ...spreadCells(agents.duration)],
  },
  {
    title: "Stepped in: each time that an agent began to need you, by reason, and the resumes of lost agents",
    columns: [...reasons.map((reason) => needsMarks[reason].words), "resumed by you", "resumed by telemetry", "corrections", "stopped turns"],
    cells: ({ stops, resumes }) => [...reasons.map((reason) => stops[reason]), resumes.user, resumes.telemetry].map(String).concat("not counted", "not counted"),
  },
  {
    title: "Time: in a harness turn, waiting for a fact, in needs you by reason, and not observed by telemetry",
    columns: timeColumns.map(({ title }) => title),
    cells: ({ time }) => timeCells(time),
  },
  {
    title: "QA: the failures, the failures that needed a fix PR, and the failures with no fix PR yet",
    columns: ["failed", "needed a fix PR", "no fix PR yet"],
    cells: ({ qa }) => [qa.failed, qa.fixed, qa.unfixed].map(String),
  },
  {
    title: "PRs: the merged change PRs and fix PRs, and the time from open to merge",
    columns: ["merged", "p50", "p90", "max"],
    cells: ({ pull_requests }) => [String(pull_requests.merged), ...spreadCells(pull_requests.open_to_merge)],
  },
  {
    title: "Outcome: the Issues and requests done, given up, and running at the end of the range",
    columns: ["done", "given up", "running"],
    cells: ({ outcome }) => [outcome.done, outcome.given_up, outcome.running].map(String),
  },
];

/** The lines of a table, with each column as wide as its widest cell. */
function table(rows: readonly (readonly string[])[]): string[] {
  const widths = rows[0]?.map((_, column) => Math.max(...rows.map((row) => row[column]?.length ?? 0))) ?? [];
  return rows.map((row) => row.map((cell, column) => cell.padEnd(widths[column] ?? 0)).join("  ").trimEnd());
}

const groupCells = ({ harness, repo }: Group) => [harness, repo ?? "total"];

/**
 * The time of each group by stage, one row for each stage with time, with `no stage` for the time of no stage. The total group of a harness
 * with no time has one row with `-` for its stage, so each harness has its total row.
 */
function stageRows(groups: readonly Group[]): string[][] {
  return groups.flatMap((group) => {
    const stages = [...group.measures.stages]
      .toSorted(([a], [b]) => (a === null ? 1 : b === null ? -1 : a.localeCompare(b)))
      .map(([stage, time]) => [...groupCells(group), stage ?? "no stage", ...timeCells(time)]);
    return stages.length === 0 && group.repo === null ? [[...groupCells(group), "-", ...timeColumns.map(() => "-")]] : stages;
  });
}

function noteLines(notes: Notes): string[] {
  return [
    `Agents in the range with no state rows, from before this version, whose time and stops are not counted: ${notes.no_states}`,
    `Agents in the range whose end, not at done, removed their PRs and QA runs, which QA and PRs do not count: ${notes.removed}`,
    `Merged PRs with no merge time, which PRs does not count: ${notes.no_merge_time}`,
    `Agents that ended in the range with no start time, whose duration is not counted: ${notes.no_start}`,
    `Review agents of PRs in the range that do not run, whose end Agents does not count and whose time after their last state Time does not count, because Lander keeps no end of a review: ${notes.reviews}`,
  ];
}

/** The options of `lander metrics`, or the reason that they are wrong. */
function optionsOf(args: string[], config: Pick<Config, "repos">, now: number) {
  const { values } = parseArgs({ args, options: { from: { type: "string" }, to: { type: "string" }, repo: { type: "string" }, harness: { type: "string" } }, strict: true });
  const today = new Date(now);
  const last = values.to === undefined ? new Date(today.getFullYear(), today.getMonth(), today.getDate()) : localDay("--to", values.to);
  const first = values.from === undefined ? new Date(last.getFullYear(), last.getMonth(), last.getDate() - (defaultDays - 1)) : localDay("--from", values.from);
  if (last < first) throw new Error(`--to ${dayText(last)} is before --from ${dayText(first)}.`);
  const { repo, harness: name } = values;
  if (repo !== undefined && !config.repos.some((each) => each.name === repo)) throw new Error(`No Repo of the config has the name ${repo}. The Repos are ${config.repos.map((each) => each.name).join(", ")}.`);
  const harness = harnessNames.find((each) => each === name);
  if (name !== undefined && harness === undefined) throw new Error(`No harness has the name ${name}. The harnesses are ${harnessNames.join(", ")}.`);
  return { first, last, query: { range: { from: first.getTime(), to: nextDay(last).getTime() }, repo, harness } };
}

/** The error of a database that lacks a migration of this build, which `lander metrics` does not run, because it changes no file. */
class OlderDatabase extends Error {}

/**
 * The database file for `lander metrics`, read-only and with no migration, so the command changes no file: an empty database in memory
 * when the file does not exist yet. A file that lacks a migration of this build throws `OlderDatabase`, and a file of a newer build throws
 * `NewerDatabase`.
 */
export function metricsDatabase(file: string): Database {
  const db = openReadOnlyDatabase(file);
  if (db !== undefined) return db;
  if (!existsSync(file)) return openDatabase(":memory:");
  if (lacksMigration(file)) throw new OlderDatabase("The database of Lander lacks a migration of this build, and lander metrics changes no file. Run lander status, which migrates it, and then lander metrics again.");
  // Another process migrated the file after the first read.
  return metricsDatabase(file);
}

/**
 * `lander metrics [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--repo <repo>] [--harness <harness>]`: how the agents went in the range of local
 * days, by default the 7 days through today, with one section for each measure and, in each section, one row for each harness and Repo
 * and one total row for each harness. It checks the options before `open` opens the database, reads SQLite only, and writes nothing. It
 * gives the exit code: 1 with the reason and the usage for a wrong option, and 1 with the reason for a database of another build.
 */
export function metricsCommand(open: () => Database, config: Pick<Config, "repos" | "review_queue">, args: string[], now: number): number {
  let options: ReturnType<typeof optionsOf>;
  try {
    options = optionsOf(args, config, now);
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    console.error(`${error.message}\n${usageOf("metrics")}`);
    return 1;
  }
  let db: Database;
  try {
    db = open();
  } catch (error) {
    if (!(error instanceof OlderDatabase || error instanceof NewerDatabase)) throw error;
    console.error(error.message);
    return 1;
  }
  const { first, last, query } = options;
  const { groups, notes } = readMetrics(db, config, query, now);
  const scope = [query.repo === undefined ? [] : [`in the Repo ${query.repo}`], query.harness === undefined ? [] : [`of the harness ${query.harness}`]].flat();
  const lines = [
    `Metrics of the agents ${[...scope, `from ${dayText(first)} through ${dayText(last)}`].join(" ")}, by harness and Repo.`,
    ...sections.flatMap(({ title, columns, cells }) => ["", title, ...table([["harness", "Repo", ...columns], ...groups.map((group) => [...groupCells(group), ...cells(group.measures)])])]),
    "",
    "Time by stage: the same time, by the stage of the line that decided the state",
    ...table([["harness", "Repo", "stage", ...timeColumns.map(({ title }) => title)], ...stageRows(groups)]),
    "",
    "Not counted:",
    ...noteLines(notes).map((line) => `- ${line}`),
  ];
  console.log(lines.join("\n"));
  return 0;
}
