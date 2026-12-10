import { text } from "../../field.ts";
import { defineKind } from "../../kind.ts";

declare module "../../kind.ts" {
  interface LiveKinds {
    /** Live when a GitHub deployment of the commit to the environment succeeded. */
    deployment: { environment: string };
  }
}

export default defineKind("live", "deployment", { environment: text('the name of a GitHub environment, for example "production"') });
