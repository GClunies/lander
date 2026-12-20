import type { Database } from "bun:sqlite";
import type { Config } from "../core/config/load.ts";
import { answerMerge, type MergeAnswer, mergeQuestion } from "../core/merge.ts";
import type { Stage } from "../core/stage.ts";
import type { Answer, Mode, Notice, Pane } from "./keys.ts";

/** What the key `m` needs from the board. */
type Context = { db: Database; config: () => Config; setMode: (mode: Mode) => void; notify: (notice: Notice) => void; reload: () => void };

/**
 * Asks over the pane `under` whether the mergeable PR of the stage auto-merges, when its Repo asks. A yes lets telemetry tell the agent,
 * and a no leaves the merge to the user on GitHub. Each other key closes the question with no answer, so the line asks again. A stage
 * that waits for no answer gives a notice, and so does an answer to a PR that has an answer already or that Lander no longer has.
 */
export function askMerge(context: Context, stage: Stage | undefined, under: Pane): void {
  const { db, notify } = context;
  const question = stage === undefined ? undefined : mergeQuestion(db, context.config(), stage);
  if (question === undefined) {
    notify({ text: "The selected line waits for no answer to merge.", color: "muted" });
    return;
  }
  const { number, github_repo } = question;
  const answer = (said: MergeAnswer, notice: Notice) => () => {
    const written = answerMerge(db, question, said, Date.now());
    notify(written ? notice : { text: `PR ${number} waits for no answer now.`, color: "muted" });
    context.reload();
  };
  const answers: Answer[] = [
    { key: "y", label: "yes", does: answer("yes", { text: `You said yes to the merge of PR ${number}.` }) },
    { key: "n", label: "no", does: answer("no", { text: `You merge PR ${number} on GitHub.`, color: "muted" }) },
  ];
  context.setMode({ kind: "question", under, text: `Auto-merge PR ${number} of ${github_repo}?`, answers, other: "later" });
}
