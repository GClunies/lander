import type { Stage } from "../core/stage.ts";
import { type CreateWrite, trackerWords } from "../core/sync/write.ts";
import type { IssueWork, Work } from "../core/work.ts";
import type { Contact } from "../telemetry/agent.ts";
import { addsToStage, ago, contactOf, contactParts, contactText, contactWord, createOutcome, fit, type Line, line, outcomeParts, type Part, plain, stageParts, stageWord, widthOf, wrapParts, writeParts } from "./lines.ts";
import { type Item, projectTitle, type Row, requestRow } from "./tree.ts";

/**
 * The width of each column of the list. A column of width 0 does not show: the reason column on a narrow screen, the column of the mark
 * of a write with no such mark, and the status column with no agent. `project` is the width of the titles of the Project lines, and
 * `plan` the width of the status of their plan agents.
 */
type Columns = { key: number; mark: number; stage: number; reason: number; contact: number; project: number; plan: number };

/** The outcomes of a write that a line marks. */
const marked = ["pending", "skipped", "failed"] as const satisfies NonNullable<IssueWork["write"]>[];
/** The width of the column of the mark of a write: the widest mark, so that each glyph lines up. */
const markWidth = Math.max(...marked.map((outcome) => widthOf(writeParts(outcome))));



const ageWidth = 3;
/** To keep the title at least this wide, the reason column drops and then the status column narrows. The reason column shows only when its share of the room is at least its own least width. */
const least = { title: 28, reason: 12 };
/** The reason column takes at most this share of the room of the title and the reason, so that the title stays the widest column. */
const reasonShare = 0.4;
/** The cells of the bar of a Project line. */
const barWidth = 10;
/** The width of a Project line before its tail, apart from its title: the margin, the marker, the indent, the gap, and the bar. */
const projectFixed = 3 + 2 + 2 + barWidth;

function rowOf(item: Item): Row | undefined {
  if (item.kind === "issue") return item.issue;
  return item.kind === "request" ? requestRow(item.request) : undefined;
}

/** The reason that a row shows: none when the reason only repeats the stage. */
function shownReason(stage: Stage): string {
  return addsToStage(stage) ? plain(stage.reason) : "";
}

function doneText({ done, total }: { done: number; total: number }): string {
  return `${done}/${total} done`;
}

/**
 * The width of each column, from the lines of the list. The reason column takes a share of the room of the title, and a narrow screen
 * drops it first. Then the status column narrows to the glyph and the word of each status. The titles of the Projects are cut so that
 * the bar and the tail of each Project fit, after the status of each plan agent narrows to its glyph and its word.
 */
export function columnsOf(items: Item[], contacts: ReadonlyMap<number, Contact>, size: number): Columns {
  const rows = items.flatMap((item) => rowOf(item) ?? []);
  const known = items.flatMap((item) => (rowOf(item) === undefined ? [] : (contactOf(item, contacts) ?? [])));
  const projects = items.flatMap((item) => (item.kind === "project" ? [item] : []));
  const widest = (texts: string[]) => Math.max(0, ...texts.map((text) => Bun.stringWidth(text)));
  const plans = projects.flatMap((item) => (item.plan === null ? [] : (contactOf(item, contacts) ?? [])));
  const titles = widest(projects.map((item) => plain(item.title)));
  // Each tail counts the mark of a closed group, so that to close a group does not move the bars.
  const titleRoom = (plan: number) => size - projectFixed - Math.max(0, ...projects.map((item) => widthOf(projectTail({ ...item, open: false }, contactOf(item, contacts), plan))));
  const full = widest(plans.map(contactText));
  const plan = titleRoom(full) >= Math.min(titles, least.title) ? full : widest(plans.map(contactWord));
  const marks = items.some((item) => item.kind === "create") || rows.some((row) => writeParts(row.write).length > 0);
  const columns = {
    key: widest(rows.map((row) => plain(row.key))),
    mark: marks ? markWidth : 0,
    stage: 2 + widest(rows.map((row) => stageWord(row.stage))),
    reason: 0,
    contact: widest(known.map(contactText)),
    project: Math.max(1, Math.min(titles, titleRoom(plan))),
    plan,
  };
  const room = size - fixedWidth(columns) - 2;
  const share = Math.floor(room * reasonShare);
  const reason = Math.min(share, widest(rows.map((row) => shownReason(row.stage))));
  if (reason > 0 && share >= least.reason && room - reason >= least.title) return { ...columns, reason };
  const short = Math.max(0, least.title - (size - fixedWidth(columns)));
  return { ...columns, contact: Math.max(widest(known.map(contactWord)), columns.contact - short) };
}

