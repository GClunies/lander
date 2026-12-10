import { expect, test } from "bun:test";
import { mkdtemp, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const threads = `${import.meta.dir}/../../../src/harness/openai/threads.ts`;
/** The time that the tab of the recorded run opened, and the thread that Codex made in that tab. */
const opened = 1796926007781;
const thread = "01a26123-27d7-78f0-8135-23171095a92a";

/** Finds the thread of a tab that opened at `since`, in a process that finds the recorded app server as codex. The tab exits after `exitMs`, or never. It gives the thread, or the message of the error. */
async function threadWith(since: number, exitMs?: number): Promise<string> {
  const exited = exitMs === undefined ? "new Promise(() => undefined)" : `Bun.sleep(${exitMs})`;
  const script = `
    import { threadOfTab } from ${JSON.stringify(threads)};
    console.log(await threadOfTab(process.cwd(), ${since}, ${exited}).catch((error) => error.message));
  `;
  const env = { ...Bun.env, PATH: `${import.meta.dir}/bin:${Bun.env.PATH}`, LANDER_CODEX_TRANSCRIPT: `${import.meta.dir}/fixtures/thread-list.jsonl` };
  const cwd = await realpath(await mkdtemp(join(tmpdir(), "lander-codex-")));
  const run = Bun.spawn([process.execPath, "-e", script], { cwd, env, stdout: "pipe", stderr: "pipe" });
  const [output, errors] = await Promise.all([run.stdout.text(), run.stderr.text(), run.exited]);
  return (output || errors).trim().replace(cwd, "<folder>");
}

test("the thread of a tab is the first thread that Codex made in the folder after the tab opened", async () => {
  expect(await threadWith(opened)).toBe(thread);
});

test("the search for the thread fails when the program of the tab exits before Codex makes a thread", async () => {
  const later = opened + 60_000;
  expect(await threadWith(later, 1200)).toBe("The program of the tab in <folder> exited before Codex made a thread.");
});
