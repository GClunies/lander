import { isFinal } from "../core/stage.ts";
import type { StoredProject } from "../core/sync/values.ts";
import { trackerWords, type Write, writeText } from "../core/sync/write.ts";
import type { AgentEnd } from "../core/agent.ts";
import type { IssueDetail, IssueWork, AgentText, Work } from "../core/work.ts";
import type { AgentState } from "../telemetry/agent.ts";
import { changedText, type Drafted, draftState } from "./form/draft.ts";
import { agentParts, ago, fit, hintParts, type Line, line, outcomeParts, type Part, plain, stageParts, textLine, wrap, wrapParts } from "./lines.ts";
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

/** The lines of a write: the age of its newest time, its outcome or pending, and its change, then the reason of a write that was skipped or failed. */
function writeLines(write: Write, now: number, size: number): Line[] {
  const [glyph, word] = outcomeParts(write.outcome ?? "pending");
  const head = line([{ text: ` ${ago(write.settled_at ?? write.made_at, now).padStart(4)}  `, color: "faint" }, glyph, { ...word, text: word.text.padEnd(10) }, { text: plain(writeText(write)) }], size);
  return [head, ...(write.reason === null ? [] : wrap(write.reason, size - 19).map((text) => textLine(`${" ".repeat(17)}${text}`, size, "muted")))];
}

/** The writes of Lander to the Issue or the Project, with the newest first, under their heading, or none. */
function writesLines(writes: Write[], now: number, size: number): Line[] {
  return writes.length === 0 ? [] : [blank(size), heading("Writes", size), ...writes.toReversed().flatMap((write) => writeLines(write, now, size))];
}

/**
 * The block of the approach of the agent of an Issue: the age and the text of the account of it, the first text that the agent posted on
 * the Issue. While the agent runs, the block also has the key that goes to its tab, where the user answers, and with no account yet it
 * says so. An Issue whose agent does not run and that has no account gets no block, because no account comes.
 */
function approachLines(approach: IssueDetail["approach"], runs: boolean, now: number, size: number): Line[] {
  if (approach === null && !runs) return [];
  const head: Part[] = [
    approach === null ? { text: "no account of the approach yet", color: "faint" } : { text: ago(approach.posted_at, now), color: "faint", whole: true },
    ...(runs ? [{ text: "  " }, ...hintParts([["t", "answer in the tab of the agent"]])] : []),
  ];
  return [
    blank(size),
    heading("Approach", size),
    ...wrapParts(head, size - 3).map((parts) => line([{ text: "  " }, ...parts], size)),
    ...(approach === null ? [] : wrap(approach.body, size - 3).map((text) => textLine(` ${text}`, size))),
  ];
}

/** The closing report of an agent that ended at done, with its age, under its heading, or none for an agent that runs or ended at the upgrade. */
function reportLines(end: AgentEnd | undefined, now: number, size: number): Line[] {
  if (end === undefined || end.report === null) return [];
  return [blank(size), heading("Closing report", size), textLine(` ${ago(end.ended_at, now)}`, size, "faint"), ...wrap(end.report, size - 3).map((text) => textLine(` ${text}`, size))];
}

/**
 * The drafts of the Issue or the Project under their heading, or none: one line for each, with its field, its state, the reason of a
 * kept draft, and whether the text changed in the Tracker since the user started, then the keys that resend, revert, and edit a draft.
 */
function draftLines(drafts: Drafted[], size: number): Line[] {
  const [first] = drafts;
  if (first === undefined) return [];
  const keys = hintParts([["r", "resend my text"], ["v", `revert to the text of ${trackerWords[first.tracker]}`], ["e", "edit"]]);
  return [
    blank(size),
    heading("Drafts", size),
    ...drafts.flatMap((text) => {
      const { word, color, reason, changed } = draftState(text);
      const notes = [...(reason === null ? [] : [plain(reason)]), ...(changed ? [changedText(text)] : [])].join(" ");
      return field(text.stored.field, [{ text: word.padEnd(10), color }, { text: notes }], size);
    }),
    ...wrapParts(keys, size - 1 - labelWidth).map((parts) => line([{ text: " ".repeat(1 + labelWidth) }, ...parts], size)),
  ];
}

/** The lines of a text under its heading, as the Tracker holds it, or `none`. */
function textLines(title: string, text: string, size: number): Line[] {
  if (text === "") return [heading(title, size), textLine(" none", size, "faint")];
  return [heading(title, size), ...wrap(text, size - 3).map((shown) => textLine(` ${shown}`, size))];
}

/**
 * The detail pane of an Issue: its title and place, a block of its stage, the whole reason of the stage, its status in each Project, the
 * state of its agent with the reason in words, its PRs, and its age, then the approach of its agent, the closing report of its agent, its
 * signals, its drafts and the writes of Lander to it with the newest first, when it has them, and its body.
 */
