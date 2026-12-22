import type { Database } from "bun:sqlite";
import type { AgentRow } from "../core/agent.ts";
import { endProjectReview, skipProjectReview } from "../core/project.ts";
import { skipPullRequest } from "../core/review-queue.ts";
import type { RexBlockId } from "../harness/contract.ts";
import type { Launched } from "../telemetry/launch.ts";
import { type Contact, type Control, agentOf, permits } from "../telemetry/agent.ts";
import { giveYes, type ReviewStart, startReview } from "../telemetry/review/agent.ts";
import { startProjectReview } from "../telemetry/review/project.ts";
import type { Notice } from "./keys.ts";
import { type Item, projectReviewLine } from "./tree.ts";

/** What the keys of the review lines need from the board: the lines whose start runs, the start of an agent and the way to its tab, and the close of a Rex tab. */
type Context = {
  db: Database;
  control: () => Control;
  selected: () => Item | undefined;
  contacts: () => ReadonlyMap<number, Contact>;
  starting: () => ReadonlySet<string>;
  setStarting: (ids: ReadonlySet<string>) => void;
  notify: (notice: Notice) => void;
  fail: (error: Error) => void;
  reload: () => void;
  /** Shows a start in place of the keys when its tab opens, and watches its session. */
  started: (text: (id: number) => string) => (launched: Launched) => void;
  /** Selects the line `to` when the line `from` is selected. */
  moveSelection: (from: string, to: string) => void;
  goTo: (row: AgentRow) => void;
  close: (block: RexBlockId) => Promise<void>;
};

/** The name of the Project review of a line in a notice, for example "the Project Billing in data". */
function projectName(item: Extract<Item, { kind: "project-offer" | "project-review" }>): string {
  return `the Project ${item.review.project.title} in ${item.repo}`;
}

/**
 * The keys of the review lines: `shift+enter` starts the review of the PR of the review queue, or an offered Project review, `s` skips
 * the PR of the queue or an offered Project review, or ends a review by hand or a Project review and closes its tab, and `y` gives the
 * yes to the draft review of a PR.
 */
export function boardReviews(context: Context) {
  const { db, notify } = context;
  /**
   * Runs the start of a review of the line `id`, shows it, and goes to the tab of the review agent that runs already, if one runs. When a
   * start gives the review the new line `lineOf` of its agent, the selection moves with it.
   */
  const run = (id: string, name: string, start: () => Promise<ReviewStart>, lineOf?: (agent: number) => string) => {
    if (context.starting().has(id)) return;
    context.setStarting(new Set([...context.starting(), id]));
    notify({ text: `Starting the review of ${name}…`, color: "muted" });
    start()
      .then((done) => {
        if (done.kind !== "started") return context.goTo(done.row);
        if (lineOf !== undefined) context.moveSelection(id, lineOf(done.launched.id));
        context.started((agent) => `Agent ${agent} reviews ${name}.`)(done.launched);
      }, context.fail)
      .finally(() => {
        context.setStarting(new Set([...context.starting()].filter((other) => other !== id)));
        context.reload();
      });
  };
  return {
    /** Starts the review of the PR of the review queue in a new session in a new tab, and closes the tab of the review before it, or starts the offered Project review. */
    start(item: Extract<Item, { kind: "review" | "project-offer" }>): void {
      if (item.kind === "project-offer") return run(item.id, projectName(item), () => startProjectReview(context.control(), item.review), projectReviewLine);
      if (item.agent !== undefined) return;
      run(item.id, `${item.pr.github_repo}#${item.pr.number}`, () => startReview(context.control(), item.pr, { kind: "queue", close: context.close }));
    },
    /** Skips the PR of the review queue or the offered Project review, or ends a review by hand or a Project review and closes its tab. */
    skip(): void {
      const item = context.selected();
      if (item?.kind === "project-offer" || item?.kind === "project-review") {
        if (item.kind === "project-offer") skipProjectReview(db, item.review, Date.now());
        else {
          endProjectReview(db, item.agent.id, Date.now());
          context.close(agentOf(item.agent).block).catch(context.fail);
        }
        notify({ text: item.kind === "project-offer" ? `Skipped the review of ${projectName(item)} until a later merge.` : `Ended the review of ${projectName(item)}.`, color: "muted" });
      } else if (item?.kind === "review" || item?.kind === "hand") {
        const name = `${item.pr.github_repo}#${item.pr.number}`;
        skipPullRequest(db, item.pr, Date.now());
        if (item.kind === "hand") context.close(agentOf(item.agent).block).catch(context.fail);
        notify({ text: item.kind === "hand" ? `Ended the review of ${name}.` : `Skipped ${name}. It goes to the end of the review queue.`, color: "muted" });
      }
      context.reload();
    },
    /** Gives the yes of the user to the draft review, while the review agent works or is idle, so the agent posts it. */
    approveDraft(): void {
      const item = context.selected();
      if ((item?.kind !== "review" && item?.kind !== "hand") || item.agent === undefined) return;
      const name = `${item.pr.github_repo}#${item.pr.number}`;
      if (!permits(context.contacts().get(item.agent.id))) {
        notify({ text: "Lander gives the yes only while the review agent works or is idle. Press t to go to its tab.", color: "bad" });
        return;
      }
      giveYes(context.control(), item.pr, item.agent).then(
        (given) => notify({ text: given ? `The review agent posts the review of ${name}.` : `post_review is "auto", so the review agent posts the review of ${name} by itself.` }),
        context.fail,
      );
    },
  };
}
