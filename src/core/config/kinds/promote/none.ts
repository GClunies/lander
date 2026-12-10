import { defineKind } from "../../kind.ts";

declare module "../../kind.ts" {
  interface PromoteKinds {
    /** No promotion. The commit gets to the rung with the merge of its PR, or in another way that Lander does not see. */
    none: {};
  }
}

export default defineKind("promote", "none", {}, { preference: () => undefined });
