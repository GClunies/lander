import { trackerWords } from "../core/sync/change.ts";
import type { CreateWrite } from "../core/sync/write.ts";
import type { Work } from "../core/work.ts";
import type { AgentState } from "../telemetry/agent.ts";
import {
  agentParts,
  agentWord,
  ago,
  type Blockers,
  counted,
  fit,
  type Line,
  line,
  outcomeParts,
  ownerCounts,
  type Part,
  pendingParts,
  plain,
  projectReviewCounts,
  stageCell,
  stageParts,
  widthOf,
  wrapParts,
} from "./lines.ts";
import type { Token } from "./theme/theme.ts";
import { type Item, ownerName, projectTitle, type Row, requestRow } from "./tree.ts";

/**
 * The width of each column of the list. A column of width 0 does not show: the column of the mark of a pending write with no pending
 * write, the status column with no status on a row or on a narrow board, the agent column with no agent state on a row, and the age on
 * a narrow board. `blockers` is how much of its open blockers a blocked row names, and `project` is the width of the titles of the
 * Project lines.
 */
type Columns = { key: number; mark: number; status: number; stage: number; agent: number; age: number; blockers: Blockers; project: number };

/** The width of the column of the mark of a pending write, so that a row with no mark keeps each column in line. */
const markWidth = widthOf(pendingParts());

const ageWidth = 3;
/** What the stage column of a pending create of an Issue shows. */
const newMark = "+ new";
/** The cells of the bar of a Project line. */
const barWidth = 10;
/** The width of a Project line before its tail, apart from its title: the margin, the marker, the indent, the gap, and the bar. */
const projectFixed = 3 + 2 + 2 + barWidth;

function rowOf(item: Item): Row | undefined {
  if (item.kind === "issue") return item.issue;
  return item.kind === "request" ? requestRow(item.request) : undefined;
}

function doneText({ done, total }: { done: number; total: number }): string {
  return `${done}/${total} done`;
}

/**
 * The width of each column, from the lines of the list and the state of the agent of each line, by the ID of the line. The status column
 * is as wide as the widest status of a row, the stage column as wide as the widest stage cell, and the agent column as wide as the
 * widest agent state of a row. The titles of the Projects are cut so that the bar and the tail of each Project fit. On a narrow board
 * the title of a row gives up its width first, down to one cell. Then the status gives up its width, down to none. Then the mark of a
 * write keeps only its glyph, the age leaves, and a blocked row names only its first open blocker, and then none, so the stage cell and
 * the agent cell stay whole.
 */
export function columnsOf(items: Item[], states: ReadonlyMap<string, AgentState>, tags: ReadonlyMap<string, Token>, size: number): Columns {
  const rows = items.flatMap((item) => rowOf(item) ?? []);
  const shown = items.flatMap((item) => (rowOf(item) === undefined ? [] : (states.get(item.id) ?? [])));
  const projects = items.flatMap((item) => (item.kind === "project" ? [item] : []));
  const widest = (texts: string[]) => Math.max(0, ...texts.map((text) => Bun.stringWidth(text)));
  // Each tail counts the mark of a closed group, so that to close a group does not move the bars.
  const titleRoom = size - projectFixed - Math.max(0, ...projects.map((item) => widthOf(projectTail({ ...item, open: false }))));
  const creates = items.some((item) => item.kind === "create");
  const stageWidth = (blockers: Blockers) => Math.max(creates ? Bun.stringWidth(newMark) : 0, ...rows.map((row) => widthOf(stageCell(row.stage, blockers))));
  const full: Columns = {
    key: widest(rows.map((row) => plain(row.key))),
    mark: creates || rows.some((row) => row.write_pending) ? markWidth : 0,
    status: widest(rows.map((row) => plain(row.status ?? ""))),
    stage: stageWidth("count"),
    agent: widest(shown.map(agentWord)),
    age: ageWidth,
    blockers: "count",
    project: Math.max(1, Math.min(widest(projects.map((item) => plain(item.title) + (tags.has(`project:${item.projectId}`) ? draftTag : ""))), titleRoom)),
  };
  const narrower: ((columns: Columns) => Columns)[] = [
    (columns) => ({ ...columns, status: Math.max(0, columns.status - (fixedWidth(columns) + 1 - size)) }),
    (columns) => ({ ...columns, mark: Math.min(columns.mark, 1) }),
    (columns) => ({ ...columns, age: 0 }),
    (columns) => ({ ...columns, blockers: "first", stage: stageWidth("first") }),
    (columns) => ({ ...columns, blockers: "none", stage: stageWidth("none") }),
  ];
  return narrower.reduce((columns, narrow) => (size - fixedWidth(columns) >= 1 ? columns : narrow(columns)), full);
}

