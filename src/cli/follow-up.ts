import type { Database } from "bun:sqlite";
import { findIssue } from "../core/agent.ts";
import type { ConfigRepos } from "../core/config/load.ts";
import { addFollowUp } from "../core/sync/follow-up.ts";
import { bodyOf, parseReferenced } from "./flags.ts";
import { refusing } from "./tracker/writes.ts";
import { usageOf } from "./usage.ts";

/**
 * `lander follow-up <issue> --title <title> --body-file <file>|- [--action start|create]`: adds one follow-up of the agent that runs on the Issue with that key or
 * URL. It writes only the database, so it needs no telemetry. Gives the exit code: 1 with the usage for a wrong argument, and 1 with the
 * reason for an Issue with no agent that runs, an empty title, and an empty body.
 */
export async function followUpCommand(db: Database, repos: ConfigRepos, args: readonly string[]): Promise<number> {
  const parsed = parseReferenced(args, ["--title", "--body-file", "--action"]);
  const title = parsed?.flags.get("--title");
  const bodyFile = parsed?.flags.get("--body-file");
  const action = parsed?.flags.get("--action") ?? "create";
  if (parsed === undefined || title === undefined || bodyFile === undefined || (action !== "start" && action !== "create")) {
    console.error(usageOf("follow-up"));
    return 1;
  }
  return refusing(async () => {
    const issue = findIssue(db, parsed.reference, repos);
    addFollowUp(db, issue, title, await bodyOf(bodyFile), action);
    console.log(`Lander added the follow-up to ${issue.key}. The detail pane of ${issue.key} shows it after the end of its agent.`);
    return 0;
  });
}
