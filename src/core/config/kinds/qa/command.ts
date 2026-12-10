import { text } from "../../field.ts";
import { defineKind } from "../../kind.ts";

declare module "../../kind.ts" {
  interface QaKinds {
    /** The QA probe runs the command. */
    command: { command: string };
  }
}

export default defineKind("qa", "command", { command: text('a shell command, for example "./scripts/qa.sh"') });