/** The width of a line of an Issue apart from its title: the margins, the marker, the ID, the mark of a write, the status, the stage, the agent, and the age. */
function fixedWidth({ key, mark, status, stage, agent, age }: Columns): number {
  const optional = (width: number) => (width === 0 ? 0 : 2 + width);
  return 3 + 4 + key + 2 + optional(mark) + optional(status) + 2 + stage + optional(agent) + optional(age) + 1;
}

/** The age of a line, after its gap, or nothing on a board too narrow for it. */
function ageCell(time: number | null, columns: Columns, now: number): Part[] {
  return columns.age === 0 ? [] : [{ text: `  ${ago(time, now).padStart(columns.age)}`, color: "faint" }];
}

/** The column of the mark of a write, with its gap before it, or nothing when the list has no mark. */
function markColumn(mark: Part[], columns: Columns): Part[] {
  return columns.mark === 0 ? [] : [{ text: "  " }, ...line(mark, columns.mark).parts];
}

/** The status column of a row, with its gap before it, cut to the column, or nothing when the list has no status column. */
function statusColumn(status: string | null, columns: Columns): Part[] {
  return columns.status === 0 ? [] : [{ text: "  " }, { text: fit(plain(status ?? ""), columns.status), color: "muted" }];
}

/** The start of a line of the list: the margin and the marker of the selected line. */
function marker(selected: boolean): Part[] {
  return [{ text: " " }, selected ? { text: "›", color: "accent", bold: true } : { text: " " }, { text: " " }];
}

/** The tag of a line with a draft that waits for the user, after its title, in the color of the state of the draft. */
const draftTag = "  draft";

/**
 * The title of a line in `room` cells, cut to leave room for the tag of a draft right after it. A room too narrow for one cell of the
 * title and the tag shows the word of the tag alone, so the columns after the title keep their place.
 */
function titleParts(title: string, room: number, selected: boolean, tag: Token | undefined): [Part, ...Part[]] {
  if (tag === undefined) return [{ text: fit(title, room), bold: selected }];
  const shown = Math.min(Bun.stringWidth(title), room - Bun.stringWidth(draftTag));
  if (shown < 1) return [{ text: fit(draftTag.trimStart(), room), color: tag }];
  return [{ text: fit(title, shown), bold: selected }, { text: draftTag, color: tag }, { text: " ".repeat(room - shown - Bun.stringWidth(draftTag)) }];
}

/**
 * A line of an Issue or a request: its ID, its title, the mark of a pending newest write in its own column after the title, the status
 * that its Tracker gives it, its stage, the state of its agent, and its age. The tag of a draft follows the title.
 */
function rowLine(row: Row, state: AgentState | undefined, columns: Columns, now: number, size: number, selected: boolean, tag: Token | undefined): Line {
  const title = size - fixedWidth(columns);
  const agent = columns.agent === 0 ? [] : [{ text: "  " }, ...line(state === undefined ? [] : agentParts(state), columns.agent).parts];
  return line(
    [
      ...marker(selected),
      { text: "    " },
      { text: plain(row.key).padStart(columns.key), color: "muted" },
      { text: "  " },
      ...titleParts(plain(row.title), Math.max(1, title), selected, tag),
      ...markColumn(row.write_pending ? pendingParts() : [], columns),
      ...statusColumn(row.status, columns),
      { text: "  " },
      ...line(stageCell(row.stage, columns.blockers), columns.stage).parts,
      ...agent,
      ...ageCell(row.changed_at, columns, now),
    ],
    size,
    selected,
  );
}

