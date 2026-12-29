import type { Database } from "bun:sqlite";
import { isFinal } from "../../core/stage.ts";
import { readIssueValues, readProjectValues, type StoredProject } from "../../core/sync/values.ts";
import { trackerWords } from "../../core/sync/change.ts";
import { readWrites, type Write, writeText } from "../../core/sync/write.ts";
import { type AgentEnd, readAgentEnd } from "../../core/agent.ts";
import { type IssueDetail, type IssueWork, type AgentText, readAgentTexts, readIssueDetail, type Work } from "../../core/work.ts";
import type { AgentState } from "../../telemetry/agent.ts";
import { changedText, type Drafted, draftsOf, draftState, issueTexts, projectTexts } from "../form/draft.ts";
import type { Form } from "../form/edit.ts";
import { fieldLines } from "../form/fields.ts";
import type { Pane } from "../keys.ts";
import { type AgentInputs, agentParts, agentStateOf, ago, fit, type Hint, hintParts, type Line, line, outcomeParts, type Part, plain, stageParts, textLine, wrap, wrapParts } from "../lines.ts";
import { byKey } from "../tree.ts";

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
 * kept draft, and whether the text changed in the Tracker since the user started, then the keys that resend and revert a draft, and
 * `more` keys, for example `e` that edits a draft of a Project. The field rows of an Issue edit its drafts, with their own keys.
 */
