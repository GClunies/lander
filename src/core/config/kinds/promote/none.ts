import { defineKind } from "../../kind.ts";

declare module "../../kind.ts" {
  interface PromoteKinds {
    /** Lander does nothing. The commit gets to the rung with no promotion, for example with the merge of its PR. */
    none: {};
  }
}

export default defineKind("promote", "none", {});
