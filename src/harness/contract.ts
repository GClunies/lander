import type { AbsolutePath, Command, SkillName } from "../core/config/user-file.ts";

/** The ID of a session of a harness, for example a Claude session UUID. Lander stores it and never reads inside it. */
export type SessionId = string & { readonly __brand: "SessionId" };
/** The ID of the Rex block of a tab. */
export type RexBlockId = string & { readonly __brand: "RexBlockId" };

/**
 * How Lander runs a harness: the command that the user wrote, in a folder of a Repo, in a tab of the Rex session with the label `rexSession`.
 * `tabName` is the name of the tab that Lander chose, which Rex shows in place of the terminal title that the harness sets. With none, Rex
 * shows the title of the harness.
 */
export type Launch = { readonly command: Command; readonly folder: AbsolutePath; readonly rexSession: string; readonly tabName?: string };

/** The Rex tab of a harness, and the folder that its session works in. */
export type Tab = { readonly block: RexBlockId; readonly folder: AbsolutePath };

/** The session of a harness, in the Rex tab that it runs in. */
export type Agent = Tab & { readonly session: SessionId };

/**
 * A start: the tab when it opens, and the session when the harness has taken the first prompt. The session can come after the user
 * answers a trust dialog in the tab, and it fails when the program of the tab exits first.
 */
type Started = { readonly tab: Tab; readonly session: Promise<SessionId> };

type StartRequest = Launch & { readonly prompt: string; readonly skill?: SkillName };

export type Status =
  | { readonly kind: "working" }
  | { readonly kind: "idle" }
  | { readonly kind: "needs_user"; readonly reason: "permission" | "question" | "auth" };

type SubagentSupport =
  | { readonly subagents: false }
  | { readonly subagents: true; readonly worktrees: "per_subagent" | "on_request" };

/** The contract of each harness adapter. The rules are in docs/architecture-intent/harness.md. */
export interface HarnessAdapter {
  /** Runs the command in a new Rex tab in the folder with the first prompt, and returns when the tab opens. */
  start(request: StartRequest): Promise<Started>;
  /** Runs the command in a new Rex tab on an earlier session, with its history. */
  resume(session: SessionId, launch: Launch): Promise<Agent>;
  /** Gives one fact to the session, and returns when the harness has the fact, before the turn that takes it ends. It works while the session is working or idle. */
  deliver(agent: Agent, fact: string): Promise<void>;
  /**
   * Gives the status now, then each change, also for a tab whose harness has no session yet. It ends when the program of the tab
   * exits, at once for a tab that is gone, and at once when its consumer stops it with `return`, also while it waits for the next status.
   */
  status(tab: Tab | Agent): AsyncIterable<Status>;
  /** A fixed fact about the harness. */
  subagents(): SubagentSupport;
}
