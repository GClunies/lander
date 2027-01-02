import type { ColumnName } from "../core/config/user-file.ts";
import { trackerWords } from "../core/sync/change.ts";
import type { Work } from "../core/work.ts";
import type { AgentState } from "../telemetry/agent.ts";
import { agentFact, agentParts, ago, counted, fit, type Line, line, outcomeParts, ownerCounts, type Part, pendingParts, plain, prFactOf, widthOf, wrapParts } from "./lines.ts";
import { phaseParts } from "./theme/phase.ts";
import type { Token } from "./theme/theme.ts";
import { type Item, ownerName, projectTitle, requestRow, statusWord } from "./tree.ts";

/**
 * Each column that the user can choose, with its heading. A heading that does not fit in its column shows as `short`. The cells stand under
 * their heading at the side `align`, and take at most `most` cells.
 */
export const headings = {
  phase: { name: "Phase", align: "center" },
  status: { name: "Status", align: "left" },
  estimate: { name: "Est", align: "right" },
  blockers: { name: "Blockers", align: "left" },
  pr: { name: "PR", align: "left" },
  agent: { name: "Agent", align: "left" },
  updated: { name: "Updated", short: "Upd", align: "right" },
  assignees: { name: "Assignees", align: "left" },
  labels: { name: "Labels", align: "left", most: 24 },
} as const satisfies Record<ColumnName, { name: string; short?: string; align: "left" | "center" | "right"; most?: number }>;

/** A line with cells: its ID, its title, whether a write of it is pending, and its cell in each column. A cell with no part is empty. */
type Cells = { key: string; title: string; pending: boolean; cells: Record<ColumnName, Part[]> };

/**
 * The width of each part of the list. `widths` holds the chosen columns from left to right, and a column of width 0 does not show. `mark` is
 * the column of the mark of a pending write, `project` is the width of the titles of the Project lines, `bar` tells that their bar shows,
 * and `headed` holds the Repos whose line has the headings: each Repo with an Issue that shows under it, and none when no column shows.
 */
type Columns = { key: number; mark: number; widths: ReadonlyMap<ColumnName, number>; project: number; bar: boolean; headed: ReadonlySet<string> };

/** The cells that the title of a row keeps while another column can give way. */
const titleFloor = 20;
/** The cells that the status keeps while the time of the last change shows. */
const statusFloor = 7;
/** The cells that the title of a Project keeps, also when its line then goes on under the headings. */
const projectFloor = 30;
/** The cells of the bar of a Project line. */
const barWidth = 10;

/** The cells of the line of an Issue, a request, or a pending create of an Issue. */
function cellsOf(item: Extract<Item, { kind: "create" | "issue" | "request" }>, state: AgentState | undefined, now: number): Cells {
  const text = (value: string, color?: Token): Part[] => (value === "" ? [] : [{ text: plain(value), ...(color === undefined ? {} : { color }) }]);
  if (item.kind === "create") {
    const { write } = item;
    const cells = { phase: text("+ new", "muted"), status: [], estimate: [], blockers: [], pr: [], agent: [], updated: text(ago(write.made_at, now), "faint"), assignees: [], labels: [] };
    return { key: "", title: plain(write.value.title), pending: true, cells };
  }
  const row = item.kind === "issue" ? item.issue : requestRow(item.request);
  const [blocker, ...others] = row.blockers;
  const pr = prFactOf(row);
  return {
    key: plain(row.key),
    title: plain(row.title),
    pending: row.write_pending,
    cells: {
      phase: row.phase === null ? [] : [phaseParts(row.phase)[0]],
      status: text(row.short_status ?? statusWord(row), "muted"),
      estimate: text(row.estimate ?? "", "muted"),
      blockers: blocker === undefined ? [] : text(`${blocker}${others.length === 0 ? "" : ` +${others.length}`}`, "muted"),
      pr: pr === undefined ? [] : text(pr.cell, pr.color),
      agent: state === undefined ? [] : agentParts(state),
      updated: text(ago(row.changed_at, now), "faint"),
      assignees: text(row.assignees.join(", "), "muted"),
      labels: text(row.labels.join(", "), "muted"),
    },
  };
}

function closedText({ closed, total }: { closed: number; total: number }): string {
  return `${closed}/${total} closed`;
}

/** The width of the columns after the title, each with its gap before it. */
function columnsWidth({ widths }: Pick<Columns, "widths">): number {
  return [...widths.values()].reduce((sum, width) => sum + (width === 0 ? 0 : 2 + width), 0);
}

