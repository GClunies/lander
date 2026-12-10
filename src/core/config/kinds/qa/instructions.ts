import { text } from "../../field.ts";
import { defineKind } from "../../kind.ts";

declare module "../../kind.ts" {
  interface QaKinds {
    /** The QA probe follows the instructions in the file. */
    instructions: { file: string };
  }
}

export default defineKind("qa", "instructions", { file: text('the path of a file in the Repo, for example "docs/qa.md"') });