/** A line of a pending create of an Issue: its title, the mark of a pending write, no status, `new` in the stage column, and its age. */
function createLine(write: CreateWrite, columns: Columns, now: number, size: number, selected: boolean): Line {
  const title = size - fixedWidth(columns);
  return line(
    [
      ...marker(selected),
      { text: `    ${" ".repeat(columns.key)}  ` },
      { text: fit(plain(write.value.title), Math.max(1, title)), bold: selected },
      ...markColumn(pendingParts(), columns),
      ...statusColumn(null, columns),
      { text: "  " },
      { text: fit(newMark, columns.stage), color: "muted" },
      ...(columns.agent === 0 ? [] : [{ text: `  ${" ".repeat(columns.agent)}` }]),
      ...ageCell(write.made_at, columns, now),
    ],
    size,
    selected,
  );
}

/** The state of the agent at the end of a review line, after its gap, or nothing while its agent has no state. */
function agentCell(state: AgentState | undefined): Part[] {
  return state === undefined ? [] : [{ text: "  " }, ...agentParts(state)];
}

/** The line of the review queue, with the count of its PRs, or of a review by hand: then the PR, its title, its author, and the state of its review agent. */
function reviewLine(item: Extract<Item, { kind: "review" | "hand" }>, state: AgentState | undefined, size: number, selected: boolean): Line {
  const head: Part[] = [{ text: "◇", color: "accent" }, { text: item.kind === "review" ? " Review queue" : " Review" }, ...(item.kind === "review" ? [{ text: ` ${item.count}`, color: "muted" as const }] : [])];
  const pr: Part[] = [{ text: "  " }, { text: `${plain(item.pr.github_repo)}#${item.pr.number}`, color: "muted" }, { text: "  " }];
  const tail: Part[] = [{ text: "  " }, { text: plain(item.pr.author), color: "muted" }, ...agentCell(state)];
  const title = size - 4 - widthOf([...head, ...pr, ...tail]);
  return line([...marker(selected), ...head, ...pr, { text: fit(plain(item.pr.title), Math.max(1, Math.min(title, Bun.stringWidth(plain(item.pr.title))))), bold: selected }, ...tail], size, selected);
}

/** The line of a Project review, offered or running: its Project, its Repo, the counts of its Issues and merged PRs, and the state of its agent. */
function projectReviewLine(item: Extract<Item, { kind: "project-offer" | "project-review" }>, state: AgentState | undefined, size: number, selected: boolean): Line {
  const head: Part[] = [{ text: "◇", color: "accent" }, { text: " Project review" }, { text: "  " }];
  const tail: Part[] = [{ text: "  " }, { text: `${plain(item.repo)} · ${projectReviewCounts(item.review)}`, color: "muted" }, ...agentCell(state)];
  const title = plain(item.review.project.title);
  const room = size - 4 - widthOf([...head, ...tail]);
  return line([...marker(selected), ...head, { text: fit(title, Math.max(1, Math.min(room, Bun.stringWidth(title)))), bold: selected }, ...tail], size, selected);
}

/** The bar of a Project: one cell for each tenth of its Issues that are done. */
function bar(done: number, total: number): Part[] {
  const filled = total === 0 ? 0 : Math.round((done / total) * barWidth);
  return [{ text: "━".repeat(filled), color: "good" }, { text: "━".repeat(barWidth - filled), color: "line" }];
}

/** The mark of a closed group after its counts. */
function closedMark(open: boolean): Part[] {
  return open ? [] : [{ text: " …", color: "faint" }];
}

