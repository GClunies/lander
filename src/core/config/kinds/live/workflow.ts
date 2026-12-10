import { text } from "../../field.ts";
import { defineKind } from "../../kind.ts";

declare module "../../kind.ts" {
  interface LiveKinds {
    /** Live when a run of the workflow on the branch passed, and the run contains the commit. */
    workflow: { workflow: string; branch: string };
  }
}

export default defineKind("live", "workflow", {
  workflow: text('the file name of a workflow, for example "deploy.yml"'),
  branch: text('a branch name, for example "develop"'),
});
