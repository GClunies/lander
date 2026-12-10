/** The ID of a session of a harness, for example a Claude session UUID. Lander stores it and never reads inside it. */
export type SessionId = string & { readonly __brand: "SessionId" };
/** The ID of the Rex block of a tab. */
export type RexBlockId = string & { readonly __brand: "RexBlockId" };
export type AbsolutePath = string & { readonly __brand: "AbsolutePath" };
type SkillName = string & { readonly __brand: "SkillName" };

/** The session of a harness, and the Rex tab that it runs in. */
export type Mission = { readonly session: SessionId; readonly block: RexBlockId };

type StartRequest = {
  readonly folder: AbsolutePath;
  readonly prompt: string;
  readonly skill?: SkillName;
};

export type Status =
  | { readonly kind: "working" }
  | { readonly kind: "idle" }
  | { readonly kind: "needs_user"; readonly reason: "permission" | "question" | "auth" };

type ProbeSupport =
  | { readonly subagents: false }
  | { readonly subagents: true; readonly worktrees: "per_subagent" | "on_request" };

/** The contract of each harness adapter. The rules are in docs/architecture-intent/harness.md. */
export interface HarnessAdapter {
  /** Opens a Rex tab in the folder, sends the first prompt, and returns when the harness has a session ID. */
  start(request: StartRequest): Promise<Mission>;
  /** Opens a new Rex tab on an earlier session, with its history. */
  resume(session: SessionId, folder: AbsolutePath): Promise<Mission>;
  /** Gives one fact to the session. It works while the session is working or idle. */
  deliver(mission: Mission, fact: string): Promise<void>;
  /** Gives the status now, then each change. It ends when the program of the tab exits, and at once for a tab that is gone. */
  status(mission: Mission): AsyncIterable<Status>;
  /** Answers one read-only question with no tab. */
  ask(folder: AbsolutePath, question: string): Promise<string>;
  /** A fixed fact about the harness. */
  probes(): ProbeSupport;
}