/** The parts of a Project line after its bar: the count, and the mark of a closed group. */
function projectTail(item: Extract<Item, { kind: "project" }>): Part[] {
  return [{ text: "  " }, { text: doneText(item), color: "muted" }, ...closedMark(item.open)];
}

function projectLine(item: Extract<Item, { kind: "project" }>, columns: Columns, size: number, selected: boolean, tag: Token | undefined): Line {
  const [title, ...rest] = titleParts(plain(item.title), columns.project, selected, tag);
  return line(
    [
      ...marker(selected),
      { text: "  " },
      { ...title, ...(item.projectId === null ? { color: "muted" as const } : {}) },
      ...rest,
      { text: "  " },
      ...bar(item.done, item.total),
      ...projectTail(item),
    ],
    size,
    selected,
  );
}

/**
 * The line of an owner: its name in the color accent, or `No owner` in the color muted, its counts, and the mark of a closed owner, in the
 * center of the space after the marker between two rules, the right rule with the extra cell. The name gives up its width first, so a
 * narrow board keeps the counts, the mark, and at least "──" of each rule.
 */
function ownerLine(item: Extract<Item, { kind: "owner" }>, size: number, selected: boolean): Line {
  const name = plain(ownerName(item.owner));
  const tail: Part[] = [{ text: `  ${ownerCounts(item.repos, item.count)}`, color: "muted" }, ...closedMark(item.open)];
  const space = size - 1 - widthOf(marker(selected));
  const room = Math.max(1, Math.min(Bun.stringWidth(name), space - 6 - widthOf(tail)));
  const text: Part[] = [{ text: fit(name, room), bold: true, color: item.owner === null ? "muted" : "accent" }, ...tail];
  const rules = Math.max(4, space - 2 - widthOf(text));
  const left = Math.floor(rules / 2);
  return line([...marker(selected), { text: "─".repeat(left), color: "line" }, { text: " " }, ...text, { text: " " }, { text: "─".repeat(rules - left), color: "line" }], size, selected);
}

function repoLine(item: Extract<Item, { kind: "repo" }>, size: number, selected: boolean): Line {
  return line([...marker(selected), { text: plain(item.repo), bold: true }, { text: `  ${counted(item.count, "Issue")}`, color: "muted" }, ...closedMark(item.open)], size, selected);
}

/**
 * The line of the item. `states` gives the state of the agent of each line, and `tags` the color of the tag of the draft of each Issue
 * and Project with a draft that waits for the user, by `issue:ID` or `project:ID`.
 */
export function itemLine(item: Item, states: ReadonlyMap<string, AgentState>, tags: ReadonlyMap<string, Token>, columns: Columns, now: number, size: number, selected: boolean): Line {
  const state = states.get(item.id);
  switch (item.kind) {
    case "review":
    case "hand":
      return reviewLine(item, state, size, selected);
    case "project-offer":
    case "project-review":
      return projectReviewLine(item, state, size, selected);
    case "owner":
      return ownerLine(item, size, selected);
    case "repo":
      return repoLine(item, size, selected);
    case "create":
      return createLine(item.write, columns, now, size, selected);
    case "project":
      return projectLine(item, columns, size, selected, tags.get(`project:${item.projectId}`));
    case "issue":
      return rowLine(item.issue, state, columns, now, size, selected, tags.get(`issue:${item.issue.id}`));
    case "request":
      return rowLine(requestRow(item.request), state, columns, now, size, selected, undefined);
  }
}

/**
 * The lines of the list in order, with a blank line before each owner that has a line above it, and before each Repo whose line above
 * is no owner and no Repo, so a Repo with no line shown under it stacks on the next Repo. A blank line is not a line that the user can select.
 */
export function spaced(items: Item[]): (Item | undefined)[] {
  return items.flatMap((item, at) => {
    const above = items[at - 1]?.kind;
    const gap = above !== undefined && (item.kind === "owner" || (item.kind === "repo" && above !== "owner" && above !== "repo"));
    return gap ? [undefined, item] : [item];
  });
}