/** The width of a line of an Issue apart from its title: the margins, the marker, the ID, the mark of a write, the stage, the reason, the status, and the age. */
function fixedWidth({ key, mark, stage, reason, contact }: Columns): number {
  const optional = (width: number) => (width === 0 ? 0 : 2 + width);
  return 3 + 4 + key + 2 + optional(mark) + 2 + stage + optional(reason) + optional(contact) + 2 + ageWidth + 1;
}

/** The column of the mark of a write, with its gap before it, or nothing when the list has no mark. */
function markColumn(mark: Part[], columns: Columns): Part[] {
  return columns.mark === 0 ? [] : [{ text: "  " }, ...line(mark, columns.mark).parts];
}

/** The start of a line of the list: the margin and the marker of the selected line. */
function marker(selected: boolean): Part[] {
  return [{ text: " " }, selected ? { text: "›", color: "accent", bold: true } : { text: " " }, { text: " " }];
}

/** A line of an Issue or a request. The mark of a write that is pending, skipped, or failed has its own column after the title. */
function rowLine(row: Row, contact: Contact | undefined, columns: Columns, now: number, size: number, selected: boolean): Line {
  const title = size - fixedWidth(columns);
  const reason = columns.reason === 0 ? [] : [{ text: "  " }, { text: fit(shownReason(row.stage), columns.reason), color: "muted" as const }];
  const status = columns.contact === 0 ? [] : [{ text: "  " }, ...line(contact === undefined ? [] : contactParts(contact, columns.contact), columns.contact).parts];
  return line(
    [
      ...marker(selected),
      { text: "    " },
      { text: plain(row.key).padStart(columns.key), color: "muted" },
      { text: "  " },
      { text: fit(plain(row.title), Math.max(1, title)), bold: selected },
      ...markColumn(writeParts(row.write), columns),
      { text: "  " },
      ...line(stageParts(row.stage), columns.stage).parts,
      ...reason,
      ...status,
      { text: `  ${ago(row.changed_at, now).padStart(ageWidth)}`, color: "faint" },
    ],
    size,
    selected,
  );
}

/** A line of a create of an Issue that links to no Issue yet: its title, the mark of its outcome, `new` in the stage column, its source, and its age. */
function createLine(write: CreateWrite, columns: Columns, now: number, size: number, selected: boolean): Line {
  const title = size - fixedWidth(columns);
  return line(
    [
      ...marker(selected),
      { text: `    ${" ".repeat(columns.key)}  ` },
      { text: fit(plain(write.value.title), Math.max(1, title)), bold: selected },
      ...markColumn(writeParts(createOutcome(write)), columns),
      { text: "  " },
      { text: fit("+ new", columns.stage), color: "muted" },
      ...(columns.reason === 0 ? [] : [{ text: "  " }, { text: fit(plain(write.source), columns.reason), color: "muted" as const }]),
      ...(columns.contact === 0 ? [] : [{ text: `  ${" ".repeat(columns.contact)}` }]),
      { text: `  ${ago(write.settled_at ?? write.made_at, now).padStart(ageWidth)}`, color: "faint" },
    ],
    size,
    selected,
  );
}

/** The line of the review queue, with the count of its PRs, or of a review by hand: then the PR, its title, its author, and the status of its review agent. */
function reviewLine(item: Extract<Item, { kind: "review" | "hand" }>, contact: Contact | undefined, size: number, selected: boolean): Line {
  const head: Part[] = [{ text: "◇", color: "accent" }, { text: item.kind === "review" ? " Review queue" : " Review" }, ...(item.kind === "review" ? [{ text: ` ${item.count}`, color: "muted" as const }] : [])];
  const pr: Part[] = [{ text: "  " }, { text: `${plain(item.pr.github_repo)}#${item.pr.number}`, color: "muted" }, { text: "  " }];
  const tail: Part[] = [{ text: "  " }, { text: plain(item.pr.author), color: "muted" }, ...(contact === undefined ? [] : [{ text: "  " }, ...contactParts(contact)])];
  const title = size - 4 - widthOf([...head, ...pr, ...tail]);
  return line([...marker(selected), ...head, ...pr, { text: fit(plain(item.pr.title), Math.max(1, Math.min(title, Bun.stringWidth(plain(item.pr.title))))), bold: selected }, ...tail], size, selected);
}

/** The bar of a Project: one cell for each tenth of its Issues that are done. */
function bar(done: number, total: number): Part[] {
  const filled = total === 0 ? 0 : Math.round((done / total) * barWidth);
  return [{ text: "━".repeat(filled), color: "good" }, { text: "━".repeat(barWidth - filled), color: "line" }];
}

/** The parts of a Project line after its bar: the count, the plan agent with its status at most `width` wide, and the mark of a closed group. */
function projectTail(item: Extract<Item, { kind: "project" }>, contact: Contact | undefined, width: number): Part[] {
  const status = contact === undefined ? [] : [{ text: "  " }, ...contactParts(contact, width)];
  const plan = item.plan === null ? [] : [{ text: " · planning", color: "muted" as const }, ...status];
  return [{ text: "  " }, { text: doneText(item), color: "muted" }, ...plan, ...(item.open ? [] : [{ text: " …", color: "faint" as const }])];
}

