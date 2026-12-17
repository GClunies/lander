#!/usr/bin/env bun
// Throwaway ACP v1 client for the harness spike (Issue #2). Not part of the build.
// Usage: bun acp-client.ts --out FILE [--cwd DIR] [--timeout SEC] [--list] [--new | --load ID | --resume ID]
//          [--mode ID] [--config ID=VALUE] [--prompt TEXT]... [--during TEXT] [--listen SEC] [--elicit] -- AGENT COMMAND...
// Writes every JSON-RPC message to FILE as JSONL and prints a JSON summary.
import { appendFileSync, writeFileSync } from "node:fs";

const argv = Bun.argv.slice(2);
const sep = argv.indexOf("--");
if (sep < 0) throw new Error("usage: bun acp-client.ts [options] -- AGENT COMMAND...");
const agentCmd = argv.slice(sep + 1);
const opts = argv.slice(0, sep);
const values = (name: string) => opts.flatMap((v, i) => (v === name ? [opts[i + 1]] : []));
const value = (name: string) => values(name)[0];

const out = value("--out") ?? "acp-transcript.jsonl";
const cwd = value("--cwd") ?? process.cwd();
const timeoutMs = Number(value("--timeout") ?? 240) * 1000;
writeFileSync(out, "");
const t0 = performance.now();
const now = () => Math.round(performance.now() - t0);
const log = (dir: string, msg: unknown) => appendFileSync(out, JSON.stringify({ ms: now(), dir, msg }) + "\n");

// Start the agent with the environment of a fresh login shell, not of the Claude Code session that runs this script.
const env = { ...process.env };
for (const k of Object.keys(env)) if (/^(CLAUDECODE|CLAUDE_CODE_|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_CONFIG_DIR|OSC7577_TOKEN|REX_BLOCK)/.test(k)) delete env[k];
const proc = Bun.spawn(agentCmd, { cwd, env, stdin: "pipe", stdout: "pipe", stderr: "pipe" });

type Turn = { updates: Record<string, number>; text: string; firstMs?: number; permissions: string[] };
const newTurn = (): Turn => ({ updates: {}, text: "", permissions: [] });
let turn = newTurn();
let commands: string[] = [];
let onWork: (() => void) | undefined;
const workKinds = new Set(["agent_message_chunk", "agent_thought_chunk", "tool_call", "plan"]);

let nextId = 0;
const pending = new Map<number, (m: any) => void>();
const send = (msg: unknown) => {
  log(">", msg);
  proc.stdin.write(JSON.stringify(msg) + "\n");
  proc.stdin.flush();
};
const request = (method: string, params: unknown, ms = 120_000): Promise<any> => {
  const id = nextId++;
  send({ jsonrpc: "2.0", id, method, params });
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      resolve({ error: { message: `no response to ${method} in ${ms} ms` } });
    }, ms);
    pending.set(id, (m) => {
      clearTimeout(timer);
      resolve(m);
    });
  });
};

function onMessage(msg: any) {
  if (msg.method === undefined) {
    pending.get(msg.id)?.(msg);
    pending.delete(msg.id);
  } else if (msg.method === "session/update") {
    const u = msg.params.update;
    turn.updates[u.sessionUpdate] = (turn.updates[u.sessionUpdate] ?? 0) + 1;
    if (u.sessionUpdate === "agent_message_chunk" && u.content?.type === "text") turn.text += u.content.text;
    if (u.sessionUpdate === "available_commands_update") commands = u.availableCommands.map((c: any) => c.name);
    if (workKinds.has(u.sessionUpdate)) {
      turn.firstMs ??= now();
      onWork?.();
      onWork = undefined;
    }
  } else if (msg.method === "session/request_permission") {
    turn.permissions.push(msg.params.toolCall?.title ?? "untitled");
    const option = msg.params.options.find((o: any) => o.kind === "allow_once") ?? msg.params.options[0];
    send({ jsonrpc: "2.0", id: msg.id, result: { outcome: { outcome: "selected", optionId: option.optionId } } });
  } else if (msg.method === "elicitation/create") {
    turn.permissions.push(`elicitation: ${msg.params.message}`);
    const props = Object.entries(msg.params.requestedSchema?.properties ?? {});
    const content = Object.fromEntries(props.map(([k, s]: [string, any]) => [k, s.enum?.[0] ?? s.oneOf?.[0]?.const ?? s.items?.enum?.slice(0, 1) ?? "red"]));
    send({ jsonrpc: "2.0", id: msg.id, result: { action: "accept", content } });
  } else if (msg.id !== undefined) {
    send({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: `spike client has no ${msg.method}` } });
  }
}