export function issueLines(issue: IssueWork, work: Work, detail: IssueDetail, writes: Write[], drafts: Drafted[], state: AgentState | undefined, now: number, size: number): Line[] {
  const repo = work.repos.find((r) => r.id === issue.repo_id)?.name ?? "";
  const project = projectTitle(work, issue.project_id);
  const none: Part[] = [{ text: "none", color: "faint" }];
  const prs = detail.pullRequests.map((p): Part[] => [{ text: `PR ${p.number}`, color: "accent" }, { text: ` ${p.state}  ` }, { text: p.url, color: "faint" }]);
  const [first = none, ...more] = prs;
  // A GitHub Issue has a status in each of its Projects, and a Linear Issue has its workflow state, which is null until telemetry reads it.
  const statuses = detail.status.flatMap(({ project, option }): Part[][] =>
    project === null ? (option === null ? [] : [[{ text: plain(option.name) }]]) : [[{ text: `${plain(project.name)}: `, color: "muted" }, option === null ? { text: "no status", color: "faint" } : { text: plain(option.name) }]],
  );
  const signals = detail.signals.map((s) => line([{ text: ` ${ago(s.observed_at, now).padStart(4)}  `, color: "faint" }, { text: plain(s.fact) }], size));
  return [
    line([{ text: " " }, { text: `${plain(issue.key)}  `, color: "muted", bold: true }, { text: plain(issue.title), bold: true }], size),
    textLine(`${plain(repo)} · ${plain(project)}`, size, "muted"),
    textLine(plain(issue.url), size, "faint"),
    blank(size),
    ...field("stage", stageParts(issue.stage), size),
    ...field("reason", [{ text: plain(issue.stage.reason) }], size),
    ...statuses.flatMap((status, at) => field(at === 0 ? "status" : "", status, size)),
    ...field("agent", state === undefined ? [{ text: issue.agent_id === null ? "no agent" : `agent ${issue.agent_id}`, color: "faint" }] : agentParts(state, true), size),
    ...field("PRs", first, size),
    ...more.flatMap((pr) => field("", pr, size)),
    ...field("age", [{ text: ago(issue.changed_at, now) || "no signal yet", ...(issue.changed_at === null ? { color: "faint" as const } : {}) }], size),
    ...approachLines(detail.approach, work.agents.some((agent) => agent.id === issue.agent_id), now, size),
    ...reportLines(detail.end, now, size),
    blank(size),
    heading("Signals", size),
    ...(signals.length === 0 ? field("", none, size) : signals),
    ...draftLines(drafts, size),
    ...writesLines(writes, now, size),
    blank(size),
    ...textLines("Body", issue.body, size),
  ];
}

/** The closing report of the agent when it ended at done, then the last texts that it posted, newest first: where each text is, its age, and its body. */
export function textsLines(agentId: number, end: AgentEnd | undefined, texts: AgentText[], now: number, size: number): Line[] {
  const shown = texts.flatMap((text) => [
    line([{ text: ` ${ago(text.posted_at, now).padStart(4)}  `, color: "faint" }, { text: plain(text.place) }], size),
    ...wrap(text.body, size - 8).map((body) => textLine(`       ${body}`, size)),
  ]);
  return [
    textLine(`Texts of agent ${agentId}, newest first`, size, "text", true),
    ...reportLines(end, now, size),
    blank(size),
    ...(shown.length === 0 ? [textLine("  none", size, "faint")] : shown),
  ];
}

/**
 * The detail pane of a Project: its title with its progress and its URL, its summary, each of its Issues with its stage and, for a
 * blocked Issue, its open blockers, its drafts and the writes of Lander to it with the newest first, when it has them, and its body.
 */
export function projectLines(project: StoredProject, work: Work, writes: Write[], drafts: Drafted[], now: number, size: number): Line[] {
  const issues = work.issues.filter((issue) => issue.project_id === project.id).toSorted(byKey);
  const key = Math.max(0, ...issues.map((issue) => Bun.stringWidth(plain(issue.key))));
  const title = Math.min(Math.floor(size / 2), Math.max(0, ...issues.map((issue) => Bun.stringWidth(plain(issue.title)))));
  const done = issues.filter((issue) => isFinal(issue.stage)).length;
  return [
    line([{ text: " " }, { text: plain(project.title), bold: true }, { text: `  ${done}/${issues.length} done`, color: "muted" }], size),
    textLine(plain(project.url), size, "faint"),
    blank(size),
    ...textLines("Summary", project.values.summary, size),
    blank(size),
    heading("Issues", size),
    ...issues.flatMap((issue) => {
      const { stage } = issue;
      return [
        line([{ text: "   " }, { text: plain(issue.key).padStart(key), color: "muted" }, { text: `  ${fit(plain(issue.title), title)}  ` }, ...stageParts(stage)], size),
        ...(stage.kind === "blocked" ? [textLine(`  ${" ".repeat(key)}  blocked by ${stage.blockers.map(plain).join(", ")}`, size, "muted")] : []),
      ];
    }),
    ...draftLines(drafts, size),
    ...writesLines(writes, now, size),
    blank(size),
    ...textLines("Body", project.values.body, size),
  ];
}

const keyWidth = 8;

/** The help: each key of the board with its action. A long action wraps under its column. */
export function keyLines(bindings: { label: string; does: string }[], size: number): Line[] {
  const keyLine = (label: string, does: string) => line([{ text: "   " }, { text: label.padEnd(keyWidth), color: "accent" }, { text: does }], size);
  return [heading("Keys", size), ...bindings.flatMap(({ label, does }) => wrap(does, size - 3 - keyWidth).map((text, at) => keyLine(at === 0 ? label : "", text)))];
}
