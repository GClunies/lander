import { text } from "../../field.ts";
import { defineKind } from "../../kind.ts";

declare module "../../kind.ts" {
  interface QaKinds {
    /** The mission gets the instructions in the file for the QA. */
    instructions: { file: string };
  }
}

export default defineKind("qa", "instructions", { file: text('the path of a file in the Repo, for example "docs/qa.md"') });
