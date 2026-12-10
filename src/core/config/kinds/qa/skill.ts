import { optional, text } from "../../field.ts";
import { defineKind } from "../../kind.ts";

declare module "../../kind.ts" {
  interface QaKinds {
    /** The mission gets the skill for the QA. With no skill, it gets the QA skill of the harness, or a generic direction. */
    skill: { skill: string | undefined };
  }
}

export default defineKind("qa", "skill", { skill: optional(text('the name of a skill, for example "qa"')) });
