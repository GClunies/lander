import type { Database } from "bun:sqlite";
import { isFinal } from "../../core/stage.ts";
import { readIssueValues, readProjectValues, type StoredIssue, type StoredProject } from "../../core/sync/values.ts";
import { trackerWords } from "../../core/sync/change.ts";
import { readWrites, type Write, writeText } from "../../core/sync/write.ts";
import { type AgentEnd, readAgentEnd } from "../../core/agent.ts";
import type { Config } from "../../core/config/load.ts";
import { type FollowUp, readFollowUps } from "../../core/sync/follow-up.ts";
import { type IssueDetail, type AgentText, readAgentTexts, readIssueDetail, type Work } from "../../core/work.ts";
import { closeOf } from "../form/close.ts";
import { changedText, type Drafted, draftsOf, draftState, issueTexts, projectTexts } from "../form/draft.ts";
import type { Form } from "../form/edit.ts";
import { type Block, fieldBlocks, type Stop } from "../form/fields.ts";
import { emptyFollowUpLive, followUpId, followUpItem, followUpLines, type FollowUpLive } from "../form/follow-up.ts";
import type { Pane } from "../keys.ts";
import { type AgentInputs, agentStateOf, ago, fit, type Hint, hintParts, type Line, line, outcomeParts, type Part, plain, stageParts, textLine, wrap, wrapParts } from "../lines.ts";
import type { Token } from "../theme/theme.ts";
import { byKey } from "../tree.ts";
import { lifecycleLines, type RunningAgent } from "./lifecycle.ts";

/** The left edge and the color of the section headings of a pane. */
type Look = { left: number; color: Token };
const issueLook: Look = { left: 2, color: "accent" };
/** The look of the pane of a Project, of the texts of an agent, and of the help. */
const plainLook: Look = { left: 1, color: "muted" };

function heading(text: string, { left, color }: Look, size: number): Line {
  return line([{ text: " ".repeat(left) }, { text, color, bold: true }], size);
}

const blank = (size: number) => line([], size);

/** The lines of a write: the age of its newest time, its outcome or pending, and its change, then the reason of a write that was skipped or failed. */
function writeLines(write: Write, now: number, size: number): Line[] {
  const [glyph, word] = outcomeParts(write.outcome ?? "pending");
  const head = line([{ text: ` ${ago(write.settled_at ?? write.made_at, now).padStart(4)}  `, color: "faint" }, glyph, { ...word, text: word.text.padEnd(10) }, { text: plain(writeText(write)) }], size);
  return [head, ...(write.reason === null ? [] : wrap(write.reason, size - 19).map((text) => textLine(`${" ".repeat(17)}${text}`, size, "muted")))];
}

/** The writes of Lander to the Project, with the newest first, under their heading, or none. */
function writesLines(writes: Write[], now: number, size: number): Line[] {
  return writes.length === 0 ? [] : [blank(size), heading("Writes", plainLook, size), ...writes.toReversed().flatMap((write) => writeLines(write, now, size))];
}

/** The closing report of an agent that ended at done, with its age, under its heading, or none for an agent that runs or ended at the upgrade. */
function reportLines(end: AgentEnd | undefined, now: number, size: number): Line[] {
  if (end === undefined || end.report === null) return [];
  return [blank(size), heading("Closing report", plainLook, size), textLine(` ${ago(end.ended_at, now)}`, size, "faint"), ...wrap(end.report, size - 3).map((text) => textLine(` ${text}`, size))];
}

/**
 * The drafts of the Issue or the Project under their heading, or none: one line for each, with its field, its state, the reason of a
 * kept draft, and whether the text changed in the Tracker since the user started, then the keys that resend and revert a draft, and
 * `more` keys, for example `e` that edits a draft of a Project. The fields of an Issue edit its drafts, with their own keys.
 */
function draftLines(drafts: Drafted[], more: Hint[], look: Look, size: number): Line[] {
  const [first] = drafts;
  if (first === undefined) return [];
  const keys = hintParts([["r", "resend my text"], ["v", `revert to the text of ${trackerWords[first.tracker]}`], ...more]);
  const width = Math.max(9, ...drafts.map(({ label }) => label.length + 2));
  const row = (label: string, value: Part[]) =>
    wrapParts(value, size - look.left - width).map((parts, at) => line([{ text: " ".repeat(look.left) }, { text: (at === 0 ? label : "").padEnd(width), color: "muted" }, ...parts], size));
  return [
    blank(size),
    heading("Drafts", look, size),
    ...drafts.flatMap((text) => {
      const { word, color, reason, changed } = draftState(text);
      const notes = [...(reason === null ? [] : [plain(reason)]), ...(changed ? [changedText(text)] : [])].join(" ");
      return row(text.label, [{ text: word.padEnd(10), color }, { text: notes }]);
    }),
    ...row("", keys),
  ];
}

