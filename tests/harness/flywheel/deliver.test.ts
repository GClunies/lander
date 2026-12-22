import { expect, test } from "bun:test";
import { scratchFolder } from "../../scratch.ts";

const adapter = `${import.meta.dir}/../../../src/harness/flywheel/index.ts`;

/** The user message of the recorded facts of took-fact.jsonl: three signals in one message, as telemetry delivers them. */
const fact = [
  "check `checks` passed on PR 68: https://github.com/GClunies/lander/actions/runs/48690458675/job/149664224898",
  "workflow `.github/workflows/ci.yml` passed on `docs/64-readme-keys` at 1eee692: https://github.com/GClunies/lander/actions/runs/48690458675",
  "PR 68 is mergeable: CI passed, and each review thread has an answer: https://github.com/GClunies/lander/pull/68",
].join("\n");

/**
 * Delivers the fact with the Flywheel adapter, in a process that finds a recorded Flywheel as flywheel: its ACP agent sends what the
 * transcript recorded, and `flywheel events search` prints the recorded facts, or no fact. It gives what deliver resolved to, or
 * "no result" when the process did not end in 3 seconds. The process does not call exit, so it ends only when deliver returned and its
 * ACP process ended.
 */
async function deliverWith(transcript: string, facts: string | undefined): Promise<string> {
  const script = `
    import { registration } from ${JSON.stringify(adapter)};
    const agent = { block: "block", folder: process.cwd(), session: "04f6829ec2fe" };
    console.log(await registration.adapter.deliver(agent, ${JSON.stringify(fact)}).then(() => "delivered", (error) => error.message));
  `;
  const fixtures = `${import.meta.dir}/fixtures`;
  const events = facts === undefined ? {} : { LANDER_EVENTS: `${fixtures}/${facts}` };
  const env = { ...Bun.env, PATH: `${import.meta.dir}/bin:${Bun.env.PATH}`, LANDER_ACP_TRANSCRIPT: `${fixtures}/${transcript}`, ...events };
  const cwd = scratchFolder("lander-deliver-");
  const run = Bun.spawn([process.execPath, "-e", script], { cwd, env, stdout: "pipe", stderr: "pipe", timeout: 3_000 });
  const [output, errors] = await Promise.all([run.stdout.text(), run.stderr.text(), run.exited]);
  return run.signalCode === null ? (output || errors).trim() : "no result";
}

test("deliver returns and ends its ACP process when the chat took the fact, while the turn runs and Flywheel has not answered the prompt", async () => {
  expect(await deliverWith("acp-turn-runs.jsonl", "took-fact.jsonl")).toBe("delivered");
});

test("deliver returns when Flywheel answers the prompt", async () => {
  expect(await deliverWith("acp-prompt.jsonl", undefined)).toBe("delivered");
});

test("deliver fails with the reason of Flywheel when Flywheel refuses the fact", async () => {
  expect(await deliverWith("acp-refused.jsonl", undefined)).toBe("Flywheel refused a request for the chat 04f6829ec2fe: A prompt is already running in this session");
});
