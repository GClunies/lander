import { isFinal } from "../core/stage.ts";
import type { IssueDetail, IssueWork, MissionText, Work } from "../core/work.ts";
import type { Contact } from "../telemetry/mission.ts";
import { ago, contactParts, fit, type Line, line, type Part, plain, stageParts, textLine, wrap, wrapParts } from "./lines.ts";
import { byKey, projectTitle } from "./tree.ts";

const labelWidth = 9;

/** The lines of a label and its value in the block of the detail pane, for example "stage    ◑ CI". A long value wraps under its column. */
function field(label: string, value: Part[], size: number): Line[] {
  return wrapParts(value, size - 1 - labelWidth).map((parts, at) => line([{ text: " " }, { text: (at === 0 ? label : "").padEnd(labelWidth), color: "muted" }, ...parts], size));
}

function heading(text: string, size: number): Line {
  return textLine(text, size, "muted", true);
}

const blank = (size: number) => line([], size);

/** The detail pane of an Issue: its title and place, a block of its stage, reason, mission, PRs, and age, then its signals and its body. */
export function issueLines(issue: IssueWork, work: Work, detail: IssueDetail, contact: Contact | undefined, now: number, size: number): Line[] {
  const repo = work.repos.find((r) => r.id === issue.repo_id)?.name ?? "";
  const project = projectTitle(work, issue.project_id);
  const none: Part[] = [{ text: "none", color: "faint" }];
  const prs = detail.pullRequests.map((p): Part[] => [{ text: `PR ${p.number}`, color: "accent" }, { text: ` ${p.state}  ` }, { text: p.url, color: "faint" }]);
  const [first = none, ...more] = prs;
  const signals = detail.signals.map((s) => line([{ text: ` ${ago(s.observed_at, now).padStart(4)}  `, color: "faint" }, { text: plain(s.fact) }], size));
  return [
    line([{ text: " " }, { text: `${plain(issue.key)}  `, color: "muted", bold: true }, { text: plain(issue.title), bold: true }], size),
    textLine(`${plain(repo)} · ${plain(project)}`, size, "muted"),
    textLine(plain(issue.url), size, "faint"),
    blank(size),
    ...field("stage", stageParts(issue.stage), size),
    ...field("reason", [{ text: plain(issue.stage.reason) }], size),
    ...field("mission", contact === undefined ? [{ text: issue.mission_id === null ? "no mission" : `mission ${issue.mission_id}`, color: "faint" }] : contactParts(contact), size),
    ...field("PRs", first, size),
    ...more.flatMap((pr) => field("", pr, size)),
    ...field("age", [{ text: ago(issue.changed_at, now) || "no signal yet", ...(issue.changed_at === null ? { color: "faint" as const } : {}) }], size),
    blank(size),
    heading("Signals", size),
    ...(signals.length === 0 ? field("", none, size) : signals),
    blank(size),
    heading("Body", size),
    ...wrap(issue.body, size - 3).map((text) => textLine(` ${text}`, size)),
  ];
}

/** The last texts that a mission posted, newest first: where each text is, its age, and its body. */
export function textsLines(missionId: number, texts: MissionText[], now: number, size: number): Line[] {
  const shown = texts.flatMap((text) => [
    line([{ text: ` ${ago(text.posted_at, now).padStart(4)}  `, color: "faint" }, { text: plain(text.place) }], size),
    ...wrap(text.body, size - 8).map((body) => textLine(`       ${body}`, size)),
  ]);
  return [textLine(`Texts of mission ${missionId}, newest first`, size, "text", true), blank(size), ...(shown.length === 0 ? [textLine("  none", size, "faint")] : shown)];
}

/** The detail pane of a Project: each of its Issues, with its stage and the Issues that block it. */
export function projectLines(projectId: number, work: Work, size: number): Line[] {
  const project = work.projects.find((p) => p.id === projectId);
  const issues = work.issues.filter((issue) => issue.project_id === projectId).toSorted(byKey);
  const keys = new Map(work.issues.map((issue) => [issue.id, plain(issue.key)]));
  const key = Math.max(0, ...issues.map((issue) => Bun.stringWidth(plain(issue.key))));
  const title = Math.min(Math.floor(size / 2), Math.max(0, ...issues.map((issue) => Bun.stringWidth(plain(issue.title)))));
  const done = issues.filter((issue) => isFinal(issue.stage)).length;
  return [
    line([{ text: " " }, { text: plain(project?.title ?? ""), bold: true }, { text: `  ${done}/${issues.length} done`, color: "muted" }], size),
    textLine(plain(project?.url ?? ""), size, "faint"),
    blank(size),
    heading("Issues", size),
    ...issues.flatMap((issue) => {
      const blockers = work.blockedBy.filter((link) => link.issue_id === issue.id).map((link) => keys.get(link.blocker_id) ?? "");
      return [
        line([{ text: "   " }, { text: plain(issue.key).padStart(key), color: "muted" }, { text: `  ${fit(plain(issue.title), title)}  ` }, ...stageParts(issue.stage)], size),
        ...(blockers.length === 0 ? [] : [textLine(`  ${" ".repeat(key)}  blocked by ${blockers.toSorted().join(", ")}`, size, "muted")]),
      ];
    }),
  ];
}

const keyWidth = 8;

/** The help: each key of the board with its action. A long action wraps under its column. */
export function keyLines(bindings: { label: string; does: string }[], size: number): Line[] {
  const keyLine = (label: string, does: string) => line([{ text: "   " }, { text: label.padEnd(keyWidth), color: "accent" }, { text: does }], size);
  return [heading("Keys", size), ...bindings.flatMap(({ label, does }) => wrap(does, size - 3 - keyWidth).map((text, at) => keyLine(at === 0 ? label : "", text)))];
}
