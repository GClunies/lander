import { optional, text } from "../../field.ts";
import { defineKind } from "../../kind.ts";

declare module "../../kind.ts" {
  interface QaKinds {
    /** The team prefers the skill for QA. With no skill, it prefers the QA skill of the harness, and with none, no method. */
    skill: { skill: string | undefined };
  }
}

export default defineKind(
  "qa",
  "skill",
  { skill: optional(text('the name of a skill, for example "qa"')) },
  {
    preference: ({ skill }, qaSkill) => {
      const name = skill ?? qaSkill;
      return name === undefined ? undefined : `the skill \`${name}\``;
    },
  },
);