/**
 * A part of the detail pane: lines that show as rows, the lines of a block of fields of an Issue, which the pane scrolls into view when it
 * holds the selected field or item, or a text of the Tracker that shows as Markdown, with its headings in the color `heading`.
 */
export type Section = { kind: "lines"; lines: Line[] } | ({ kind: "fields" } & Pick<Block, "fields" | "lines">) | { kind: "markdown"; text: string; heading: Token };

/**
 * A text of the Tracker as Markdown, as the Tracker holds it, or `none`. Each control character of the text but a newline and a tab becomes
 * a space, as `plain` does, so a text sends no escape to the terminal.
 */
function textSection(text: string, heading: Token, size: number): Section {
  if (text === "") return { kind: "lines", lines: [textLine(" none", size, "faint")] };
  return { kind: "markdown", text: text.replace(/\r\n/g, "\n").replace(/[^\P{Cc}\n\t]+/gu, " "), heading };
}

/** The line of an Issue over its title: its key, its Repo, its Tracker, and each of its PRs with its state. The key and the PRs are hyperlinks. */
function keyLine({ key, tracker }: StoredIssue, { repo, url, pullRequests }: IssueDetail, size: number): Line[] {
  const faint = (text: string): Part => ({ text, color: "faint" });
  const linked = (text: string, href: string): Part => ({ text, color: "accent", href, whole: true });
  // The dot is whole, so it stays at the end of a line that wraps.
  const dot: Part[] = [{ ...faint(" ·"), whole: true }, faint(" ")];
  const prs = pullRequests.flatMap((pr) => [...dot, linked(`PR ${pr.number}`, pr.url), { ...faint(` ${pr.state}`), whole: true }]);
  return wrapParts([linked(plain(key), url), ...dot, faint(plain(repo)), ...dot, faint(trackerWords[tracker]), ...prs], size - issueLook.left - 1).map((parts) => line([{ text: " ".repeat(issueLook.left) }, ...parts], size));
}


/**
 * The follow-ups of the Issue under their heading, or none. Each one is a block that the pane scrolls into view. OpenTUI 0.9.17 scrolls no
 * box as high as the pane into view, so the start of a follow-up that is too high is apart from its block, and its actions show.
 */
function followUpSections(followUps: FollowUp[], stored: StoredIssue, repo: string, selected: Stop, { width, height }: { width: number; height: number }, live: FollowUpLive): Section[] {
  if (followUps.length === 0) return [];
  const blocks = followUps.flatMap((followUp, at): Section[] => {
    const id = followUpId(followUp);
    const shown = followUpLines(followUp, followUpItem(followUp, stored, repo), id === selected, width, live);
    return [{ kind: "lines", lines: [...(at === 0 ? [] : [blank(width)]), ...shown.slice(0, 1 - height)] }, { kind: "fields", fields: [id], lines: shown.slice(1 - height) }];
  });
  return [{ kind: "lines", lines: [blank(width), heading("Follow-up", issueLook, width)] }, ...blocks];
}

/** An Issue as the database holds it: its values, its PRs and its signals, its follow-ups, and its writes and its drafts, with its agent while the agent runs. */
type IssueRows = { stored: StoredIssue; detail: IssueDetail; agent: RunningAgent | undefined; followUps: FollowUp[]; writes: Write[]; drafts: Drafted[] };

/** What the detail pane of an Issue shows apart from the Issue: what `tab` selected, the `open` field, and whether its Lifecycle is open. */
type Shows = { selected: Stop; open: Form | undefined; unfolded: boolean; followUp?: FollowUpLive };

/**
 * The detail pane of an Issue with its `selected` field or item and the `open` field: the line of its key, its title, its other fields in two
 * columns, its Lifecycle, the follow-ups of its agent, its drafts when it has any, and its body as Markdown. The line of the key is in
 * the block of the title, so the top of the pane shows when the title is the selected field.
 */
