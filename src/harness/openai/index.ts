import type { HarnessName } from "../../core/config/user-file.ts";
import type { HarnessAdapter } from "../contract.ts";
import { programStatuses } from "../program-status.ts";
import { openTab, waitForExit } from "../rex.ts";
import type { HarnessSetup } from "../setup.ts";
import { threadOfTab } from "./threads.ts";

/**
 * With no flag, Codex asks the user with a tool that does not stop the turn, and its OSC 7501 record stays `working`. This feature gives
 * Codex the tool that stops the turn and sends `blocked` with the kind `question`, so the board shows the question (`ARCH-HARNESS-018`).
 */
const blockingQuestion = ["--enable", "default_mode_request_user_input"];

/**
 * The OpenAI adapter, for the Codex CLI. The TUI runs in the tab, and the adapter reaches its thread by the thread ID.
 * Deliver uses `codex queue`, and status reads the OSC 7501 records that Codex sends to the tab.
 */
const adapter: HarnessAdapter = {
  async start({ prompt, skill, ...launch }) {
    const since = Date.now();
    const block = await openTab(launch, [...blockingQuestion, "-C", launch.folder, skill === undefined ? prompt : `$${skill}\n\n${prompt}`]);
    const exit = waitForExit(block);
    return { tab: { block, folder: launch.folder }, session: threadOfTab(launch.folder, since, exit.ended).finally(exit.stop) };
  },
  // Codex can run a fact that waits in its queue before it reports a status, and then it reports no turn for that fact.
  // So resume returns when Codex reports its first status, and a fact that Lander delivers after that gets a turn that Codex reports.
  async resume(session, launch) {
    const block = await openTab(launch, ["resume", ...blockingQuestion, session]);
    const statuses = programStatuses(block)[Symbol.asyncIterator]();
    const first = await statuses.next();
    await statuses.return?.();
    if (first.done === true) throw new Error(`Codex exited before it opened the thread ${session} in ${launch.folder}.`);
    return { session, block, folder: launch.folder };
  },
  async deliver({ session, folder }, fact) {
    const run = Bun.spawn(["codex", "queue", "--thread", session, "--message", fact], { cwd: folder, stdout: "ignore", stderr: "pipe" });
    const [errors, code] = await Promise.all([run.stderr.text(), run.exited]);
    if (code !== 0) throw new Error(`codex queue for the thread ${session} exited with code ${code}: ${errors.trim()}`);
  },
  status: ({ block }) => programStatuses(block),
  subagents: () => ({ subagents: true, worktrees: "on_request" }),
};

/** Codex reads both shared skill folders. A test with the installed codex confirms this: tests/integration/skills.test.ts. */
const setup: HarnessSetup = { skills: { home: { reads: true }, repo: { reads: true } } };

export const registration = { harness: "openai", adapter, setup } satisfies { harness: HarnessName; adapter: HarnessAdapter; setup: HarnessSetup };
