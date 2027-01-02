import { addReruns, type MergeWorkflowRun, type WorkflowRerun } from "../../core/sync/rerun.ts";
import type { StoredIssue } from "../../core/sync/values.ts";
import { addCreate, unsetFields } from "../../core/sync/write.ts";
import type { IssueDetail } from "../../core/work.ts";
import { plain } from "../lines.ts";
import type { RunningAgent } from "../pane/lifecycle.ts";
import type { ActionItem, ItemId } from "./action.ts";
import { emptyTitle, newIssueTitle } from "./edit.ts";

/** The one item that represents all failed runs on the merge commit. */
export const lifecycleItemId: ItemId = "lifecycle:0";

/** The names in a sentence, for example "checks, title and release". */
export function listed(words: readonly string[]): string {
  return words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}

/** The name of a workflow without its folder or YAML suffix. */
export function runShortName(workflow: string): string {
  return workflow.slice(workflow.lastIndexOf("/") + 1).replace(/\.ya?ml$/, "");
}

/** The failed runs, their description in QA, and the result of asking to run them again. */
export type MergeFailure = {
  runs: MergeWorkflowRun[];
  base: string;
  sha: string;
  shortSha: string;
  jobs: string;
  sentence: string;
  pending: MergeWorkflowRun[];
};

type Issue = Pick<StoredIssue, "id" | "key" | "tracker" | "source">;

function issueBody({ sentence, runs, sha }: MergeFailure, key: string): string {
  const [only] = runs;
  const links = runs.length === 1 && only !== undefined
    ? `Workflow: ${only.name}\nCommit: ${sha}\nRun: ${only.url}`
    : `Commit: ${sha}\nWorkflows:\n${runs.map((run) => `- ${run.name}: ${run.url}`).join("\n")}`;
  return `${sentence}\n\n${links}\n\nFrom the Lifecycle of ${key}, step QA.`;
}

function actionsOf({ id, key, tracker, source }: Issue, repo: string, failure: MergeFailure): ActionItem {
  const { runs, base, shortSha, jobs, sentence } = failure;
  const targets = runs.map(({ id, attempt }) => ({ id, attempt }));
  return {
    id: lifecycleItemId,
    title: ` ${plain(key)} › Lifecycle › QA `,
    text: sentence,
    proposal: `run the failed ${jobs} again`,
    proposed: {
      label: "Re-run the failed jobs",
      confirm: () => ({
        kind: "confirm",
        title: " Re-run the failed jobs ",
        done: "confirm",
        says: `Lander runs the failed ${jobs} of CI on ${base} at ${shortSha} again, and shows the result here.`,
        ends: () => ({ kind: "action", run: (db, _, now) => ({ kind: "reruns", ids: addReruns(db, id, targets, now) }) }),
      }),
    },
    others: [
      {
        label: "Create an Issue only",
        current: false,
        choose: () => ({
          kind: "text",
          title: newIssueTitle(repo),
          text: `CI on ${base}: the ${jobs} failed at ${shortSha}`,
          done: "create",
          confirms: { label: "Title", says: `Lander creates this Issue in ${tracker === "linear" ? "the Linear team " : ""}${plain(source)}.` },
          ends: (text) => ({
            kind: "action",
            run: (db, repos, now) => ({
              kind: "writes",
              ids: [addCreate(db, repos, { repo, tracker, source }, { ...unsetFields, title: text.trim(), body: issueBody(failure, key) }, now)],
            }),
          }),
          refuse: emptyTitle,
        }),
      },
    ],
  };
}

/** QA offers one action after the agent ends. The item stays selected without actions while a re-run is pending. */
export function rerunItem(stored: Issue, detail: IssueDetail, agent?: RunningAgent): { id: ItemId; failure: MergeFailure; actions: ActionItem | undefined } | undefined {
  const { stage, newest } = detail;
  if (agent !== undefined || detail.ended === undefined || stage?.kind !== "merge-ci" || !stage.failed || newest === null || newest.merge_sha === null) return undefined;
  const failed = newest.merge_runs.filter((run) => run.state === "failed");
  if (failed.length === 0) return undefined;
  const pending = failed.filter(({ rerun }) => rerun?.outcome === null);
  const runs = failed.filter(({ rerun }) => rerun?.outcome !== null);
  const base = newest.base_branch ?? "the base branch";
  const sha = newest.merge_sha;
  const shortSha = sha.slice(0, 7);
  const names = [...new Set((runs.length === 0 ? pending : runs).map((run) => runShortName(run.name)))];
  const jobs = `${listed(names)} ${names.length === 1 ? "job" : "jobs"}`;
  const sentence = `CI failed on ${base} at ${shortSha} after the merge: the ${jobs}.`;
  const failure = { runs, base, sha, shortSha, jobs, sentence, pending };
  return { id: lifecycleItemId, failure, actions: runs.length === 0 ? undefined : actionsOf(stored, detail.repo, failure) };
}

/** The jobs and commit of a re-run in the pending, failed or skipped notice. */
export function rerunNotice(reruns: readonly WorkflowRerun[]): string {
  const names = [...new Set(reruns.map((run) => runShortName(run.workflow)))];
  return `re-run the failed jobs of ${listed(names)} at ${reruns[0]?.commit_sha.slice(0, 7)}`;
}