export function issueSections({ followUps, writes, drafts, ...rows }: IssueRows, { selected, open, unfolded, followUp = emptyFollowUpLive }: Shows, now: number, size: { width: number; height: number }): Section[] {
  const { stored, detail } = rows;
  const { width } = size;
  const lifecycle = lifecycleLines({ ...rows, ...closeOf(stored, detail, writes) }, unfolded, selected, now, width);
  const { title, rows: columns, body } = fieldBlocks(stored, writes, selected, open, width, size.height);
  const lines = (shown: Line[]): Section => ({ kind: "lines", lines: shown });
  const block = ({ fields, lines: shown, outcomes }: Block): Section[] => [{ kind: "fields", fields, lines: shown }, ...(outcomes.length === 0 ? [] : [lines(outcomes)])];
  return [
    ...block({ ...title, lines: [...keyLine(stored, detail, width), blank(width), ...title.lines], outcomes: [...title.outcomes, blank(width)] }),
    ...columns.flatMap(block),
    lines([blank(width)]),
    { kind: "fields", fields: ["lifecycle"], lines: lifecycle.head },
    // Keep this slot when the action disappears so the indexed pane still scrolls to the right field.
    lifecycle.item === undefined ? lines(lifecycle.now) : { kind: "fields", fields: [lifecycle.item], lines: lifecycle.now },
    lines(lifecycle.steps),
    ...followUpSections(followUps, stored, detail.repo, selected, size, followUp),
    lines([...draftLines(drafts, [], issueLook, width), blank(width)]),
    ...block(body),
    textSection(stored.values.body, "text", width),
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
    heading("Issues", plainLook, size),
    ...issues.flatMap((issue) => {
      const { stage } = issue;
      return [
        line([{ text: "   " }, { text: plain(issue.key).padStart(key), color: "muted" }, { text: `  ${fit(plain(issue.title), title)}  ` }, ...stageParts(stage)], size),
        ...(stage.kind === "blocked" ? [textLine(`  ${" ".repeat(key)}  blocked by ${stage.blockers.map(plain).join(", ")}`, size, "muted")] : []),
      ];
    }),
    ...draftLines(drafts, [["e", "edit"]], plainLook, size),
    ...writesLines(writes, now, size),
    blank(size),
  ];
  const lines = (shown: Line[]): Section => ({ kind: "lines", lines: shown });
  return [
    lines([...head, heading("Summary", plainLook, size)]),
    textSection(project.values.summary, "accent", size),
    lines([...middle, heading("Body", plainLook, size)]),
    textSection(project.values.body, "accent", size),
  ];
}

/** What the sections of the detail pane read: the database, the config, the work, what the state of an agent comes from, and the time of the last read. */
type PaneReads = { db: Database; config: Config; work: Work; inputs: AgentInputs; now: number; followUp?: FollowUpLive };

/**
 * The sections of the detail pane of `target`, as the database holds them, in a pane `size.width` cells wide and `size.height` lines
 * high: an Issue with its selected field or item and the `open` field, and with the steps of its Lifecycle when `unfolded` holds its ID, a
 * Project, or the last texts of an agent. An Issue needs no row of the work, so its pane shows the same after the Issue left the work.
 */
export function detailSections({ db, config, work, inputs, now, followUp = emptyFollowUpLive }: PaneReads, target: Extract<Pane, { kind: "detail" }>["target"], open: Form | undefined, unfolded: ReadonlySet<number>, size: { width: number; height: number }): Section[] {
  const { id } = target;
  const { width } = size;
  if (target.kind === "project") return projectSections(readProjectValues(db, id), work, readWrites(db, { project: id }), draftsOf(projectTexts(db, id)), now, width);
  if (target.kind === "texts") return [{ kind: "lines", lines: textsLines(id, readAgentEnd(db, id), readAgentTexts(db, id), now, width) }];
  const detail = readIssueDetail(db, config, id);
  const row = inputs.agents.find((other) => other.id === detail.agent_id);
  const agent = row === undefined || detail.stage === null ? undefined : { state: agentStateOf(row.id, detail, inputs), session: row.session !== null, allDone: inputs.done.has(row.id) };
  const rows = { stored: readIssueValues(db, id), detail, agent, followUps: readFollowUps(db, id), writes: readWrites(db, { issue: id }), drafts: draftsOf(issueTexts(db, id)) };
  return issueSections(rows, { selected: target.field, open, unfolded: unfolded.has(id), followUp }, now, size);
}

const keyWidth = 8;

/** The help: each key of the board with its action. A long action wraps under its column. */
export function keyLines(bindings: { label: string; does: string }[], size: number): Line[] {
  const keyLine = (label: string, does: string) => line([{ text: "   " }, { text: label.padEnd(keyWidth), color: "accent" }, { text: does }], size);
  return [heading("Keys", plainLook, size), ...bindings.flatMap(({ label, does }) => wrap(does, size - 3 - keyWidth).map((text, at) => keyLine(at === 0 ? label : "", text)))];
}
