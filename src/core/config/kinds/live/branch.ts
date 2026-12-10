import { text } from "../../field.ts";
import { defineKind } from "../../kind.ts";

declare module "../../kind.ts" {
  interface LiveKinds {
    /** Live when the branch contains the commit. */
    branch: { branch: string };
  }
}

export default defineKind("live", "branch", { branch: text('a branch name, for example "develop"') }, { holds: ({ branch }, commit, facts) => facts.contains(branch, commit) });