/** The width of a line with cells apart from its title: the margins, the marker, the indent, the ID, the mark of a write, and the columns. */
function fixedWidth(columns: Pick<Columns, "key" | "mark" | "widths">): number {
  return 3 + 4 + columns.key + 2 + (columns.mark === 0 ? 0 : 2 + columns.mark) + columnsWidth(columns) + 1;
}

/**
 * The width of each column of `shown`, the columns that the user chose from left to right, from the lines of the list and the state of the
 * agent of each line, by the ID of the line. A column is as wide as its heading and its widest cell, and a column with no cell takes no
 * room. When the board gets narrow, the title shrinks to `titleFloor`, and then, one after another until the lines fit: the labels shrink
 * to their heading and leave, the assignees shrink to their heading and leave, the mark of a write keeps only its glyph, the time shows
 * under its short heading, the estimate leaves, the status shrinks, the time leaves, and the status leaves. The phase, the blockers, the
 * PR, and the agent stay, so on a board that is narrower still the title shrinks again. The bar of the Projects leaves when it would stand
 * under a heading.
 */
export function columnsOf(items: Item[], states: ReadonlyMap<string, AgentState>, tags: ReadonlyMap<string, Token>, shown: readonly ColumnName[], now: number, size: number): Columns {
  const rows = items.flatMap((item) => (item.kind === "create" || item.kind === "issue" || item.kind === "request" ? [cellsOf(item, states.get(item.id), now)] : []));
  const widest = (widths: number[]) => Math.max(0, ...widths);
  const content = (id: ColumnName) => widest(rows.map(({ cells }) => widthOf(cells[id])));
  const natural = (id: ColumnName) => {
    const heading = headings[id];
    const width = content(id);
    return width === 0 ? 0 : Math.max("most" in heading ? Math.min(width, heading.most) : width, heading.name.length);
  };
  type Widths = Pick<Columns, "key" | "mark" | "widths">;
  const full: Widths = {
    key: widest(rows.map(({ key }) => Bun.stringWidth(key))),
    mark: rows.some(({ pending }) => pending) ? widthOf(pendingParts()) : 0,
    widths: new Map(shown.map((id) => [id, natural(id)])),
  };
  const over = (columns: Widths) => fixedWidth(columns) + titleFloor - size;
  /** Narrows a column to at most the width that `to` gives for its width and the cells that do not fit, so a column that does not show stays away. */
  const narrow = (id: ColumnName, to: (width: number, excess: number) => number) => (columns: Widths): Widths => ({
    ...columns,
    widths: new Map([...columns.widths].map(([name, width]) => [name, name === id ? Math.min(width, to(width, over(columns))) : width])),
  });
  const shrink = (id: ColumnName, floor: number) => narrow(id, (width, excess) => Math.max(floor, width - excess));
  const leave = (id: ColumnName) => narrow(id, () => 0);
  const steps: ((columns: Widths) => Widths)[] = [
    shrink("labels", headings.labels.name.length),
    leave("labels"),
    shrink("assignees", headings.assignees.name.length),
    leave("assignees"),
    (columns) => ({ ...columns, mark: Math.min(columns.mark, 1) }),
    narrow("updated", () => Math.max(content("updated"), headings.updated.short.length)),
    leave("estimate"),
    shrink("status", statusFloor),
    leave("updated"),
    leave("status"),
  ];
  const fitted = steps.reduce((columns, step) => (over(columns) <= 0 ? columns : step(columns)), full);
  const projects = items.flatMap((item) => (item.kind === "project" ? [item] : []));
  const title = widest(projects.map((item) => Bun.stringWidth(plain(item.title) + (tags.has(`project:${item.projectId}`) ? draftTag : ""))));
  // Each tail counts the mark of a closed group, so that to close a group does not move the bars.
  const tail = widest(projects.map((item) => widthOf(projectTail({ ...item, open: false }))));
  /** The cells for the title of a Project on a line that ends at `end`. */
  const room = (end: number) => end - 3 - 2 - tail;
  const left = size - 1 - columnsWidth(fitted);
  const bar = title <= room(left) - 2 - barWidth;
  const most = Math.max(room(left), Math.min(projectFloor, room(size - 1)));
  const headed = new Set(columnsWidth(fitted) === 0 ? [] : items.flatMap((item) => (item.kind === "issue" ? [item.repo] : [])));
  return { ...fitted, project: Math.max(1, Math.min(title, most)), bar, headed };
}

