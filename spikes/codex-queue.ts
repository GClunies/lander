#!/usr/bin/env bun
// Throwaway test for the harness spike (Issue #2). Not part of the build.
// Does "codex queue" deliver a message to a Codex TUI that runs in a Rex tab?
// Usage: bun codex-queue.ts --session REX_SESSION --cwd PROJECT [--prompt TEXT] [--wait SEC]
// --prompt is the first prompt of the TUI. The message goes in --wait seconds after the TUI opens.
const argv = Bun.argv.slice(2);
const value = (name: string) => argv[argv.indexOf(name) + 1];
const [session, cwd] = [value("--session"), value("--cwd")];
const prompt = argv.includes("--prompt") ? value("--prompt") : "Reply with the word ok and nothing else.";
const waitMs = Number(argv.includes("--wait") ? value("--wait") : 15) * 1000;
const run = async (cmd: string[]) => {
  const p = Bun.spawn(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr] = [await p.stdout.text(), await p.stderr.text()];
  await p.exited;
  return { cmd: cmd.join(" "), exit: p.exitCode, stdout: stdout.trim(), stderr: stderr.trim() };
};
const opened = JSON.parse((await run(["rex", "window", "new", "codex-queue", "-s", session, "-c", cwd, "--focus=false", "--json", "--",
  "codex", "-C", cwd, prompt])).stdout);
const block = opened.block_ids[0];
const screen = async () => (await run(["rex", "capture", "-s", session, "-b", block, "--trim"])).stdout.split("\n").slice(-16).join("\n");
await Bun.sleep(waitMs);
// Spike only: the newest entry of the Codex session index is the thread that the TUI just made.
const index = (await Bun.file(`${Bun.env.HOME}/.codex/session_index.jsonl`).text()).trim().split("\n");
const thread = JSON.parse(index[index.length - 1]);
const before = await screen();
const queued = await run(["codex", "queue", "--thread", thread.id, "--message", "Reply with the word queued and nothing else."]);
await Bun.sleep(25000);
const after = await screen();
await run(["rex", "window", "close", "-s", session, opened.window_id]);
console.log(JSON.stringify({ thread, before, queued, after }, null, 2));
