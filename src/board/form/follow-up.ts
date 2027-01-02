import type { Database } from "bun:sqlite";
import type { Config } from "../../core/config/load.ts";
import { createFollowUp, dismissFollowUp, type FollowUp, readFollowUps } from "../../core/sync/follow-up.ts";
import { readIssueValues, type StoredIssue } from "../../core/sync/values.ts";
import { readWrites } from "../../core/sync/write.ts";
import { readIssueDetail } from "../../core/work.ts";
import { broken, fit, type Line, line, outcomeParts, type Part, plain, widthOf, wrapParts } from "../lines.ts";
import { type ActionItem, actionLines, type ItemId } from "./action.ts";
import { closeOf } from "./close.ts";
import { type Choice, emptyTitle, newIssueTitle, type Step } from "./edit.ts";
import { rerunItem } from "./rerun.ts";

/** Follow-up IDs waiting for their create or starting an agent, and the reasons for failed starts in this board run. */
export type FollowUpLive = { waiting: ReadonlySet<number>; starting: ReadonlySet<number>; failures: ReadonlyMap<number, string> };
export const emptyFollowUpLive: FollowUpLive = { waiting: new Set(), starting: new Set(), failures: new Map() };

/** The ID of the follow-up in the detail pane. */
export function followUpId({ id }: FollowUp): ItemId {
  return `follow-up:${id}`;
}

/** The actions of an open follow-up, with the proposal of the agent first, or undefined after the user acted on it. */
export function followUpItem(followUp: FollowUp, { key, tracker, source }: StoredIssue, repo: string): ActionItem | undefined {
  const { id, title, body, result } = followUp;
  if (result.kind !== "open") return undefined;
  const where = `${tracker === "linear" ? "the Linear team " : ""}${plain(source)}`;
  const confirm = (startAgent: boolean): Step => ({
    kind: "text",
    title: newIssueTitle(repo),
    text: title,
    done: startAgent ? "create and start" : "create",
    confirms: { label: "Title", says: `Lander creates this Issue in ${where}${startAgent ? ", then starts an agent on it" : ""}.` },
    ends: (text) => ({
      kind: "action",
      run: (db, repos, now) => {
        const writeId = createFollowUp(db, repos, id, { repo, tracker, source }, text, now, startAgent);
        return { kind: "writes", ids: [writeId], ...(startAgent ? { start: { writeId, followUpId: id } } : {}) };
      },
    }),
    refuse: emptyTitle,
  });
  const dismiss: Choice = {
    label: "Dismiss",
    current: false,
    choose: () => ({
      kind: "action",
      run: (db, _, now) => {
        dismissFollowUp(db, id, now);
        return { kind: "writes", ids: [] };
      },
    }),
  };
  const start = followUp.action === "start";
  const both = "Create an Issue and start an agent";
  const only = "Create an Issue only";
  return {
    id: followUpId(followUp),
    title: ` ${plain(key)} › Follow-up `,
    text: body,
    proposal: `${start ? "start an agent on a new Issue" : "create an Issue"}, "${title}"`,
    proposed: { label: start ? "Start an agent" : "Create the Issue", menuLabel: start ? both : only, confirm: () => confirm(start) },
    others: [{ label: start ? only : both, current: false, choose: () => confirm(!start) }, dismiss],
  };
}

/** The items of the detail pane of the Issue, from the top, each with its actions, which a follow-up that the user used has not. */
export function paneItems(db: Database, config: Config, issueId: number): { id: ItemId; actions: ActionItem | undefined }[] {
  const issue = readIssueValues(db, issueId);
  const detail = readIssueDetail(db, config, issueId);
  const rerun = rerunItem(issue, detail);
  const { close } = closeOf(issue, detail, readWrites(db, { issue: issueId }));
  const items = readFollowUps(db, issueId).map((followUp) => ({ id: followUpId(followUp), actions: followUpItem(followUp, issue, detail.repo) }));
  if (close !== undefined) items.unshift({ id: close.id, actions: close });
  if (rerun !== undefined) items.unshift(rerun);
  return items;
}

/** What became of a follow-up that the user used, for example `→ #57`. */
function resultParts({ id, result }: FollowUp, live: FollowUpLive): { parts: Part[]; failure?: string } {
  switch (result.kind) {
    case "open":
      return { parts: [] };
    case "pending": {
      const parts = outcomeParts("pending");
      if (live.waiting.has(id)) parts.push({ text: ", agent starts", color: "muted", whole: true });
      return { parts };
    }
    case "created": {
      const parts: Part[] = [{ text: "→ ", color: "muted" }, { text: plain(result.key), color: "accent", href: result.url }];
      if (!result.startAgent || result.hasAgent) return { parts };
      const failure = live.failures.get(id);
      if (live.starting.has(id)) parts.push({ text: "  " }, { text: "◌", color: "accent", whole: true }, { text: " starting", color: "muted", whole: true });
      else if (failure !== undefined) return { parts, failure };
      else parts.push({ text: "  no agent", color: "muted", whole: true });
      return { parts };
    }
    case "dismissed":
      return { parts: [{ text: "dismissed", color: "faint" }] };
  }
}

/**
 * The lines of a follow-up, `size` cells wide: what is open, the reason of a create that failed, and its actions. One that the user used has
 * its text cut to leave room for its result, with the reason of a failed start below it.
 */
export function followUpLines(followUp: FollowUp, item: ActionItem | undefined, selected: boolean, size: number, live: FollowUpLive = emptyFollowUpLive): Line[] {
  const { body, result } = followUp;
  const lead: Part[] = [selected ? { text: "› ", color: "accent", bold: true } : { text: "  " }, { text: "· ", color: "faint" }];
  const under = (parts: Part[]) => line([{ text: " ".repeat(widthOf(lead)) }, ...parts], size, selected);
  const width = size - widthOf(lead) - 1;
  const failed = (reason: string | null | undefined) => reason == null ? [] : wrapParts([...outcomeParts("failed"), { text: `  ${plain(reason)}`, color: "muted" }], width).map(under);
  if (item === undefined || result.kind !== "open") {
    const { parts, failure } = resultParts(followUp, live);
    const end = parts.length === 0 ? [] : [{ text: "  " }, ...parts];
    const room = width - widthOf(end);
    const text = plain(body);
    return [line([...lead, { text: Bun.stringWidth(text) > room ? fit(text, room) : text, color: "muted" }, ...end], size, selected), ...failed(failure)];
  }
  const [first = "", ...more] = broken(body, width);
  return [line([...lead, { text: first }], size, selected), ...more.map((text) => under([{ text }])), ...failed(result.failure), ...actionLines(item, selected, size)];
}