/** The columns after the title, each with its gap before it, and with the parts that `partsOf` gives for its width at their side of the column. */
function columnParts(columns: Columns, partsOf: (id: ColumnName, width: number) => Part[]): Part[] {
  return [...columns.widths].flatMap(([id, width]) => {
    if (width === 0) return [];
    const parts = partsOf(id, width);
    const room = Math.max(0, width - widthOf(parts));
    const before = { left: 0, center: Math.floor(room / 2), right: room }[headings[id].align];
    return [{ text: " ".repeat(2 + before) }, ...line(parts, width - before).parts];
  });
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
 * A line of an Issue, a request, or a pending create: its ID, its title, the mark of a pending newest write in its own column after the
 * title, and its cells. The tag of a draft follows the title.
 */
function rowLine({ key, title, pending, cells }: Cells, columns: Columns, size: number, selected: boolean, tag: Token | undefined): Line {
  return line(
    [
      ...marker(selected),
      { text: "    " },
      { text: key.padStart(columns.key), color: "muted" },
      { text: "  " },
      ...titleParts(title, Math.max(1, size - fixedWidth(columns)), selected, tag),
      ...(columns.mark === 0 ? [] : [{ text: "  " }, ...line(pending ? pendingParts() : [], columns.mark).parts]),
      ...columnParts(columns, (id) => cells[id]),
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

/** The bar of a Project: one cell for each tenth of its Issues that are closed. */
function barParts(closed: number, total: number): Part[] {
  const filled = total === 0 ? 0 : Math.round((closed / total) * barWidth);
  return [{ text: "━".repeat(filled), color: "good" }, { text: "━".repeat(barWidth - filled), color: "line" }];
}

/** The mark of a closed group after its counts. */
function closedMark(open: boolean): Part[] {
  return open ? [] : [{ text: " …", color: "faint" }];
}

/** The end of a Project line: the count, and the mark of a closed group. */
function projectTail(item: Extract<Item, { kind: "project" }>): Part[] {
  return [{ text: "  " }, { text: closedText(item), color: "muted" }, ...closedMark(item.open)];
}

function projectLine(item: Extract<Item, { kind: "project" }>, columns: Columns, size: number, selected: boolean, tag: Token | undefined): Line {
  const [title, ...rest] = titleParts(plain(item.title), columns.project, selected, tag);
  return line(
    [
      ...marker(selected),
      { text: "  " },
      { ...title, ...(item.projectId === null ? { color: "muted" as const } : {}) },
      ...rest,
      ...(columns.bar ? [{ text: "  " }, ...barParts(item.closed, item.total)] : []),
      ...projectTail(item),
    ],
    size,
    selected,
  );
}

/**
 * The line of an owner between two rules: its name in the color accent, or `No owner` in the color muted, in the center of the width, so
 * that each owner stands at the same place, then its counts and the mark of a closed owner. The name gives up its width first, so a narrow
 * board keeps the counts, the mark, and at least "──" of each rule.
 */
function ownerLine(item: Extract<Item, { kind: "owner" }>, size: number, selected: boolean): Line {
  const name = plain(ownerName(item.owner));
  const tail: Part[] = [{ text: `  ${ownerCounts(item.repos, item.count)}`, color: "muted" }, ...closedMark(item.open)];
  const start = marker(selected);
  const space = size - 1 - widthOf(start);
  const room = Math.max(1, Math.min(Bun.stringWidth(name), space - 6 - widthOf(tail)));
  const text: Part[] = [{ text: fit(name, room), bold: true, color: item.owner === null ? "muted" : "accent" }, ...tail];
  const rules = Math.max(4, space - 2 - widthOf(text));
  const left = Math.max(2, Math.min(rules - 2, Math.floor((size - room) / 2) - widthOf(start) - 1));
  return line([...start, { text: "─".repeat(left), color: "line" }, { text: " " }, ...text, { text: " " }, { text: "─".repeat(rules - left), color: "line" }], size, selected);
}

/** The line of a Repo: its name and its count, and the headings of the columns when an Issue shows under it. */
function repoLine(item: Extract<Item, { kind: "repo" }>, columns: Columns, size: number, selected: boolean): Line {
  const parts: Part[] = [...marker(selected), { text: plain(item.repo), bold: true }, { text: `  ${counted(item.count, "Issue")}`, color: "muted" }, ...closedMark(item.open)];
  if (!columns.headed.has(item.repo)) return line(parts, size, selected);
  const headingOf = (id: ColumnName, width: number): Part[] => {
    const heading = headings[id];
    return [{ text: "short" in heading && width < heading.name.length ? heading.short : heading.name, underline: true }];
  };
  return line([...line(parts, Math.max(0, size - 1 - columnsWidth(columns))).parts, ...columnParts(columns, headingOf)], size, selected);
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
    case "owner":
      return ownerLine(item, size, selected);
    case "repo":
      return repoLine(item, columns, size, selected);
    case "project":
      return projectLine(item, columns, size, selected, tags.get(`project:${item.projectId}`));
    case "create":
    case "issue":
    case "request":
      return rowLine(cellsOf(item, state, now), columns, size, selected, tags.get(item.id));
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
 * The lines of `rows` that show in a list `height` lines high, and the line `top` that they start from. The list moves from the line
 * `seen` only as far as the line `selected` needs to show. The line of a Repo of `headed`, which has the headings, covers the top line while
 * that is a line under it, so the selected line then needs the line below. A list with room for one line shows the selected line, and no Repo line covers it.
 */
export function shownRows(rows: (Item | undefined)[], headed: ReadonlySet<string>, selected: number, seen: number, height: number): { top: number; shown: (Item | undefined)[] } {
  /** The Repo line that covers the line `at` when it is the top line. */
  const coverOf = (at: number) => {
    const row = rows[at];
    if (height === 1 || row === undefined || row.kind === "owner" || !headed.has(row.repo)) return undefined;
    return rows.slice(0, at).find((above) => above?.kind === "repo" && above.repo === row.repo);
  };
  const highest = coverOf(selected) === undefined ? selected : selected - 1;
  const top = Math.max(0, Math.min(Math.max(seen, selected - height + 1), highest, rows.length - height));
  return { top, shown: rows.slice(top, top + height).map((row, at) => (at === 0 ? (coverOf(top) ?? row) : row)) };
}

/**
 * The lines of the preview of the selected line, on the raised band. An Issue shows its name, then where it is with its URL, then its
 * cells in full words, because the preview has no headings: its phase, its status, its estimate, its PR, each open blocker, its agent with
 * the reason of its state, and the reason of its stage, unless its agent or its blockers say it already, as for a ready or a blocked Issue. A part that is wider than the screen wraps onto the next lines.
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
  if (item.kind === "owner") {
    return [...shown([{ text: plain(ownerName(item.owner)), bold: true }]), ...shown([{ text: `${ownerCounts(item.repos, item.total)} · ${item.closed} closed`, color: "muted" }]), ...shown([])];
  }
  if (item.kind === "repo") {
    return [...shown([{ text: plain(item.repo), bold: true }]), ...shown([{ text: `${counted(item.total, "Issue")} · ${item.closed} closed`, color: "muted" }]), ...shown([])];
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
      ...shown([{ text: `${plain(item.repo)} · ${closedText(item)}`, color: "muted" }]),
      ...shown([{ text: plain(url), color: "faint" }]),
    ];
  }
  const row = item.kind === "issue" ? item.issue : requestRow(item.request);
  const project = projectTitle(work, item.kind === "issue" ? item.issue.project_id : null);
  const link = item.kind === "issue" ? item.issue.url : `a request of agent ${item.request.agent_id}`;
  const pr = prFactOf(row);
  const { stage } = row;
  const facts: Part[][] = [
    ...(row.phase === null ? [] : [phaseParts(row.phase)]),
    ...[statusWord(row), ...(row.estimate === null ? [] : [`estimate ${row.estimate}`])].flatMap((text) => (text === "" ? [] : [[{ text: plain(text) }]])),
    ...(pr === undefined ? [] : [[{ text: pr.words, color: pr.color }]]),
    ...(row.blockers.length === 0 ? [] : [[{ text: `blocked by ${row.blockers.map(plain).join(", ")}` }]]),
    agentFact(row.agent_id, state),
    ...(stage === null || stage.kind === "ready" || (stage.kind === "blocked" && row.blockers.length > 0) ? [] : [[{ text: plain(stage.reason), color: "muted" as const }]]),
  ];
  return [
    ...shown([...(row.key === "" ? [] : [{ text: `${plain(row.key)}  `, color: "muted" as const, bold: true }]), { text: plain(row.title), bold: true }]),
    ...shown([{ text: `${plain(item.repo)} · ${plain(project)} · `, color: "muted" }, { text: plain(link), color: "faint" }]),
    ...shown(facts.flatMap((fact, at) => (at === 0 ? fact : [{ text: " · ", color: "muted" }, ...fact]))),
  ];
}