async function pump(stream: ReadableStream<Uint8Array>, onLine: (line: string) => void) {
  const decoder = new TextDecoder();
  let buf = "";
  for await (const chunk of stream) {
    buf += decoder.decode(chunk, { stream: true });
    for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) onLine(line);
    }
  }
}
pump(proc.stdout, (line) => {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return log("stdout-text", line);
  }
  log("<", msg);
  onMessage(msg);
});
pump(proc.stderr, (line) => log("stderr", line));

const summary: Record<string, unknown> = { agent: agentCmd.join(" "), cwd };
const finish = () => {
  summary.totalMs = now();
  summary.transcript = out;
  proc.kill();
  console.log(JSON.stringify(summary, null, 2));
  process.exit(0);
};

const init = await request("initialize", {
  protocolVersion: 1,
  clientCapabilities: {
    fs: { readTextFile: false, writeTextFile: false },
    terminal: false,
    subagents: {},
    ...(opts.includes("--elicit") ? { elicitation: { form: {} } } : {}),
  },
  clientInfo: { name: "lander-spike", version: "0.0.0" },
});
summary.initialize = init.result ?? init.error;
if (!init.result) finish();
const caps = init.result.agentCapabilities ?? {};

if (opts.includes("--list")) {
  summary.list = caps.sessionCapabilities?.list ? (await request("session/list", { cwd })).result : "session/list not advertised";
}

const loadId = value("--load");
const resumeId = value("--resume");
if (opts.includes("--prompt") || loadId || resumeId || opts.includes("--new")) {
  const method = loadId ? "session/load" : resumeId ? "session/resume" : "session/new";
  const existing = loadId ?? resumeId;
  const setup = await request(method, { ...(existing ? { sessionId: existing } : {}), cwd, mcpServers: [] });
  const r = setup.result;
  const sessionId = existing ?? r?.sessionId;
  summary.session = {
    method,
    sessionId,
    error: setup.error,
    replayedUpdates: turn.updates,
    modes: r?.modes && { current: r.modes.currentModeId, available: r.modes.availableModes?.map((m: any) => m.id) },
    configOptions: r?.configOptions?.map((o: any) => ({ id: o.id, current: o.currentValue, values: o.options?.map?.((v: any) => v.value ?? v.id) })),
  };
  await Bun.sleep(1500); // let available_commands_update arrive
  summary.commands = commands;

  const mode = value("--mode");
  if (mode) summary.setMode = (await request("session/set_mode", { sessionId, modeId: mode })).result ?? "error";
  for (const pair of values("--config")) {
    const [configId, v] = pair.split("=");
    const res = await request("session/set_config_option", { sessionId, configId, value: v });
    summary[`config ${configId}`] = res.error ?? "ok";
  }

  const prompts: unknown[] = [];
  summary.prompts = prompts;
  const during = value("--during");
  for (const [i, text] of values("--prompt").entries()) {
    turn = newTurn();
    const start = now();
    let duringResult: Promise<any> | undefined;
    if (i === 0 && during) onWork = () => (duringResult = request("session/prompt", { sessionId, prompt: [{ type: "text", text: during }] }, timeoutMs));
    const res = await request("session/prompt", { sessionId, prompt: [{ type: "text", text }] }, timeoutMs);
    const entry: Record<string, unknown> = {
      text,
      stopReason: res.result?.stopReason,
      error: res.error,
      ms: now() - start,
      firstWorkMs: turn.firstMs && turn.firstMs - start,
      reply: turn.text,
      updates: turn.updates,
      permissions: turn.permissions,
    };
    if (duringResult) {
      const d = await duringResult;
      entry.during = { text: during, stopReason: d.result?.stopReason, error: d.error, atMs: now() - start, replyAfter: turn.text };
    }
    prompts.push(entry);
  }
  const listen = Number(value("--listen") ?? 0);
  if (listen) {
    turn = newTurn();
    await Bun.sleep(listen * 1000);
    summary.listened = { seconds: listen, updates: turn.updates, text: turn.text };
  }
}
finish();
