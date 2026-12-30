import type { Database } from "bun:sqlite";
import type { AgentRow } from "../core/agent.ts";
import { skipPullRequest } from "../core/review-queue.ts";
import type { RexBlockId } from "../harness/contract.ts";
import type { Launched } from "../telemetry/launch/launch.ts";
import { type Control, agentOf } from "../telemetry/agent.ts";
import { startReview } from "../telemetry/review/agent.ts";
import type { Notice } from "./keys.ts";
import type { Item } from "./tree.ts";

/** What the keys of the review lines need from the board: the lines whose start runs, the start of an agent and the way to its tab, and the close of a Rex tab. */
type Context = {
  db: Database;
  control: () => Control;
  selected: () => Item | undefined;
  starting: () => ReadonlySet<string>;
  setStarting: (ids: ReadonlySet<string>) => void;
  notify: (notice: Notice) => void;
  fail: (error: Error) => void;
  reload: () => void;
  /** Shows a start in place of the keys when its tab opens, and watches its session. */
  started: (text: (id: number) => string) => (launched: Launched) => void;
  goTo: (row: AgentRow) => void;
  close: (block: RexBlockId) => Promise<void>;
};

/**
 * The keys of the review lines: `shift+enter` starts the review of the PR of the review queue, and `s` skips the PR of the queue, or ends
 * a review by hand and closes its tab. A review agent asks the user in its tab for the yes to its draft, so no key gives that yes.
 */
export function boardReviews(context: Context) {
  const { db, notify } = context;
  return {
    /**
     * Starts the review of the PR of the review queue in a new session in a new tab, and closes the tab of the review before it, or goes
     * to the tab of the review agent that runs already, if one runs.
     */
    start(item: Extract<Item, { kind: "review" }>): void {
      if (item.agent !== undefined || context.starting().has(item.id)) return;
      const name = `${item.pr.github_repo}#${item.pr.number}`;
      context.setStarting(new Set([...context.starting(), item.id]));
      notify({ text: `Starting the review of ${name}…`, color: "muted" });
      startReview(context.control(), item.pr, { kind: "queue", close: context.close })
        .then((done) => {
          if (done.kind !== "started") return context.goTo(done.row);
          context.started((agent) => `Agent ${agent} reviews ${name}.`)(done.launched);
        }, context.fail)
        .finally(() => {
          context.setStarting(new Set([...context.starting()].filter((other) => other !== item.id)));
          context.reload();
        });
    },
    /** Skips the PR of the review queue, or ends a review by hand and closes its tab. */
    skip(): void {
      const item = context.selected();
      if (item?.kind === "review" || item?.kind === "hand") {
        const name = `${item.pr.github_repo}#${item.pr.number}`;
        skipPullRequest(db, item.pr, Date.now());
        if (item.kind === "hand") context.close(agentOf(item.agent).block).catch(context.fail);
        notify({ text: item.kind === "hand" ? `Ended the review of ${name}.` : `Skipped ${name}. It goes to the end of the review queue.`, color: "muted" });
      }
      context.reload();
    },
  };
}
