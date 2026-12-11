import type { Stage } from "../core/stage.ts";
import type { IssueDetail, IssueWork, MissionText, RequestWork, Work } from "../core/work.ts";
import type { Contact } from "../telemetry/mission.ts";
import type { TelemetryState } from "../telemetry/process/background.ts";
import { byKey, type Item, missionIdOf } from "./tree.ts";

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
  mergeable: "mergeable",
  merged: "merged",
  qa: "QA",
  "qa-failed": "QA failed",
  "qa-passed": "QA passed",
  landed: "landed",
  "no-qa-rungs": "no QA rungs",
};

const stageColors: Partial<Record<Stage["kind"], Color>> = { planned: "dim", "qa-failed": "bad", landed: "good" };

const contactColors: Record<Contact["kind"], Color> = { working: "good", idle: "dim", needs_user: "bad", lost: "bad" };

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

/** The lines of the text, broken at spaces, and inside a word that is wider than the line. */
export function broken(text: string, size: number): string[] {
  return wrap(text, size).flatMap((part) => part.match(new RegExp(`.{1,${Math.max(1, size)}}`, "gu")) ?? [""]);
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

/**
 * The one line of telemetry when telemetry does not run, with the reason and the log, while the board restarts telemetry of another
 * build, or when telemetry of another build runs, with the command that restarts it. The path of the log starts with "~" in the home folder.
 */
function telemetryLines(state: TelemetryState, home: string, size: number): Line[] {
  if (state.kind === "restarting") return [textLine("Telemetry of another build stops. Then telemetry of this build starts.", size, "dim")];
  if (state.kind === "other-build") return [textLine("Telemetry of another build runs. To restart it, run: lander telemetry stop", size, "bad")];
  if (state.kind !== "failed") return [];
  const log = state.log.startsWith(`${home}/`) ? `~${state.log.slice(home.length)}` : state.log;
  return [textLine(`Telemetry does not run: ${state.reason}. Log: ${log}`, size, "bad")];
}

/** The header: the name of the board and the count of the Issues in each stage, and under it the line of telemetry when it has one. */
export function headerLines(work: Work, telemetry: TelemetryState, home: string, size: number): Line[] {
  const counts = Object.entries(stageWords).flatMap(([kind, word]) => {
    const count = work.issues.filter((issue) => issue.stage.kind === kind).length;
    return count === 0 ? [] : [`${count} ${word}`];
  });
  const issues = `${work.issues.length} ${work.issues.length === 1 ? "Issue" : "Issues"}`;
  return [line([{ text: "Lander  " }, { text: [issues, ...counts].join(" · "), color: "dim" }], size), ...telemetryLines(telemetry, home, size)];
}

type Columns = { key: number; stage: number; contact: number };

/** The work of a line of an Issue or of a payload with no Issue. A payload with no Issue has no ID, and its request is its title. */
type Row = { key: string; title: string; stage: Stage; changed_at: number | null };

function requestRow(request: RequestWork): Row {
  return { ...request, key: "", title: request.request };
}

function rowsOf(item: Item): Row[] {
  if (item.kind === "issue") return [item.issue];
  return item.kind === "request" ? [requestRow(item.request)] : [];
}

/** The contact of a mission, for example "◆ needs you · permission". */
function contactText(contact: Contact): string {
  switch (contact.kind) {
    case "working":
      return "● working";
    case "idle":
      return "○ idle";
    case "needs_user":
      return `◆ needs you · ${contact.reason}`;
    case "lost":
      return "✕ lost contact";
  }
}

function contactOf(item: Item, contacts: ReadonlyMap<number, Contact>): Contact | undefined {
  const id = missionIdOf(item);
  return id === null ? undefined : contacts.get(id);
}

/** The width of the ID column, the stage column, and the contact column, from the lines of the list. A list with no contact has no contact column. */
export function columnsOf(items: Item[], contacts: ReadonlyMap<number, Contact>, size: number): Columns {
  const rows = items.flatMap(rowsOf);
  const known = items.flatMap((item) => (rowsOf(item).length === 0 ? [] : (contactOf(item, contacts) ?? [])));
  return {
    key: Math.max(0, ...rows.map((row) => Bun.stringWidth(plain(row.key)))),
    stage: Math.min(Math.floor(size * 0.45), Math.max(0, ...rows.map((row) => Bun.stringWidth(stageText(row.stage))))),
    contact: Math.max(0, ...known.map((contact) => Bun.stringWidth(contactText(contact)))),
  };
}

function rowLine(row: Row, contact: Contact | undefined, columns: Columns, now: number, size: number, selected: boolean): Line {
  const marker = selected ? "▸ " : "  ";
  const contactWidth = columns.contact === 0 ? 0 : 2 + columns.contact;
  const title = size - Bun.stringWidth(marker) - 4 - columns.key - 2 - 2 - columns.stage - contactWidth - 2 - ageWidth;
  const contactParts = columns.contact === 0 ? [] : [{ text: "  " }, colored(fit(contact === undefined ? "" : contactText(contact), columns.contact), contact && contactColors[contact.kind])];
  return line(
    [
      { text: `${marker}    ${fit(plain(row.key), columns.key)}  ${fit(plain(row.title), Math.max(1, title))}  ` },
      colored(fit(stageText(row.stage), columns.stage), stageColors[row.stage.kind]),
      ...contactParts,
      { text: `  ${ago(row.changed_at, now).padStart(ageWidth)}`, color: "dim" },
    ],
    size,
    selected,
  );
}

/**
 * The line of the review queue, with the count of its PRs, or of a review by hand: then the PR with the author, and the contact of the
 * review mission of that PR.
 */
function reviewLine(item: Extract<Item, { kind: "review" | "hand" }>, contact: Contact | undefined, size: number, selected: boolean): Line {
  const head = `${selected ? "▸ " : "  "}${item.kind === "review" ? "Review queue " : "Review"}`;
  const count = item.kind === "review" ? String(item.count) : "";
  const pr = `  ${plain(item.pr.github_repo)}#${item.pr.number}  `;
  const author = `  ${plain(item.pr.author)}`;
  const status = contact === undefined ? "" : `  ${contactText(contact)}`;
  const title = size - [head, count, pr, author, status].reduce((sum, text) => sum + Bun.stringWidth(text), 0);
  return line(
    [{ text: head }, { text: count, color: "dim" }, { text: pr + fit(plain(item.pr.title), Math.max(1, title)) }, { text: author, color: "dim" }, colored(status, contact && contactColors[contact.kind])],
    size,
    selected,
  );
}

export function itemLine(item: Item, contacts: ReadonlyMap<number, Contact>, columns: Columns, now: number, size: number, selected: boolean): Line {
  const marker = selected ? "▸ " : "  ";
  switch (item.kind) {
    case "review":
    case "hand":
      return reviewLine(item, contactOf(item, contacts), size, selected);
    case "repo":
      return line([{ text: `${marker}${plain(item.repo)} ` }, { text: String(item.count), color: "dim" }, { text: item.open ? "" : " …" }], size, selected);
    case "project": {
      const contact = contactOf(item, contacts);
      const status = contact === undefined ? [] : [{ text: "  " }, colored(contactText(contact), contactColors[contact.kind])];
      const plan = item.plan === null ? [] : [{ text: " · planning" }, ...status];
      return line(
        [{ text: `${marker}  ${plain(item.title)} · ` }, { text: `${item.landed}/${item.total} landed`, color: "dim" }, ...plan, { text: item.open ? "" : " …" }],
        size,
        selected,
      );
    }
    case "issue":
      return rowLine(item.issue, contactOf(item, contacts), columns, now, size, selected);
    case "request":
      return rowLine(requestRow(item.request), contactOf(item, contacts), columns, now, size, selected);
  }
}

/** The whole text of a line of the list, with no cut and no marker, for the chat, for example "    #14 Mission for one payload · planned · no mission yet". */
export function itemText(item: Item, contacts: ReadonlyMap<number, Contact>): string {
  const contact = contactOf(item, contacts);
  const mission = contact === undefined ? [] : [`mission ${contactText(contact)}`];
  if (item.kind === "review" || item.kind === "hand") {
    const pr = `${plain(item.pr.github_repo)}#${item.pr.number} ${plain(item.pr.title)}`;
    return [item.kind === "review" ? `Review queue ${item.count}` : "Review by hand", pr, plain(item.pr.author), ...mission].join(" · ");
  }
  if (item.kind === "repo") return `${plain(item.repo)} · ${item.count} ${item.count === 1 ? "Issue" : "Issues"}`;
  if (item.kind === "project") return [`  ${plain(item.title)}`, `${item.landed}/${item.total} landed`, ...(item.plan === null ? [] : ["planning"]), ...mission].join(" · ");
  const row = item.kind === "issue" ? item.issue : requestRow(item.request);
  return [`    ${plain(`${row.key} ${row.title}`.trim())}`, stageText(row.stage), ...mission].join(" · ");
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

/** The last texts that a mission posted, newest first: where each text is, its age, and its body. */
export function textsLines(missionId: number, texts: MissionText[], now: number, size: number): Line[] {
  const shown = texts.flatMap((text) => [
    line([{ text: `  ${ago(text.posted_at, now).padStart(ageWidth)}  `, color: "dim" }, { text: plain(text.place) }], size),
    ...wrap(text.body, size - 6).map((body) => textLine(`       ${body}`, size)),
  ]);
  return [textLine(`Texts of mission ${missionId}, newest first`, size), textLine("", size), ...(shown.length === 0 ? [textLine("  none", size, "dim")] : shown)];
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