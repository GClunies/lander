import { optional, text } from "../../field.ts";
import { defineKind } from "../../kind.ts";

declare module "../../kind.ts" {
  interface QaKinds {
    /** The QA probe loads the skill. With no skill, it loads the QA skill of the harness, or it gets a generic direction. */
    skill: { skill: string | undefined };
  }
}

export default defineKind("qa", "skill", { skill: optional(text('the name of a skill, for example "qa"')) });
