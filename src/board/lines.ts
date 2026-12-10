import type { Stage } from "../core/stage.ts";
import type { IssueDetail, IssueWork, Work } from "../core/work.ts";
import { byKey, type Item } from "./tree.ts";

/** The color of a part of a line. A part with no color has the color of the terminal. */
export type Color = "dim" | "good" | "bad";
export type Part = { text: string; color?: Color };
/** One line of the screen, as wide as the screen. `band` marks the selected line. */
export type Line = { parts: Part[]; band: boolean };

const stageWords: Record<Stage["kind"], string> = {
  planned: "planned",
  working: "working",
  ci: "CI",
  "in-review": "in review",
  merged: "merged",
  qa: "QA",
  "qa-failed": "QA failed",
  live: "live",
  landed: "landed",
  "no-qa-rungs": "no QA rungs",
};

const stageColors: Partial<Record<Stage["kind"], Color>> = { planned: "dim", "qa-failed": "bad", landed: "good" };

const ageWidth = 3;

/** The text on one line: each run of control characters, a newline too, becomes one space. */
function plain(text: string): string {
  return text.replace(/\p{Cc}+/gu, " ");
}

/** The text, cut with "…" or filled with spaces to the width. */
function fit(text: string, size: number): string {
  if (size <= 0) return "";
  if (Bun.stringWidth(text) <= size) return text + " ".repeat(size - Bun.stringWidth(text));
  let cut = "";
  for (const char of text) {
    if (Bun.stringWidth(cut + char) > size - 1) break;
    cut += char;
  }
  return `${cut}…${" ".repeat(Math.max(0, size - 1 - Bun.stringWidth(cut)))}`;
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

/** The age of a time, for example "now", "5m", "3h", or "2d". */
function ago(time: number | null, now: number): string {
  if (time === null) return "";
  const minutes = Math.floor((now - time) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)}h`;
  return `${Math.floor(minutes / (24 * 60))}d`;
}

function stageText(stage: Stage): string {
  return `${stageWords[stage.kind]} · ${plain(stage.reason)}`;
}

function colored(text: string, color: Color | undefined): Part {
  return color === undefined ? { text } : { text, color };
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

/** A line of the help or of the footer. */
export function textLine(text: string, size: number, color?: Color): Line {
  return line([colored(text, color)], size);
}

/** The header: the name of the board, and the count of the Issues in each stage. */
export function headerLine(work: Work, size: number): Line {
  const counts = Object.entries(stageWords).flatMap(([kind, word]) => {
    const count = work.issues.filter((issue) => issue.stage.kind === kind).length;
    return count === 0 ? [] : [`${count} ${word}`];
  });
  const issues = `${work.issues.length} ${work.issues.length === 1 ? "Issue" : "Issues"}`;
  return line([{ text: "Lander  " }, { text: [issues, ...counts].join(" · "), color: "dim" }], size);
}

type Columns = { key: number; stage: number };

/** The width of the ID column and of the stage column, from the Issues of the list. */
export function columnsOf(items: Item[], size: number): Columns {
  const issues = items.flatMap((item) => (item.kind === "issue" ? [item.issue] : []));
  return {
    key: Math.max(0, ...issues.map((issue) => Bun.stringWidth(plain(issue.key)))),
    stage: Math.min(Math.floor(size * 0.45), Math.max(0, ...issues.map((issue) => Bun.stringWidth(stageText(issue.stage))))),
  };
}

export function itemLine(item: Item, columns: Columns, now: number, size: number, selected: boolean): Line {
  const marker = selected ? "▸ " : "  ";
  const closed = item.kind !== "issue" && !item.open ? " …" : "";
  switch (item.kind) {
    case "repo":
      return line([{ text: `${marker}${plain(item.name)} ` }, { text: String(item.count), color: "dim" }, { text: closed }], size, selected);
    case "project":
      return line(
        [{ text: `${marker}  ${plain(item.title)} · ` }, { text: `${item.landed}/${item.total} landed`, color: "dim" }, { text: closed }],
        size,
        selected,
      );
    case "issue": {
      const { issue } = item;
      const title = size - Bun.stringWidth(marker) - 4 - columns.key - 2 - 2 - columns.stage - 2 - ageWidth;
      return line(
        [
          { text: `${marker}    ${fit(plain(issue.key), columns.key)}  ${fit(plain(issue.title), Math.max(1, title))}  ` },
          colored(fit(stageText(issue.stage), columns.stage), stageColors[issue.stage.kind]),
          { text: `  ${ago(issue.changed_at, now).padStart(ageWidth)}`, color: "dim" },
        ],
        size,
        selected,
      );
    }
  }
}

/** The detail pane of an Issue: its title, its stage with the reason, its PRs, its signals, and its body. */
export function issueLines(issue: IssueWork, work: Work, detail: IssueDetail, now: number, size: number): Line[] {
  const repo = work.repos.find((r) => r.id === issue.repo_id)?.name ?? "";
  const project = work.projects.find((p) => p.id === issue.project_id)?.title ?? "No Project";
  const none = [textLine("  none", size, "dim")];
  const pullRequests = detail.pullRequests.map((p) => line([{ text: `  PR ${p.number} ${p.state}  ` }, { text: p.url, color: "dim" }], size));
  const signals = detail.signals.map((s) => line([{ text: `  ${ago(s.observed_at, now).padStart(ageWidth)}  `, color: "dim" }, { text: plain(s.fact) }], size));
  return [
    textLine(`${plain(issue.key)}  ${plain(issue.title)}`, size),
    textLine(`${plain(repo)} · ${plain(project)} · ${plain(issue.url)}`, size, "dim"),
    textLine(stageText(issue.stage), size, stageColors[issue.stage.kind]),
    textLine("", size),
    textLine("PRs", size, "dim"),
    ...(pullRequests.length === 0 ? none : pullRequests),
    textLine("Signals", size, "dim"),
    ...(signals.length === 0 ? none : signals),
    textLine("Body", size, "dim"),
    ...wrap(issue.body, size - 2).map((text) => textLine(`  ${text}`, size)),
  ];
}

/** The detail pane of a Project: each of its Issues, with its stage and the Issues that block it. */
export function projectLines(projectId: number, work: Work, size: number): Line[] {
  const project = work.projects.find((p) => p.id === projectId);
  const issues = work.issues.filter((issue) => issue.project_id === projectId).toSorted(byKey);
  const keys = new Map(work.issues.map((issue) => [issue.id, plain(issue.key)]));
  const key = Math.max(0, ...issues.map((issue) => Bun.stringWidth(plain(issue.key))));
  const title = Math.min(Math.floor(size / 2), Math.max(0, ...issues.map((issue) => Bun.stringWidth(plain(issue.title)))));
  const landed = issues.filter((issue) => issue.stage.kind === "landed").length;
  return [
    line([{ text: `${plain(project?.title ?? "")} · ` }, { text: `${landed}/${issues.length} landed`, color: "dim" }], size),
    textLine(plain(project?.url ?? ""), size, "dim"),
    textLine("", size),
    textLine("Issues", size, "dim"),
    ...issues.flatMap((issue) => {
      const blockers = work.blockedBy.filter((link) => link.issue_id === issue.id).map((link) => keys.get(link.blocker_id) ?? "");
      return [
        line([{ text: `  ${fit(plain(issue.key), key)}  ${fit(plain(issue.title), title)}  ` }, colored(stageWords[issue.stage.kind], stageColors[issue.stage.kind])], size),
        ...(blockers.length === 0 ? [] : [textLine(`  ${" ".repeat(key)}  blocked by ${blockers.toSorted().join(", ")}`, size, "dim")]),
      ];
    }),
  ];
}
