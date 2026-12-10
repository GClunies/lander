import { text } from "../../field.ts";
import { defineKind } from "../../kind.ts";

declare module "../../kind.ts" {
  interface PromoteKinds {
    /** The mission runs the command. */
    command: { command: string };
  }
}

export default defineKind("promote", "command", { command: text('a shell command, for example "./scripts/promote.sh"') }, { preference: ({ command }) => `a run of the command \`${command}\`` });
