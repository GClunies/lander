import { text } from "../../field.ts";
import { defineKind } from "../../kind.ts";

declare module "../../kind.ts" {
  interface PromoteKinds {
    /** The mission starts the workflow. */
    workflow: { workflow: string };
  }
}

export default defineKind("promote", "workflow", { workflow: text('the file name of a workflow, for example "promote.yml"') }, { preference: ({ workflow }) => `a run of the workflow \`${workflow}\`` });
