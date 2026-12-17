#!/usr/bin/env bun
// Throwaway test for the harness spike (Issue #2). Not part of the build.
// Can the TUI of a harness in a Rex tab and an ACP client use the same chat at the same time?
// Usage: bun shared-chat.ts --harness flywheel|claude|claude-plain|codex --session REX_SESSION --cwd PROJECT --out DIR
const argv = Bun.argv.slice(2);
const value = (name: string) => argv[argv.indexOf(name) + 1];
const [harness, session, cwd, out] = [value("--harness"), value("--session"), value("--cwd"), value("--out")];

const run = async (cmd: string[]) => {
  const p = Bun.spawn(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
  const stdout = await p.stdout.text();
  await p.exited;
  return stdout;
};
const since = new Date().toISOString();
const claudeId = crypto.randomUUID();

// How each harness opens its TUI, how the spike learns the chat ID, and which ACP agent it starts.
const setups: Record<string, { tab: string[]; chatId: () => Promise<string>; acp: string[] }> = {
  flywheel: {
    tab: ["flywheel"],
    chatId: async () => {
      const facts = await run(["flywheel", "events", "search", "--type", "chat.tree.created", "--since", since, "--json", "--limit", "5"]);
      return JSON.parse(facts.trim().split("\n")[0]).sessionId;
    },
    acp: ["flywheel", "--headless"],
  },
  claude: {
    tab: ["claude", "--session-id", claudeId, "--model", "sonnet"],
    chatId: async () => claudeId,
    acp: ["env", `CLAUDE_CODE_EXECUTABLE=${Bun.env.HOME}/.local/bin/claude`, "npx", "-y", "@agentclientprotocol/claude-agent-acp@0.116.0"],
  },
  // The same as claude, with the experimental Code Mode of this Mac turned off in the TUI.
  "claude-plain": {
    tab: ["claude", "--session-id", claudeId, "--model", "sonnet", "--settings", '{"env":{"CLAUDE_CODE_EXPERIMENTAL_CODE_MODE":"0"}}'],
    chatId: async () => claudeId,
    acp: ["env", "CLAUDE_CODE_EXPERIMENTAL_CODE_MODE=0", `CLAUDE_CODE_EXECUTABLE=${Bun.env.HOME}/.local/bin/claude`, "npx", "-y", "@agentclientprotocol/claude-agent-acp@0.116.0"],
  },
  codex: {
    tab: ["codex", "-C", cwd],
    chatId: async () => {
      // Spike only: the newest entry of the Codex session index is the thread that the TUI made.
      const index = (await Bun.file(`${Bun.env.HOME}/.codex/session_index.jsonl`).text()).trim().split("\n").map((l) => JSON.parse(l));
      return index.filter((t) => t.updated_at >= since).at(-1).id;
    },
    acp: ["env", "CODEX_PATH=/opt/homebrew/bin/codex", "npx", "-y", "@agentclientprotocol/codex-acp@2.13.0"],
  },
};
const setup = setups[harness];

const opened = JSON.parse(await run(["rex", "window", "new", `shared-${harness}`, "-s", session, "-c", cwd, "--focus=false", "--json", "--", ...setup.tab]));
const block = opened.block_ids[0];
const call = (method: string, args: unknown) => run(["rex", "api", "call", "-s", session, method, JSON.stringify({ block_id: block, args })]);
const type = async (text: string) => {
  await call("com.superlogical.terminal.write", { data: text });
  await Bun.sleep(400);
  await call("com.superlogical.terminal.write", { data: "\r" });
};
const screen = async () => (await run(["rex", "capture", "-s", session, "-b", block, "--trim"])).trimEnd().split("\n").slice(-16).join("\n");

await Bun.sleep(8000);
await type("Reply with the word ok and nothing else.");
await Bun.sleep(12000);
const chatId = await setup.chatId();
const tuiBefore = await screen();

// The ACP client opens the chat of the TUI, sends one prompt, then listens while the TUI runs a turn.
const client = Bun.spawn(
  ["bun", `${import.meta.dir}/acp-client.ts`, "--cwd", cwd, "--out", `${out}/shared-${harness}-acp.jsonl`, "--load", chatId,
   "--prompt", "Reply with the word shared and nothing else.", "--listen", "35", "--", ...setup.acp],
  { cwd, stdout: "pipe", stderr: "pipe" },
);
await Bun.sleep(15000);
const tuiAfterAcpPrompt = await screen();
await type("List every word you replied with in this chat, in order, separated by spaces.");
await Bun.sleep(18000);
const tuiAfterTuiPrompt = await screen();
const acp = JSON.parse(await client.stdout.text());
await run(["rex", "window", "close", "-s", session, opened.window_id]);
console.log(JSON.stringify({ harness, chatId, tuiBefore, tuiAfterAcpPrompt, tuiAfterTuiPrompt, acp }, null, 2));