function draftLines(drafts: Drafted[], more: Hint[], size: number): Line[] {
  const [first] = drafts;
  if (first === undefined) return [];
  const keys = hintParts([["r", "resend my text"], ["v", `revert to the text of ${trackerWords[first.tracker]}`], ...more]);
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

/**
 * A part of the detail pane: lines that show as rows, the lines of the field `at` of an Issue, which the pane scrolls into view when it is
 * the selected field, or a text of the Tracker that shows as Markdown.
 */
export type Section = { kind: "lines"; lines: Line[] } | { kind: "field"; at: number; lines: Line[] } | { kind: "markdown"; text: string };

/**
 * The sections of a text of the Tracker under its heading `title`: the text as Markdown, as the Tracker holds it, or `none`. Each control
 * character of the text but a newline and a tab becomes a space, as `plain` does, so a text sends no escape to the terminal.
 */
function textSections(title: string, text: string, size: number): Section[] {
  if (text === "") return [{ kind: "lines", lines: [heading(title, size), textLine(" none", size, "faint")] }];
  return [
    { kind: "lines", lines: [heading(title, size)] },
    { kind: "markdown", text: text.replace(/\r\n/g, "\n").replace(/[^\P{Cc}\n\t]+/gu, " ") },
  ];
}

/**
 * The lines of an Issue of the work under its field rows: its key and its Repo, and its URL, a block of its stage, the whole reason of
 * the stage unless it is ready, the state of its agent with the reason in words, its PRs, and its age, then the approach of its agent,
 * the closing report of its agent, and its signals. A ready Issue has no reason row, because its one reason, `no agent yet`, repeats its
 * agent row.
 */
export function workLines(issue: IssueWork, work: Work, detail: IssueDetail, state: AgentState | undefined, now: number, size: number): Line[] {
  const repo = work.repos.find((r) => r.id === issue.repo_id)?.name ?? "";
  const none: Part[] = [{ text: "none", color: "faint" }];
  const prs = detail.pullRequests.map((p): Part[] => [{ text: `PR ${p.number}`, color: "accent" }, { text: ` ${p.state}  ` }, { text: p.url, color: "faint" }]);
  const [first = none, ...more] = prs;
  const signals = detail.signals.map((s) => line([{ text: ` ${ago(s.observed_at, now).padStart(4)}  `, color: "faint" }, { text: plain(s.fact) }], size));
  return [
    blank(size),
    textLine(`${plain(issue.key)} · ${plain(repo)}`, size, "muted"),
    textLine(plain(issue.url), size, "faint"),
    blank(size),
    ...field("stage", stageParts(issue.stage), size),
    ...(issue.stage.kind === "ready" ? [] : field("reason", [{ text: plain(issue.stage.reason) }], size)),
    ...field("agent", state === undefined ? [{ text: issue.agent_id === null ? "no agent" : `agent ${issue.agent_id}`, color: "faint" }] : agentParts(state, true), size),
    ...field("PRs", first, size),
    ...more.flatMap((pr) => field("", pr, size)),
    ...field("age", [{ text: ago(issue.changed_at, now) || "no signal yet", ...(issue.changed_at === null ? { color: "faint" as const } : {}) }], size),
    ...approachLines(detail.approach, work.agents.some((agent) => agent.id === issue.agent_id), now, size),
    ...reportLines(detail.end, now, size),
    blank(size),
    heading("Signals", size),
    ...(signals.length === 0 ? field("", none, size) : signals),
  ];
}

/**
 * The detail pane of an Issue: the sections of its field rows, the `tracked` lines of the Issue in the work, which an Issue that left the
 * work, such as a closed Issue with no agent, has none of, then its drafts and the writes of Lander to it with the newest first, when it
 * has them, and its body as Markdown.
 */
export function issueSections(fields: Section[], tracked: Line[], drafts: Drafted[], writes: Write[], body: string, now: number, size: number): Section[] {
  const lines = [...tracked, ...draftLines(drafts, [], size), ...writesLines(writes, now, size), blank(size)];
  return [...fields, { kind: "lines", lines }, ...textSections("Body", body, size)];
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
 * The detail pane of a Project: its title with its progress and its URL, its summary as Markdown, each of its Issues with its stage and,
 * for a blocked Issue, its open blockers, its drafts and the writes of Lander to it with the newest first, when it has them, and its body
 * as Markdown.
 */
function projectSections(project: StoredProject, work: Work, writes: Write[], drafts: Drafted[], now: number, size: number): Section[] {
  const issues = work.issues.filter((issue) => issue.project_id === project.id).toSorted(byKey);
  const key = Math.max(0, ...issues.map((issue) => Bun.stringWidth(plain(issue.key))));
  const title = Math.min(Math.floor(size / 2), Math.max(0, ...issues.map((issue) => Bun.stringWidth(plain(issue.title)))));
  const done = issues.filter((issue) => isFinal(issue.stage)).length;
  const head = [line([{ text: " " }, { text: plain(project.title), bold: true }, { text: `  ${done}/${issues.length} done`, color: "muted" }], size), textLine(plain(project.url), size, "faint"), blank(size)];
  const middle = [
    blank(size),
    heading("Issues", size),
    ...issues.flatMap((issue) => {
      const { stage } = issue;
      return [
        line([{ text: "   " }, { text: plain(issue.key).padStart(key), color: "muted" }, { text: `  ${fit(plain(issue.title), title)}  ` }, ...stageParts(stage)], size),
        ...(stage.kind === "blocked" ? [textLine(`  ${" ".repeat(key)}  blocked by ${stage.blockers.map(plain).join(", ")}`, size, "muted")] : []),
      ];
    }),
    ...draftLines(drafts, [["e", "edit"]], size),
    ...writesLines(writes, now, size),
    blank(size),
  ];
  return [{ kind: "lines", lines: head }, ...textSections("Summary", project.values.summary, size), { kind: "lines", lines: middle }, ...textSections("Body", project.values.body, size)];
}

/**
 * The sections of the detail pane of `target`, as the database holds them, in a pane `size.width` cells wide and `size.height` lines
 * high: an Issue with its selected field and the `open` field, a Project, or the last texts of an agent. The field rows and the body of
 * an Issue come from its stored values, so they show also after the Issue left the work.
 */
export function detailSections(db: Database, target: Extract<Pane, { kind: "detail" }>["target"], open: Form | undefined, work: Work, inputs: AgentInputs, now: number, size: { width: number; height: number }): Section[] {
  const { id } = target;
  const { width } = size;
  if (target.kind === "project") return projectSections(readProjectValues(db, id), work, readWrites(db, { project: id }), draftsOf(projectTexts(db, id)), now, width);
  if (target.kind === "texts") return [{ kind: "lines", lines: textsLines(id, readAgentEnd(db, id), readAgentTexts(db, id), now, width) }];
  const stored = readIssueValues(db, id);
  const writes = readWrites(db, { issue: id });
  const fields = fieldLines(stored, writes, target.field, open, width, size.height).map((lines, at): Section => ({ kind: "field", at, lines }));
  const issue = work.issues.find((i) => i.id === id);
  const tracked = issue === undefined ? [] : workLines(issue, work, readIssueDetail(db, id), agentStateOf(issue.agent_id, issue, inputs), now, width);
  return issueSections(fields, tracked, draftsOf(issueTexts(db, id)), writes, stored.values.body, now, width);
}

const keyWidth = 8;

/** The help: each key of the board with its action. A long action wraps under its column. */
export function keyLines(bindings: { label: string; does: string }[], size: number): Line[] {
  const keyLine = (label: string, does: string) => line([{ text: "   " }, { text: label.padEnd(keyWidth), color: "accent" }, { text: does }], size);
  return [heading("Keys", size), ...bindings.flatMap(({ label, does }) => wrap(does, size - 3 - keyWidth).map((text, at) => keyLine(at === 0 ? label : "", text)))];
}
