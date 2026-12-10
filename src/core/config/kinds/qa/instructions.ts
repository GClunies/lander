import { text } from "../../field.ts";
import { defineKind } from "../../kind.ts";

declare module "../../kind.ts" {
  interface QaKinds {
    /** The team prefers the instructions in the file of the Repo for QA. */
    instructions: { file: string };
  }
}

export default defineKind(
  "qa",
  "instructions",
  { file: text('the path of a file in the Repo, for example "docs/qa.md"') },
  { preference: ({ file }) => `the instructions in the file \`${file}\` of the Repo` },
);
