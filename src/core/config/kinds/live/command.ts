import { text } from "../../field.ts";
import { defineKind } from "../../kind.ts";

declare module "../../kind.ts" {
  interface LiveKinds {
    /** Live when the command exits with 0. The command gets the commit as its last argument. */
    command: { command: string };
  }
}

export default defineKind("live", "command", { command: text('a shell command, for example "./scripts/is-live.sh"') }, { holds: ({ command }, commit, facts) => facts.succeeds(command, commit) });
