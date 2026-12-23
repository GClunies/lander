import { expect, test } from "bun:test";
import { join } from "node:path";
import { adapterFor } from "../../../src/harness/adapters.ts";
import { registration } from "../../../src/harness/openai/index.ts";
import { fakeRex } from "../fake-rex.ts";

test("the adapter list gives the OpenAI adapter for its harness name", () => {
  expect(adapterFor("openai")).toBe(registration.adapter);
  expect(adapterFor("openai").subagents()).toEqual({ subagents: true, worktrees: "on_request" });
});

/**
 * The line that Rex types into the new tab for one call of the adapter, with the fake rex and the recorded Codex app server on the PATH.
 * The fake tab exits at once, so the session of a start and the resume fail, and the test reads only the line.
 */
async function lineOf(call: string): Promise<string> {
  const rex = fakeRex([{ session_id: "session:data", label: "acme/data" }]);
  const adapter = join(import.meta.dir, "..", "..", "..", "src", "harness", "openai", "index.ts");
  const launch = `{ command: "codex -m gpt-6", folder: "/tmp/data", rexSession: "acme/data" }`;
  const script = `import { registration } from ${JSON.stringify(adapter)};\nconst adapter = registration.adapter, launch = ${launch};\nawait (${call}).catch(() => undefined);`;
  const env = { ...rex.env, PATH: `${join(import.meta.dir, "bin")}:${rex.env.PATH}`, LANDER_CODEX_TRANSCRIPT: join(import.meta.dir, "fixtures", "thread-list.jsonl") };
  await Bun.spawn([process.execPath, "-e", script], { env, stdout: "inherit", stderr: "inherit" }).exited;
  const open = rex.calls().find((args) => args.includes("session.new_window"));
  return JSON.parse(open?.at(-1) ?? "{}").layout?.block.options.initial_input;
}

test("start runs Codex with its blocking question tool, so a question of the agent shows as needs_user", async () => {
  expect(await lineOf(`adapter.start({ ...launch, prompt: "Fix it" }).then(({ session }) => session)`)).toBe(
    "exec codex -m gpt-6 '--enable' 'default_mode_request_user_input' '-C' '/tmp/data' 'Fix it'\n",
  );
});

test("resume runs Codex with its blocking question tool, so a question of the agent shows as needs_user", async () => {
  expect(await lineOf(`adapter.resume("thread-1", launch)`)).toBe("exec codex -m gpt-6 'resume' '--enable' 'default_mode_request_user_input' 'thread-1'\n");
});
