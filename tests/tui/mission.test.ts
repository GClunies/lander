import { expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const lander = join(import.meta.dir, "..", "..", "dist", "lander");
const usage = 'Usage: lander mission start <issue>\n       lander mission start --repo <repo> "<text>"\n       lander mission plan <issue or project>\n';

async function run(...args: string[]) {
  const home = await mkdtemp(join(tmpdir(), "lander-home-"));
  const result = Bun.spawnSync([lander, "mission", ...args], { env: { ...process.env, HOME: home } });
  return { exitCode: result.exitCode, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
}

test.each([[], ["start"], ["stop", "#14"], ["start", "#14", "#15"], ["start", "--repo", "data"], ["start", "--repo", "data", " "], ["plan"], ["plan", "#14", "#15"]])(
  "lander mission %p gives the usage and exits with 1",
  async (...args) => {
    expect(await run(...args)).toEqual({ exitCode: 1, stdout: "", stderr: usage });
  },
);

test("lander mission start fails with the reason for an Issue that is not in the database", async () => {
  expect(await run("start", "#99")).toEqual({ exitCode: 1, stdout: "", stderr: "No Issue has the key or the URL #99.\n" });
});

test("lander mission plan fails with the reason for an Issue or a Project that is not in the database", async () => {
  expect(await run("plan", "#99")).toEqual({ exitCode: 1, stdout: "", stderr: "No Issue has the key or the URL #99, and no Project has the URL or the title #99.\n" });
});
