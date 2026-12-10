import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const acp = `${import.meta.dir}/../../../src/harness/flywheel/acp.ts`;

/** Opens a chat and sends one prompt, in a process that finds the recorded agent of the transcript as flywheel. It gives what the prompt resolved to. */
async function promptWith(transcript: string, text: string): Promise<string> {
  const script = `
    import { openChat } from ${JSON.stringify(acp)};
    const chat = await openChat(process.cwd(), "04f6829ec2fe");
    const result = await chat.prompt(${JSON.stringify(text)}).then(() => "answered", (error) => error.message);
    chat.close();
    console.log(result);
  `;
  const env = { ...Bun.env, PATH: `${import.meta.dir}/bin:${Bun.env.PATH}`, LANDER_ACP_TRANSCRIPT: `${import.meta.dir}/fixtures/${transcript}` };
  const cwd = await mkdtemp(join(tmpdir(), "lander-acp-"));
  const run = Bun.spawn([process.execPath, "-e", script], { cwd, env, stdout: "pipe", stderr: "pipe" });
  const [output, errors] = await Promise.all([run.stdout.text(), run.stderr.text(), run.exited]);
  return (output || errors).trim();
}

test("a prompt resolves when Flywheel answers it at the end of its turn", async () => {
  expect(await promptWith("acp-prompt.jsonl", "Reply with the word shared and nothing else.")).toBe("answered");
});

test("a prompt that Flywheel refuses rejects with the reason of Flywheel", async () => {
  expect(await promptWith("acp-refused.jsonl", "Reply with the word two and nothing else.")).toBe(
    "Flywheel refused a request for the chat 04f6829ec2fe: A prompt is already running in this session",
  );
});
