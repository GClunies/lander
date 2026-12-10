import { text } from "../../field.ts";
import { defineKind } from "../../kind.ts";

declare module "../../kind.ts" {
  interface PromoteKinds {
    /** A promotion PR from the branch `from` to the branch `to`. */
    pull_request: { from: string; to: string };
  }
}

export default defineKind("promote", "pull_request", {
  from: text('a branch name, for example "develop"'),
  to: text('a branch name, for example "main"'),
});