/**
 * The lines of the preview of the selected line, on the raised band: its name, where it is with its stage, the state of its agent with
 * its reason in words, and the whole reason of the stage, and its URL. A part that is wider than the screen wraps onto the next lines.
 */
export function previewLines(item: Item, work: Work, states: ReadonlyMap<string, AgentState>, size: number): Line[] {
  const state = states.get(item.id);
  const status: Part[] = state === undefined ? [] : [{ text: " · ", color: "muted" }, ...agentParts(state, true)];
  const shown = (parts: Part[]) => wrapParts(parts, size - 3).map((wrapped) => line([{ text: "   " }, ...wrapped], size, true));
  if (item.kind === "review" || item.kind === "hand") {
    const where = item.kind === "review" ? `review queue · ${counted(item.count, "PR")}` : "review by hand";
    return [
      ...shown([{ text: `${plain(item.pr.github_repo)}#${item.pr.number}`, color: "muted", bold: true }, { text: `  ${plain(item.pr.title)}`, bold: true }]),
      ...shown([{ text: `${where} · by ${plain(item.pr.author)}`, color: "muted" }, ...status]),
      ...shown([{ text: plain(item.pr.url), color: "faint" }]),
    ];
  }
  if (item.kind === "project-offer" || item.kind === "project-review") {
    const where = item.kind === "project-offer" ? "Project review offered" : "Project review";
    return [
      ...shown([{ text: plain(item.review.project.title), bold: true }]),
      ...shown([{ text: `${where} · ${plain(item.repo)} · ${projectReviewCounts(item.review)}`, color: "muted" }, ...status]),
      ...shown([{ text: plain(item.review.project.url), color: "faint" }]),
    ];
  }
  if (item.kind === "owner") {
    return [...shown([{ text: plain(ownerName(item.owner)), bold: true }]), ...shown([{ text: `${ownerCounts(item.repos, item.total)} · ${item.done} done`, color: "muted" }]), ...shown([])];
  }
  if (item.kind === "repo") {
    return [...shown([{ text: plain(item.repo), bold: true }]), ...shown([{ text: `${counted(item.total, "Issue")} · ${item.done} done`, color: "muted" }]), ...shown([])];
  }
  if (item.kind === "create") {
    const { write } = item;
    return [
      ...shown([{ text: "new  ", color: "muted", bold: true }, { text: plain(write.value.title), bold: true }]),
      ...shown([{ text: `${plain(item.repo)} · ${trackerWords[write.tracker]} ${plain(write.source)} · `, color: "muted" }, ...outcomeParts("pending")]),
      ...shown([{ text: "Telemetry sends it, and the line becomes the Issue when GitHub or Linear shows it.", color: "faint" }]),
    ];
  }
  if (item.kind === "project") {
    const url = work.projects.find((project) => project.id === item.projectId)?.url ?? "";
    return [
      ...shown([{ text: plain(item.title), bold: true }]),
      ...shown([{ text: `${plain(item.repo)} · ${doneText(item)}`, color: "muted" }]),
      ...shown([{ text: plain(url), color: "faint" }]),
    ];
  }
  const row = item.kind === "issue" ? item.issue : requestRow(item.request);
  const project = projectTitle(work, item.kind === "issue" ? item.issue.project_id : null);
  const dot: Part = { text: " · ", color: "muted" };
  return [
    ...shown([...(row.key === "" ? [] : [{ text: `${plain(row.key)}  `, color: "muted" as const, bold: true }]), { text: plain(row.title), bold: true }]),
    ...shown([{ text: `${plain(item.repo)} · ${plain(project)} · `, color: "muted" }, ...stageParts(row.stage, "muted"), ...status, dot, { text: plain(row.stage.reason), color: "muted" }]),
    ...shown([{ text: item.kind === "issue" ? plain(item.issue.url) : `a request of agent ${item.request.agent_id}`, color: "faint" }]),
  ];
}
