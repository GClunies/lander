#!/usr/bin/env bun
// Throwaway test for the harness spike (Issue #2). Not part of the build.
// Start for Flywheel: open the TUI in a Rex tab, find the chat that the TUI made from the typed
// chat.tree.created fact, then send the first prompt into that chat over ACP.
// Usage: bun flywheel-start.ts --session REX_SESSION --cwd PROJECT --out DIR
const argv = Bun.argv.slice(2);
const value = (name: string) => argv[argv.indexOf(name) + 1];
const [session, cwd, out] = [value("--session"), value("--cwd"), value("--out")];
const run = async (cmd: string[]) => {
  const p = Bun.spawn(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
  const stdout = await p.stdout.text();
  await p.exited;
  return stdout;
};

const since = new Date().toISOString();
const opened = JSON.parse(await run(["rex", "window", "new", "fw-start", "-s", session, "-c", cwd, "--focus=false", "--json", "--", "flywheel"]));
const block = opened.block_ids[0];
let created: any[] = [];
for (let i = 0; i < 20 && created.length === 0; i++) {
  await Bun.sleep(1000);
  const lines = await run(["flywheel", "events", "search", "--type", "chat.tree.created", "--since", since, "--json", "--limit", "5"]);
  created = lines.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
}
const chatId = created[0]?.sessionId;
const acp = JSON.parse(await run(["bun", `${import.meta.dir}/acp-client.ts`, "--cwd", cwd, "--out", `${out}/fw-start-acp.jsonl`,
  "--load", chatId, "--prompt", "Reply with the word started and nothing else.", "--", "flywheel", "--headless"]));
await Bun.sleep(2000);
const screen = (await run(["rex", "capture", "-s", session, "-b", block, "--trim"])).trimEnd().split("\n").slice(-14).join("\n");
await run(["rex", "window", "close", "-s", session, opened.window_id]);
console.log(JSON.stringify({ since, created, chatId, acpReply: acp.prompts?.[0], screen }, null, 2));
