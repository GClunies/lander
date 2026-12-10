import { text } from "../../field.ts";
import { defineKind } from "../../kind.ts";

declare module "../../kind.ts" {
  interface PromoteKinds {
    /** The mission opens a promotion PR from the branch `from` to the branch `to`, or the open one carries the commit. */
    pull_request: { from: string; to: string };
  }
}

export default defineKind(
  "promote",
  "pull_request",
  {
    from: text('a branch name, for example "develop"'),
    to: text('a branch name, for example "main"'),
  },
  {
    preference: ({ from, to }) => `a promotion PR from \`${from}\` to \`${to}\`. An open promotion PR carries each new commit of \`${from}\`, so open no second one`,
    pullRequests: ({ from, to }, facts) => facts.openPullRequests(from, to),
  },
);
