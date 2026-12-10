import { text } from "../../field.ts";
import { defineKind } from "../../kind.ts";

declare module "../../kind.ts" {
  interface LiveKinds {
    /** Live when the command exits with 0. */
    command: { command: string };
  }
}

export default defineKind("live", "command", { command: text('a shell command, for example "./scripts/is-live.sh"') });