function projectLine(item: Extract<Item, { kind: "project" }>, contact: Contact | undefined, columns: Columns, size: number, selected: boolean): Line {
  return line(
    [
      ...marker(selected),
      { text: "  " },
      { text: fit(plain(item.title), columns.project), ...(item.projectId === null ? { color: "muted" as const } : {}), bold: selected },
      { text: "  " },
      ...bar(item.done, item.total),
      ...projectTail(item, contact, columns.plan),
    ],
    size,
    selected,
  );
}

function repoLine(item: Extract<Item, { kind: "repo" }>, size: number, selected: boolean): Line {
  const head: Part[] = [
    ...marker(selected),
    { text: plain(item.repo), bold: true },
    { text: `  ${item.count} ${item.count === 1 ? "Issue" : "Issues"}`, color: "muted" },
    ...(item.open ? [] : [{ text: " …", color: "faint" as const }]),
    { text: "  " },
  ];
  return line([...head, { text: "─".repeat(Math.max(0, size - 1 - widthOf(head))), color: "line" }], size, selected);
}

export function itemLine(item: Item, contacts: ReadonlyMap<number, Contact>, columns: Columns, now: number, size: number, selected: boolean): Line {
  switch (item.kind) {
    case "review":
    case "hand":
      return reviewLine(item, contactOf(item, contacts), size, selected);
    case "repo":
      return repoLine(item, size, selected);
    case "create":
      return createLine(item.write, columns, now, size, selected);
    case "project":
      return projectLine(item, contactOf(item, contacts), columns, size, selected);
    case "issue":
      return rowLine(item.issue, contactOf(item, contacts), columns, now, size, selected);
    case "request":
      return rowLine(requestRow(item.request), contactOf(item, contacts), columns, now, size, selected);
  }
}

/** The lines of the list in order, with a blank line before each Repo that has a line above it. A blank line is not a line that the user can select. */
export function spaced(items: Item[]): (Item | undefined)[] {
  return items.flatMap((item, at) => (item.kind === "repo" && at > 0 ? [undefined, item] : [item]));
}

/**
 * The lines of the preview of the selected line, on the raised band: its name, where it is with its stage, the status of its agent, and
 * the whole reason of the stage, and its URL. A part that is wider than the screen wraps onto the next lines.
 */
export function previewLines(item: Item, work: Work, contacts: ReadonlyMap<number, Contact>, size: number): Line[] {
  const contact = contactOf(item, contacts);
  const status: Part[] = contact === undefined ? [] : [{ text: " · ", color: "muted" }, ...contactParts(contact)];
  const shown = (parts: Part[]) => wrapParts(parts, size - 3).map((wrapped) => line([{ text: "   " }, ...wrapped], size, true));
  if (item.kind === "review" || item.kind === "hand") {
    const where = item.kind === "review" ? `review queue · ${item.count} ${item.count === 1 ? "PR" : "PRs"}` : "review by hand";
    return [
      ...shown([{ text: `${plain(item.pr.github_repo)}#${item.pr.number}`, color: "muted", bold: true }, { text: `  ${plain(item.pr.title)}`, bold: true }]),
      ...shown([{ text: `${where} · by ${plain(item.pr.author)}`, color: "muted" }, ...status]),
      ...shown([{ text: plain(item.pr.url), color: "faint" }]),
    ];
  }
  if (item.kind === "repo") {
    return [...shown([{ text: plain(item.repo), bold: true }]), ...shown([{ text: `${item.count} ${item.count === 1 ? "Issue" : "Issues"} · ${item.done} done`, color: "muted" }]), ...shown([])];
  }
  if (item.kind === "create") {
    const { write } = item;
    const [glyph, word] = outcomeParts(createOutcome(write));
    const reason = write.reason ?? "Telemetry sends it, and the line becomes the Issue when GitHub or Linear shows it.";
    return [
      ...shown([{ text: "new  ", color: "muted", bold: true }, { text: plain(write.value.title), bold: true }]),
      ...shown([{ text: `${plain(item.repo)} · ${trackerWords[write.tracker]} ${plain(write.source)} · `, color: "muted" }, glyph, word]),
      ...shown([{ text: plain(reason), color: write.reason === null ? "faint" : "muted" }]),
    ];
  }
  if (item.kind === "project") {
    const url = work.projects.find((project) => project.id === item.projectId)?.url ?? "";
    const plan: Part[] = item.plan === null ? [] : [{ text: " · planning", color: "muted" }, ...status];
    return [
      ...shown([{ text: plain(item.title), bold: true }]),
      ...shown([{ text: `${plain(item.repo)} · ${doneText(item)}`, color: "muted" }, ...plan]),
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
