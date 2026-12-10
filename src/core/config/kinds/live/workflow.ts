import { text } from "../../field.ts";
import { defineKind } from "../../kind.ts";

declare module "../../kind.ts" {
  interface LiveKinds {
    /** Live when the newest run of the workflow on the branch that passed contains the commit. */
    workflow: { workflow: string; branch: string };
  }
}

export default defineKind(
  "live",
  "workflow",
  {
    workflow: text('the file name of a workflow, for example "deploy.yml"'),
    branch: text('a branch name, for example "develop"'),
  },
  {
    async holds({ workflow, branch }, commit, facts) {
      const passed = await facts.passedRun(workflow, branch);
      return passed !== undefined && facts.contains(passed, commit);
    },
  },
);
