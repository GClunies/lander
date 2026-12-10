#!/usr/bin/env bun
// Throwaway Rex driver for the harness spike (Issue #2). Not part of the build.
// Opens one tab in a Rex session, runs a harness in it, records every event of the
// session, types each --type text with com.superlogical.terminal.write, and closes the tab.
// Usage: bun rex-tab.ts --session S --name NAME --out FILE [--cwd DIR] [--type TEXT]...
//          [--settle SEC] [--max SEC] [--gap SEC] [--keep] -- COMMAND...
// With --gap, each --type text but the last goes in SEC seconds after the one before it,
// while the harness still works, instead of after the harness comes to rest.
import { appendFileSync, writeFileSync } from "node:fs";

const argv = Bun.argv.slice(2);
const sep = argv.indexOf("--");
if (sep < 0) throw new Error("usage: bun rex-tab.ts [options] -- COMMAND...");
const command = argv.slice(sep + 1);
const opts = argv.slice(0, sep);
const values = (name: string) => opts.flatMap((v, i) => (v === name ? [opts[i + 1]] : []));
const value = (name: string) => values(name)[0];
const session = value("--session");
const out = value("--out");
if (!session || !out) throw new Error("--session and --out are required");
const settleMs = Number(value("--settle") ?? 5) * 1000;
const maxMs = Number(value("--max") ?? 120) * 1000;
const gapMs = Number(value("--gap") ?? 0) * 1000;

writeFileSync(out, "");
const t0 = performance.now();
const now = () => Math.round(performance.now() - t0);
const log = (kind: string, data: unknown) => appendFileSync(out, JSON.stringify({ ms: now(), kind, data }) + "\n");

const rex = async (...args: string[]) => {
  const p = Bun.spawn(["rex", ...args], { stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr] = [await p.stdout.text(), await p.stderr.text()];
  await p.exited;
  log("rex", { args, exit: p.exitCode, stdout: stdout.slice(0, 4000), stderr });
  return stdout;
};
const rexJson = async (...args: string[]) => JSON.parse((await rex(...args)) || "null");

const events = Bun.spawn(["rex", "events", "-s", session, "--json"], { stdout: "pipe", stderr: "ignore" });
const statusTimeline: unknown[] = [];
const resumeEvents: unknown[] = [];
let blockId = "";
(async () => {
  let buf = "";
  for await (const chunk of events.stdout) {
    buf += new TextDecoder().decode(chunk);
    for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      const e = JSON.parse(line);
      log("event", e);
      const text = JSON.stringify(e);
      if (blockId && !text.includes(blockId)) continue;
      if (text.includes("program_status")) statusTimeline.push({ ms: now(), event: e });
      if (text.includes("program_resume_changed")) resumeEvents.push({ ms: now(), event: e });
    }
  }
})();
await Bun.sleep(500);

const cwd = value("--cwd") ?? process.cwd();
const opened = await rexJson("window", "new", value("--name") ?? "spike", "-s", session, "-c", cwd, "--focus=false", "--json", "--", ...command);
blockId = opened.block_ids[0];
const windowId = opened.window_id;

const call = (method: string, args: unknown = {}) =>
  rexJson("api", "call", "-s", session, method, JSON.stringify({ block_id: blockId, args }));
const write = (data: string) => call("com.superlogical.terminal.write", { data });
const capture = async () => (await rex("capture", "-s", session, "-b", blockId, "--trim")).trimEnd().split("\n").slice(-25).join("\n");
const rootState = async () => {
  const records = (await call("com.superlogical.terminal.program_status"))?.records ?? [];
  return records.find((r: any) => !r.id)?.state as string | undefined;
};
const resumeCommands = async () =>
  ((await call("com.superlogical.terminal.program_resume_records"))?.records ?? []).map((r: any) => r.command?.join(" "));
async function waitForRest() {
  await Bun.sleep(settleMs);
  const deadline = performance.now() + maxMs;
  while (performance.now() < deadline && (await rootState()) === "working") await Bun.sleep(1000);
}

const steps: unknown[] = [];
await waitForRest();
steps.push({ step: "start", atMs: now(), state: await rootState(), resume: await resumeCommands(), screen: await capture() });
const typed = values("--type");
for (const [i, text] of typed.entries()) {
  // "\e[B" types the down arrow and "\x0e" types ctrl+n.
  if (text) await write(text.replaceAll("\\e", "\x1b").replace(/\\x([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))));
  await Bun.sleep(400);
  await write("\r");
  if (gapMs && i < typed.length - 1) await Bun.sleep(gapMs);
  else await waitForRest();
  steps.push({ step: `type ${JSON.stringify(text)}`, atMs: now(), state: await rootState(), resume: await resumeCommands(), screen: await capture() });
}

const summary = {
  command: command.join(" "),
  session,
  windowId,
  blockId,
  firstRestMs: statusTimeline.map((s: any) => [s.ms, s.event.payload.event.payload.payload?.record?.state]).find(([, st]) => st === "idle" || st === "done")?.[0],
  steps,
  statusTimeline,
  resumeEvents,
  programStatus: await call("com.superlogical.terminal.program_status"),
  resumeRecords: await call("com.superlogical.terminal.program_resume_records"),
  process: await call("com.superlogical.terminal.process"),
  closed: !opts.includes("--keep"),
};
if (!opts.includes("--keep")) await rex("window", "close", "-s", session, windowId);
await Bun.sleep(1000);
events.kill();
console.log(JSON.stringify(summary, null, 2));
process.exit(0);
