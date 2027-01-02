import type { Database } from "bun:sqlite";
import type { Config } from "../../core/config/load.ts";
import { createFollowUp, dismissFollowUp, type FollowUp, readFollowUps } from "../../core/sync/follow-up.ts";
import { readIssueValues, type StoredIssue } from "../../core/sync/values.ts";
import { readIssueDetail } from "../../core/work.ts";
import { broken, fit, type Line, line, outcomeParts, type Part, plain, widthOf, wrapParts } from "../lines.ts";
import { type ActionItem, actionLines, type ItemId } from "./action.ts";
import { emptyTitle, newIssueTitle } from "./edit.ts";

/** The ID of the follow-up in the detail pane. */
export function followUpId({ id }: FollowUp): ItemId {
  return `follow-up:${id}`;
}

/** The actions of a follow-up of the Issue in the Repo named `repo`, the create of its Issue first, or undefined for one that the user used. */
export function followUpItem(followUp: FollowUp, { key, tracker, source }: StoredIssue, repo: string): ActionItem | undefined {
  const { id, title, body, result } = followUp;
  if (result.kind !== "open") return undefined;
  return {
    id: followUpId(followUp),
    title: ` ${plain(key)} › Follow-up `,
    text: body,
    proposal: `create an Issue, "${title}"`,
    proposed: {
      label: "Create the Issue",
      confirm: () => ({
        kind: "text",
        title: newIssueTitle(repo),
        text: title,
        done: "create",
        confirms: { label: "Title", says: `Lander creates this Issue in ${tracker === "linear" ? "the Linear team " : ""}${plain(source)}.` },
        ends: (text) => ({ kind: "action", run: (db, repos, now) => [createFollowUp(db, repos, id, { repo, tracker, source }, text, now)] }),
        refuse: emptyTitle,
      }),
    },
    others: [
      {
        label: "Dismiss",
        current: false,
        choose: () => ({
          kind: "action",
          run: (db, _, now) => {
            dismissFollowUp(db, id, now);
            return [];
          },
        }),
      },
    ],
  };
}

/** The items of the detail pane of the Issue, from the top, each with its actions, which a follow-up that the user used has not. */
export function paneItems(db: Database, config: Config, issueId: number): { id: ItemId; actions: ActionItem | undefined }[] {
  const issue = readIssueValues(db, issueId);
  const { repo } = readIssueDetail(db, config, issueId);
  return readFollowUps(db, issueId).map((followUp) => ({ id: followUpId(followUp), actions: followUpItem(followUp, issue, repo) }));
}

/** What became of a follow-up that the user used, for example `→ #57`. */
function resultParts(result: Exclude<FollowUp["result"], { kind: "open" }>): Part[] {
  switch (result.kind) {
    case "pending":
      return outcomeParts("pending");
    case "created":
      return [{ text: "→ ", color: "muted" }, { text: plain(result.key), color: "accent", href: result.url }];
    case "dismissed":
      return [{ text: "dismissed", color: "faint" }];
  }
}

/**
 * The lines of a follow-up, `size` cells wide: what is open, the reason of a create that failed, and its actions. One that the user used has
 * one line, with its text cut to leave room for its result.
 */
export function followUpLines(followUp: FollowUp, item: ActionItem | undefined, selected: boolean, size: number): Line[] {
  const { body, result } = followUp;
  const lead: Part[] = [selected ? { text: "› ", color: "accent", bold: true } : { text: "  " }, { text: "· ", color: "faint" }];
  if (item === undefined || result.kind !== "open") {
    const end: Part[] = result.kind === "open" ? [] : [{ text: "  " }, ...resultParts(result)];
    const room = size - widthOf(lead) - widthOf(end) - 1;
    const text = plain(body);
    return [line([...lead, { text: Bun.stringWidth(text) > room ? fit(text, room) : text, color: "muted" }, ...end], size, selected)];
  }
  const under = (parts: Part[]) => line([{ text: " ".repeat(widthOf(lead)) }, ...parts], size, selected);
  const failure = result.failure === null ? [] : wrapParts([...outcomeParts("failed"), { text: `  ${plain(result.failure)}`, color: "muted" }], size - widthOf(lead) - 1);
  const [first = "", ...more] = broken(body, size - widthOf(lead) - 1);
  return [line([...lead, { text: first }], size, selected), ...more.map((text) => under([{ text }])), ...failure.map(under), ...actionLines(item, selected, size)];
}
