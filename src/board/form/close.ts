import { isFinal } from "../../core/stage.ts";
import { automaticClosePrefix, closeChanges } from "../../core/sync/change.ts";
import type { StoredIssue } from "../../core/sync/values.ts";
import type { Write } from "../../core/sync/write.ts";
import type { IssueDetail } from "../../core/work.ts";
import { plain } from "../lines.ts";
import type { ActionItem } from "./action.ts";

function isCloseWrite(write: Write): boolean {
  return (write.field === "state" && write.value === "closed") || (write.field === "status" && write.value.project === null && write.value.name === null);
}

/** The close action or the reason Lander closes the Issue without another confirm. */
export type IssueClose = { close?: ActionItem; closing?: "pending" | "auto" };

/** The stop that disappears when the user confirms the close. */
export function closeItemId(issue: StoredIssue): ActionItem["id"] {
  return `lifecycle:${issue.id}`;
}

/** Who closes a done, open Issue: the user with one confirm, or Lander, with a pending mark once the write exists. */
export function closeOf(issue: StoredIssue, detail: IssueDetail, writes: readonly Write[]): IssueClose {
  if (detail.stage === null || !isFinal(detail.stage) || issue.values.state !== "open") return {};
  if (writes.some((write) => write.outcome === null && isCloseWrite(write))) return { closing: "pending" };
  if (detail.close_issue === "auto") {
    return writes.some((write) => write.source_id.startsWith(automaticClosePrefix)) ? {} : { closing: "auto" };
  }
  const key = plain(issue.key);
  const source = plain(issue.source);
  const says = issue.tracker === "github" ? `Lander closes ${key} as Completed in ${source}.` : `Lander closes ${key} in the first completed status of the Linear team ${source}.`;
  return {
    close: {
      id: closeItemId(issue),
      title: ` ${key} › Lifecycle `,
      text: "",
      proposed: {
        label: "Close the Issue",
        confirm: () => ({ kind: "confirm", title: ` Close ${key} `, says, done: "close", ends: () => ({ kind: "edit", issue, change: closeChanges[issue.tracker] }) }),
      },
      others: [],
    },
  };
}
