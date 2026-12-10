import { text } from "../../field.ts";
import { defineKind } from "../../kind.ts";

declare module "../../kind.ts" {
  interface LiveKinds {
    /** Live when the newest GitHub deployment to the environment that succeeded contains the commit. */
    deployment: { environment: string };
  }
}

export default defineKind(
  "live",
  "deployment",
  { environment: text('the name of a GitHub environment, for example "production"') },
  {
    async holds({ environment }, commit, facts) {
      const deployed = await facts.deployed(environment);
      return deployed !== undefined && facts.contains(deployed, commit);
    },
  },
);
