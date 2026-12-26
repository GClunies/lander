import type { Database } from "bun:sqlite";
import { plain, stageText } from "../board/lines.ts";
import type { ConfigRepos } from "../core/config/load.ts";
import { type DoneRecord, readDone, type TimeRange } from "../core/done.ts";
import { checkPhrase, ciPhrases } from "../core/rows.ts";
import { usageOf } from "./usage.ts";

/** The start of the UTC day of a date `YYYY-MM-DD` in milliseconds, or undefined for a text that is no real date, for example `2026-02-30`. */
function dayStart(text: string | undefined): number | undefined {
  if (text === undefined || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return undefined;
  const start = Date.parse(`${text}T00:00:00Z`);
  // Date.parse rolls a day that the month does not have over into the next month.
  return Number.isNaN(start) || new Date(start).toISOString().slice(0, 10) !== text ? undefined : start;
}

type Landed = { from: string; to: string; range: TimeRange; json: boolean };

/** The arguments of `lander landed`: `--from` and `--to` one time each, and `--json` at most one time, in any order. Undefined for each other list. */
function parseArgs(args: readonly string[]): Landed | undefined {
  const dates = new Map<string, string | undefined>();
  let json = false;
  for (let at = 0; at < args.length; at++) {
    const flag = args[at];
    if (flag === "--json" && !json) json = true;
    else if ((flag === "--from" || flag === "--to") && !dates.has(flag)) dates.set(flag, args[++at]);
    else return undefined;
  }
  const [from, to] = [dates.get("--from"), dates.get("--to")];
  const [start, end] = [dayStart(from), dayStart(to)];
  if (from === undefined || to === undefined || start === undefined || end === undefined || start > end) return undefined;
  return { from, to, range: { from: start, to: end }, json };
}

/** A time in UTC to the minute, for example `2026-12-24 18:03 UTC`. */
function utc(at: number): string {
  const iso = new Date(at).toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

/**
 * The lines of one record: the time, the Repo, the Issue or request, and the stage, then the PR, the merge commit, which time it shows,
 * the CI of the merge commit, and each rung with its QA report and the commands of its evidence.
 */
function textOf({ repo, issue, request, stage, time, pull_request: pr, merge_sha, ci, rungs }: DoneRecord): string {
  const runs = [...ci.checks.map(({ name, state }) => `check \`${name}\` ${ciPhrases[state]}`), ...ci.workflows.map(({ workflow, state }) => `workflow \`${workflow}\` ${ciPhrases[state]}`)];
  return [
    `${utc(time.at)}  ${plain(repo)}  ${plain(issue === null ? request : `${issue.key} ${issue.title}`)}  ${stageText(stage)}`,
    `  PR ${pr.github_repo}#${pr.number}  ${pr.url}`,
    `  merge commit ${merge_sha}`,
    `  time: ${time.kind === "qa-report" ? `the QA report on ${time.rung}` : "telemetry saw the merge"}`,
    `  CI of the merge commit: ${runs.length === 0 ? "none observed" : runs.join(", ")}`,
    ...(rungs.length === 0
      ? ["  QA: none, because the Repo has no QA rungs"]
      : rungs.flatMap(({ name, live, qa }) => [
          `  ${name}: ${live ? "live" : "not seen live"}, QA ${qa.result} at ${utc(qa.reported_at)}`,
          ...qa.evidence.map(({ command }) => `    $ ${plain(command)}`),
          ...(qa.check === null ? [] : [`    QA check \`${plain(qa.check.command)}\` ${checkPhrase(qa.check, name)} at ${utc(qa.check.ran_at)}`]),
        ])),
  ].join("\n");
}

/** The record as JSON: the stage by its kind, and each time in ISO 8601 UTC. */
function jsonOf({ stage, time, rungs, ...record }: DoneRecord) {
  const iso = (at: number) => new Date(at).toISOString();
  return {
    ...record,
    stage: stage.kind,
    time: { ...time, at: iso(time.at) },
    rungs: rungs.map(({ qa: { check, ...qa }, ...rung }) => ({ ...rung, qa: { ...qa, reported_at: iso(qa.reported_at), check: check && { ...check, ran_at: iso(check.ran_at) } } })),
  };
}

/**
 * `lander landed --from <YYYY-MM-DD> --to <YYYY-MM-DD> [--json]`: prints each done Issue and request of the Repos whose time is from the
 * start of `--from` up to the start of `--to`, in UTC, newest first, as text or as one JSON array. It reads only the database, so it starts
 * no telemetry and reads nothing from GitHub. A wrong argument, a date that is not real, or a `--from` after `--to` prints the usage and gives 1.
 */
export function landedCommand(db: Database, repos: ConfigRepos, args: readonly string[]): number {
  const landed = parseArgs(args);
  if (landed === undefined) {
    console.error(usageOf("landed"));
    return 1;
  }
  const records = readDone(db, repos, landed.range);
  if (landed.json) console.log(JSON.stringify(records.map(jsonOf)));
  else console.log(records.length === 0 ? `No Issue or request is done from ${landed.from} up to ${landed.to}.` : records.map(textOf).join("\n\n"));
  return 0;
}
